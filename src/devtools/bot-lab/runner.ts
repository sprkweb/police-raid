import { execFileSync } from 'node:child_process'

import { createBotFactory } from '../../engine/bots/createBotFactory'
import type {
    BotBrain,
    BotMatchContext,
    BotProposeContext,
    BotRaidContext,
    BotVoteContext,
} from '../../engine/bots/types'
import { GameEngine } from '../../engine/GameEngine'
import { createSeededRandom } from '../../engine/rng'
import { winnerFromScores } from '../../engine/rules'
import { GamePhase, Role, type GameState } from '../../types/game'
import { resolveMatchConfig } from './config'
import { createDiagnostics } from './diagnostics'
import {
    SCHEMA_VERSION,
    type DecisionRecord,
    type MatchConfig,
    type MatchResult,
    type TraceRecord,
} from './types'

function codeIdentity() {
    try {
        return {
            revision: execFileSync('git', ['rev-parse', 'HEAD'], {
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim(),
            dirty:
                execFileSync('git', ['status', '--porcelain'], {
                    encoding: 'utf8',
                    stdio: ['ignore', 'pipe', 'ignore'],
                }).trim().length > 0,
            note: 'Revision and dirty status do not uniquely identify uncommitted source. Preserve the source diff for exact reproduction.',
        }
    } catch {
        return {
            revision: null,
            dirty: null,
            note: 'Git identity unavailable; preserve the source for exact reproduction.',
        }
    }
}

export function runMatch(
    input: MatchConfig,
    options: { diagnostics?: boolean } = {},
): MatchResult {
    const config = resolveMatchConfig(input)
    const trace: TraceRecord[] = []
    const diagnostics = createDiagnostics(trace, options.diagnostics !== false)
    let eventsRecorded = 0
    let decisions = 0
    let rngDraws = 0
    const seeded = createSeededRandom(config.seed)
    const random = () => {
        rngDraws++
        return seeded()
    }
    const ids = config.bots.map((_, i) => `bot-${i + 1}`)
    const recordEvents = (state: GameState) => {
        while (eventsRecorded < state.history.length) {
            trace.push({
                type: 'public-event',
                eventIndex: eventsRecorded + 1,
                event: structuredClone(state.history[eventsRecorded++]),
            })
        }
    }
    const engine = new GameEngine(ids[0], 'Officer 1', recordEvents, {
        random,
        now: () => 0,
        timersEnabled: false,
        voteResultDurationMs: 0,
        roundEndDurationMs: 0,
        botConfigsBySeat: Object.fromEntries(
            ids.map((id, i) => [id, config.bots[i]]),
        ),
        createBotFactory(configs) {
            const factory = createBotFactory(configs, diagnostics.observe)
            const wrappers = new Map<string, BotBrain>()
            function choose<T extends string | string[]>(
                ctx: BotMatchContext,
                kind: DecisionRecord['kind'],
                action: () => T,
            ): T {
                recordEvents(engine.getState())
                const selected = action()
                const extra = ctx as BotProposeContext &
                    BotVoteContext &
                    BotRaidContext
                trace.push({
                    type: 'decision',
                    decision: ++decisions,
                    historyIndex: ctx.history.length,
                    seat: ids.indexOf(ctx.actorId) + 1,
                    actorId: ctx.actorId,
                    algorithm: factory.brainFor(ctx.actorId).id,
                    kind,
                    action: structuredClone(selected),
                    context: structuredClone({
                        role: ctx.role,
                        ...(ctx.role === Role.Mole
                            ? { knownMoles: [...ctx.moleIds] }
                            : {}),
                        playerIds: [...ctx.playerIds],
                        currentRound: ctx.currentRound,
                        consecutiveRejections: ctx.consecutiveRejections,
                        requiredSabotages: ctx.requiredSabotages,
                        scores: ctx.scores,
                        history: [...ctx.history],
                        ...(extra.teamSize === undefined
                            ? {}
                            : { teamSize: extra.teamSize }),
                        ...(extra.proposedTeam === undefined
                            ? {}
                            : { proposedTeam: [...extra.proposedTeam] }),
                        ...(extra.proposerId === undefined
                            ? {}
                            : { proposerId: extra.proposerId }),
                    }),
                    ...diagnostics.take(),
                })
                return selected
            }
            return {
                brainFor(id) {
                    let brain = wrappers.get(id)
                    if (!brain) {
                        const original = factory.brainFor(id)
                        brain = {
                            id: original.id,
                            chooseProposedTeam: (ctx) =>
                                choose(ctx, 'proposal', () =>
                                    original.chooseProposedTeam(ctx),
                                ),
                            chooseTeamVote: (ctx) =>
                                choose(ctx, 'vote', () =>
                                    original.chooseTeamVote(ctx),
                                ),
                            chooseRaidAction: (ctx) =>
                                choose(ctx, 'raid', () =>
                                    original.chooseRaidAction(ctx),
                                ),
                        }
                        wrappers.set(id, brain)
                    }
                    return brain
                },
            }
        },
    })
    for (let i = 1; i < ids.length; i++)
        engine.addPlayer(ids[i], `Officer ${i + 1}`)
    engine.startGame()
    const setup = {
        players: engine
            .getState()
            .players.map(({ id, role }) => ({ id, role })),
        initialProposerId: ids[engine.getState().proposerIndex],
    }
    for (let step = 0; engine.getState().phase !== GamePhase.GameOver; step++) {
        const state = engine.getState()
        if (step >= 6 || state.phase !== GamePhase.Discussion)
            throw new Error(
                `Match stalled at phase ${state.phase}, round ${state.currentRound}, seed ${config.seed}.`,
            )
        engine.endDiscussion()
    }
    const state = structuredClone(engine.getState())
    recordEvents(state)
    diagnostics.finish(state.history)
    if (!state.winner) throw new Error('Engine finished without a winner.')
    return {
        manifest: {
            schemaVersion: SCHEMA_VERSION,
            kind: 'match',
            config,
            code: codeIdentity(),
            runtime: process.version,
            diagnostics: options.diagnostics !== false,
            setup,
        },
        state,
        trace,
        summary: {
            winner: state.winner,
            scores: { ...state.scores },
            terminalReason: winnerFromScores(state.scores)
                ? 'score'
                : 'rejection-limit',
            eventCount: state.history.length,
            decisionCount: decisions,
            rngDraws,
        },
    }
}
