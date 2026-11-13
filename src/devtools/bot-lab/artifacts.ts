import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { BALANCE, type PlayerCount } from '../../engine/constants'
import {
    countApproves,
    isRaidSuccessful,
    isTeamApproved,
    molesWinByRejectionLimit,
    requiredSabotagesForRound,
    winnerFromScores,
} from '../../engine/rules'
import type { GameEvent } from '../../types/game'
import { resolveMatchConfig } from './config'
import { SCHEMA_VERSION, type MatchArtifacts } from './types'

function check(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message)
}
function object(value: unknown, path: string): Record<string, unknown> {
    check(
        value && typeof value === 'object' && !Array.isArray(value),
        `${path}: expected an object.`,
    )
    return value as Record<string, unknown>
}
const integer = (value: unknown, min = 0) =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min
const finite = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value)
const probability = (value: unknown) =>
    finite(value) && (value as number) >= 0 && (value as number) <= 1

/**
 * Validate the persisted boundary, including cross-file history/count
 * relationships.
 */
export function validateMatchArtifacts(
    value: unknown,
): asserts value is MatchArtifacts {
    const data = object(value, 'artifacts')
    const manifest = object(data.manifest, 'manifest')
    check(
        manifest.schemaVersion === SCHEMA_VERSION,
        `manifest: unsupported schema version ${manifest.schemaVersion}; expected ${SCHEMA_VERSION}.`,
    )
    check(manifest.kind === 'match', 'manifest: expected a match artifact.')
    let config
    try {
        config = resolveMatchConfig(manifest.config)
    } catch (error) {
        throw new Error(
            `manifest configuration: ${error instanceof Error ? error.message : error}`,
        )
    }
    check(
        typeof manifest.runtime === 'string' &&
            typeof manifest.diagnostics === 'boolean',
        'manifest: missing runtime/diagnostics.',
    )
    const code = object(manifest.code, 'manifest.code')
    check(
        (typeof code.revision === 'string' || code.revision === null) &&
            (typeof code.dirty === 'boolean' || code.dirty === null) &&
            typeof code.note === 'string',
        'manifest.code: malformed source identity.',
    )
    const setup = object(manifest.setup, 'manifest.setup')
    check(
        Array.isArray(setup.players) &&
            setup.players.length === config.bots.length,
        'manifest.setup: roster size does not match config.',
    )
    const ids = config.bots.map((_, i) => `bot-${i + 1}`)
    const playerCount = ids.length as PlayerCount
    const roles = setup.players.map((player, i) => {
        const p = object(player, 'manifest.setup.players')
        check(
            p.id === ids[i] && ['Police', 'Mole'].includes(String(p.role)),
            'manifest.setup: invalid seat or role.',
        )
        return p.role
    })
    check(
        ids.includes(setup.initialProposerId as string),
        'manifest.setup: invalid initial proposer.',
    )
    check(
        roles.filter((r) => r === 'Mole').length === BALANCE[playerCount].moles,
        'manifest.setup: invalid mole count.',
    )
    const team = (v: unknown, path: string) => {
        check(
            Array.isArray(v) &&
                v.length > 0 &&
                v.every((id) => ids.includes(id)) &&
                new Set(v).size === v.length,
            `${path}: invalid team/seat IDs.`,
        )
    }
    const hypotheses = (v: unknown, path: string) => {
        check(Array.isArray(v), `${path}: expected hypothesis array.`)
        for (const row of v) {
            const h = object(row, path)
            team(h.moles, path)
            check(probability(h.probability), `${path}: invalid probability.`)
        }
        check(
            v.length === 0 ||
                Math.abs(v.reduce((sum, h) => sum + h.probability, 0) - 1) <
                    1e-8,
            `${path}: probabilities do not sum to one.`,
        )
    }
    check(Array.isArray(data.trace), 'trace: expected JSONL records.')
    const events: GameEvent[] = []
    const recordedScores = { police: 0, moles: 0 }
    let terminal:
        | { winner: 'Police' | 'Moles'; reason: 'score' | 'rejection-limit' }
        | undefined
    let decisionCount = 0
    const modelIndices = new Map<string, number>()
    for (const [i, raw] of data.trace.entries()) {
        const path = `trace line ${i + 1}`
        const row = object(raw, path)
        if (row.type === 'public-event') {
            check(
                !terminal,
                `${path}: public event follows a terminal outcome.`,
            )
            check(
                row.eventIndex === events.length + 1,
                `${path}: noncontiguous public event index.`,
            )
            const event = object(row.event, path)
            team(event.team, path)
            check(
                ['proposal', 'votes', 'raid'].includes(String(event.kind)),
                `${path}: unknown public event kind.`,
            )
            if (event.kind !== 'votes')
                check(
                    ids.includes(event.proposerId as string),
                    `${path}: unknown proposer.`,
                )
            if (event.kind === 'votes') {
                const votes = object(event.votes, path)
                check(
                    Object.keys(votes).length === ids.length &&
                        ids.every((id) =>
                            ['Approve', 'Reject'].includes(String(votes[id])),
                        ) &&
                        integer(event.consecutiveRejections),
                    `${path}: malformed ballot.`,
                )
            }
            if (event.kind === 'raid')
                check(
                    integer(event.sabotageCount) &&
                        (event.sabotageCount as number) <=
                            (event.team as unknown[]).length &&
                        integer(event.round, 1) &&
                        (event.round as number) <= 5,
                    `${path}: malformed raid.`,
                )
            const publicEvent = event as unknown as GameEvent
            if (publicEvent.kind === 'raid') {
                if (
                    isRaidSuccessful(
                        publicEvent.sabotageCount,
                        requiredSabotagesForRound(
                            playerCount,
                            publicEvent.round,
                        ),
                    )
                )
                    recordedScores.police++
                else recordedScores.moles++
                const winner = winnerFromScores(recordedScores)
                if (winner) terminal = { winner, reason: 'score' }
            } else if (
                publicEvent.kind === 'votes' &&
                !isTeamApproved(
                    countApproves(publicEvent.votes),
                    playerCount,
                ) &&
                molesWinByRejectionLimit(
                    publicEvent.consecutiveRejections + 1,
                    playerCount,
                )
            ) {
                terminal = { winner: 'Moles', reason: 'rejection-limit' }
            }
            events.push(publicEvent)
        } else if (row.type === 'decision') {
            check(
                row.decision === ++decisionCount &&
                    row.historyIndex === events.length,
                `${path}: invalid decision or historical index.`,
            )
            check(
                integer(row.seat, 1) &&
                    (row.seat as number) <= ids.length &&
                    row.actorId === ids[(row.seat as number) - 1],
                `${path}: invalid decision seat.`,
            )
            check(
                ['proposal', 'vote', 'raid'].includes(String(row.kind)) &&
                    typeof row.algorithm === 'string',
                `${path}: missing action kind/algorithm.`,
            )
            if (row.kind === 'proposal') team(row.action, path)
            else
                check(
                    (row.kind === 'vote'
                        ? ['Approve', 'Reject']
                        : ['Support', 'Sabotage']
                    ).includes(String(row.action)),
                    `${path}: invalid selected action.`,
                )
            const ctx = object(row.context, path)
            check(
                JSON.stringify(ctx.history) === JSON.stringify(events),
                `${path}: context history must equal the available public prefix.`,
            )
            check(
                JSON.stringify(ctx.playerIds) === JSON.stringify(ids) &&
                    ctx.role === roles[(row.seat as number) - 1] &&
                    integer(ctx.currentRound, 1) &&
                    integer(ctx.consecutiveRejections) &&
                    integer(ctx.requiredSabotages, 1),
                `${path}: malformed actor context.`,
            )
            if (ctx.role === 'Police')
                check(
                    ctx.knownMoles === undefined,
                    `${path}: police context leaked true mole identities.`,
                )
            if (ctx.proposedTeam !== undefined) team(ctx.proposedTeam, path)
            if (row.alternatives !== undefined) {
                check(
                    Array.isArray(row.alternatives) &&
                        row.alternatives.length > 0,
                    `${path}: malformed alternatives.`,
                )
                for (const alt of row.alternatives) {
                    const a = object(alt, path)
                    check(
                        finite(a.utility) && probability(a.probability),
                        `${path}: nonfinite utility/probability; profile precision may overflow the native softmax.`,
                    )
                    if (row.kind === 'proposal') team(a.action, path)
                    else
                        check(
                            (row.kind === 'vote'
                                ? ['Approve', 'Reject']
                                : ['Support', 'Sabotage']
                            ).includes(String(a.action)),
                            `${path}: invalid alternative.`,
                        )
                }
                check(
                    Math.abs(
                        row.alternatives.reduce(
                            (s, a) => s + a.probability,
                            0,
                        ) - 1,
                    ) < 1e-8,
                    `${path}: action probabilities do not sum to one.`,
                )
            }
            if (row.beliefs !== undefined) {
                const b = object(row.beliefs, path)
                check(
                    typeof b.modelId === 'string' &&
                        typeof b.fallbackToLevel0 === 'boolean',
                    `${path}: malformed beliefs.`,
                )
                hypotheses(b.common, path)
                hypotheses(b.actorConditioned, path)
                check(
                    (b.actorConditioned as { moles: string[] }[]).every(
                        (h) => !h.moles.includes(row.actorId as string),
                    ),
                    `${path}: actor-conditioned beliefs include actor as a mole.`,
                )
                check(
                    b.fallbackToLevel0 ===
                        ((b.actorConditioned as unknown[]).length === 0),
                    `${path}: inconsistent fallback flag.`,
                )
            }
        } else if (row.type === 'inference') {
            check(
                manifest.diagnostics &&
                    typeof row.modelId === 'string' &&
                    integer(row.eventIndex, 1) &&
                    (row.eventIndex as number) <= events.length &&
                    row.historyIndex === (row.eventIndex as number) - 1 &&
                    ['decision', 'post-match-analysis'].includes(
                        String(row.source),
                    ),
                `${path}: malformed inference index/source.`,
            )
            check(
                row.eventIndex === (modelIndices.get(row.modelId) ?? 0) + 1,
                `${path}: noncontiguous model update.`,
            )
            modelIndices.set(row.modelId, row.eventIndex as number)
            hypotheses(row.before, path)
            hypotheses(row.after, path)
            check(
                Array.isArray(row.likelihoods),
                `${path}: missing likelihoods.`,
            )
            for (const rawLikelihood of row.likelihoods) {
                const h = object(rawLikelihood, path)
                team(h.moles, path)
                check(
                    probability(h.likelihood),
                    `${path}: malformed event likelihood.`,
                )
                if (h.votes !== undefined) {
                    check(
                        Array.isArray(h.votes) && h.votes.length === ids.length,
                        `${path}: malformed voter likelihoods.`,
                    )
                    for (const [j, rawVote] of h.votes.entries()) {
                        const vote = object(rawVote, path)
                        check(
                            vote.actorId === ids[j] &&
                                ['Approve', 'Reject'].includes(
                                    String(vote.vote),
                                ) &&
                                probability(vote.probability),
                            `${path}: malformed voter likelihood.`,
                        )
                    }
                }
            }
        } else throw new Error(`${path}: unknown record type ${row.type}.`)
    }
    const summary = object(data.summary, 'summary')
    const scores = object(summary.scores, 'summary.scores')
    check(
        ['Police', 'Moles'].includes(String(summary.winner)) &&
            ['score', 'rejection-limit'].includes(
                String(summary.terminalReason),
            ) &&
            integer(scores.police) &&
            integer(scores.moles) &&
            integer(summary.rngDraws),
        'summary: malformed terminal result.',
    )
    check(
        summary.eventCount === events.length &&
            summary.decisionCount === decisionCount &&
            events.length > 0 &&
            decisionCount > 0,
        'summary: event/decision counts do not match trace.',
    )
    check(
        scores.police === recordedScores.police &&
            scores.moles === recordedScores.moles,
        'summary: scores contradict the recorded public raids.',
    )
    check(
        terminal &&
            summary.winner === terminal.winner &&
            summary.terminalReason === terminal.reason,
        'summary: winner/terminal reason contradicts the recorded public outcome, or trace is incomplete.',
    )
}

export async function createOutputDirectory(directory: string): Promise<void> {
    await mkdir(directory, { recursive: true })
    if ((await readdir(directory)).length > 0)
        throw new Error(
            `Refusing nonempty output directory "${directory}". Choose a fresh directory.`,
        )
}

export async function writeJson(path: string, value: unknown) {
    await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' })
}

export async function writeMatchArtifacts(
    directory: string,
    result: MatchArtifacts,
): Promise<void> {
    validateMatchArtifacts(result)
    await createOutputDirectory(directory)
    await writeJson(join(directory, 'manifest.json'), result.manifest)
    await writeFile(
        join(directory, 'trace.jsonl'),
        result.trace.map((row) => JSON.stringify(row)).join('\n') + '\n',
        { flag: 'wx' },
    )
    await writeJson(join(directory, 'summary.json'), result.summary)
}

export async function readJson(path: string): Promise<unknown> {
    try {
        return JSON.parse(await readFile(path, 'utf8'))
    } catch (error) {
        throw new Error(
            `Cannot read JSON ${path}: ${error instanceof Error ? error.message : error}`,
        )
    }
}

export async function readMatchArtifacts(
    directory: string,
): Promise<MatchArtifacts> {
    const manifest = await readJson(join(directory, 'manifest.json'))
    const summary = await readJson(join(directory, 'summary.json'))
    let trace
    try {
        const lines = (await readFile(join(directory, 'trace.jsonl'), 'utf8'))
            .trimEnd()
            .split('\n')
        trace = lines.map((line, i) => {
            try {
                return JSON.parse(line)
            } catch {
                throw new Error(`invalid JSON at line ${i + 1}`)
            }
        })
    } catch (error) {
        throw new Error(
            `Cannot read trace.jsonl: ${error instanceof Error ? error.message : error}`,
        )
    }
    const result = { manifest, trace, summary }
    validateMatchArtifacts(result)
    return result
}
