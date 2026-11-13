import { describe, expect, it } from 'vitest'

import { createBotFactory } from '../../../engine/bots/createBotFactory'
import type { BotVoteContext } from '../../../engine/bots/types'
import { createSeededRandom } from '../../../engine/rng'
import { resolveMatchConfig } from '../config'
import { createDiagnostics } from '../diagnostics'
import { runMatch } from '../runner'
import type { TraceRecord } from '../types'

describe('behavioral laboratory diagnostics', () => {
    const config = resolveMatchConfig({
        bots: ['level1', 'level0', 'pands', 'random', 'level1'],
        seed: 42,
    })

    it('records real alternatives without changing actions, RNG usage or final state', () => {
        const traced = runMatch(config)
        const plain = runMatch(config, { diagnostics: false })
        const decisions = traced.trace.filter(
            (entry) => entry.type === 'decision',
        )
        expect(decisions.some((entry) => entry.alternatives?.length)).toBe(true)
        expect(traced.state).toEqual(plain.state)
        expect(traced.summary).toEqual(plain.summary)
        expect(
            decisions.map(({ actorId, kind, action, historyIndex }) => ({
                actorId,
                kind,
                action,
                historyIndex,
            })),
        ).toEqual(
            plain.trace
                .filter((entry) => entry.type === 'decision')
                .map(({ actorId, kind, action, historyIndex }) => ({
                    actorId,
                    kind,
                    action,
                    historyIndex,
                })),
        )
        expect(plain.trace.some((entry) => entry.type === 'inference')).toBe(
            false,
        )
    })

    it('separates common beliefs from each actor conditioned as innocent and never reveals true moles to police context', () => {
        const result = runMatch(config)
        const decisions = result.trace.filter(
            (entry) => entry.type === 'decision',
        )
        const votes = decisions.filter(
            (entry) => entry.beliefs && entry.kind === 'vote',
        )
        expect(votes.length).toBeGreaterThan(1)
        const first = votes[0]
        const other = votes.find(
            (entry) =>
                entry.actorId !== first.actorId &&
                entry.historyIndex === first.historyIndex,
        )!
        expect(other).toBeDefined()
        expect(other.beliefs?.modelId).toBe(first.beliefs?.modelId)
        expect(other.beliefs?.common).toEqual(first.beliefs?.common)
        expect(
            first.beliefs?.common.some((h) => h.moles.includes(first.actorId)),
        ).toBe(true)
        expect(
            first.beliefs?.actorConditioned.every(
                (h) => !h.moles.includes(first.actorId),
            ),
        ).toBe(true)
        expect(other.beliefs?.actorConditioned).not.toEqual(
            first.beliefs?.actorConditioned,
        )
        for (const entry of decisions.filter(
            (d) => d.context.role === 'Police',
        ))
            expect(entry.context.knownMoles).toBeUndefined()
    })

    it('keeps immutable historical prefixes and records every model event including terminal analysis', () => {
        const result = runMatch(config)
        for (const entry of result.trace) {
            if (entry.type === 'decision')
                expect(entry.context.history).toEqual(
                    result.state.history.slice(0, entry.historyIndex),
                )
        }
        const updates = result.trace.filter(
            (entry) => entry.type === 'inference',
        )
        expect(updates.length).toBe(result.state.history.length)
        expect(updates.map((entry) => entry.eventIndex)).toEqual(
            Array.from(
                { length: result.state.history.length },
                (_, i) => i + 1,
            ),
        )
        expect(
            updates.every(
                (entry) => entry.historyIndex === entry.eventIndex - 1,
            ),
        ).toBe(true)
        expect(updates.at(-1)?.source).toBe('post-match-analysis')
        expect(
            updates.some((entry) =>
                entry.likelihoods.some((row) => row.likelihood !== 1),
            ),
        ).toBe(true)
        const snapshot = JSON.stringify(result.trace)
        result.state.history[0] = {
            kind: 'proposal',
            proposerId: 'future',
            team: [],
        }
        result.state.history.push({
            kind: 'proposal',
            proposerId: 'future',
            team: [],
        })
        expect(JSON.stringify(result.trace)).toBe(snapshot)
    })

    it('reports an impossible innocent perspective as an actual level0 fallback and preserves each batched update prefix', () => {
        const trace: TraceRecord[] = []
        const diagnostics = createDiagnostics(trace)
        const factory = createBotFactory(
            new Map([
                [
                    'bot-1',
                    {
                        algorithm: 'behavioral',
                        level: 1,
                        precision: 1,
                        expectedOthersPrecision: 1,
                    },
                ],
            ]),
            diagnostics.observe,
        )
        const ctx: BotVoteContext = {
            actorId: 'bot-1',
            role: 'Mole',
            playerIds: ['bot-1', 'bot-2', 'bot-3', 'bot-4', 'bot-5'],
            moleIds: ['bot-1', 'bot-2'],
            currentRound: 2,
            consecutiveRejections: 0,
            requiredSabotages: 1,
            scores: { police: 0, moles: 1 },
            proposedTeam: ['bot-1', 'bot-3', 'bot-4'],
            random: createSeededRandom(1),
            history: [
                {
                    kind: 'raid',
                    team: ['bot-1', 'bot-2'],
                    sabotageCount: 2,
                    proposerId: 'bot-3',
                    round: 1,
                },
                {
                    kind: 'proposal',
                    team: ['bot-1', 'bot-3', 'bot-4'],
                    proposerId: 'bot-3',
                },
            ],
        }
        factory.brainFor('bot-1').chooseTeamVote(ctx)
        const decision = diagnostics.take()!
        expect(decision.beliefs?.common).toEqual([
            { moles: ['bot-1', 'bot-2'], probability: 1 },
        ])
        expect(decision.beliefs?.actorConditioned).toEqual([])
        expect(decision.beliefs?.fallbackToLevel0).toBe(true)
        const level0 = createDiagnostics([])
        createBotFactory(
            new Map([
                [
                    'bot-1',
                    {
                        algorithm: 'behavioral',
                        level: 0,
                        precision: 1,
                        expectedOthersPrecision: 1,
                    },
                ],
            ]),
            level0.observe,
        )
            .brainFor('bot-1')
            .chooseTeamVote({ ...ctx, random: createSeededRandom(1) })
        expect(decision.alternatives).toEqual(level0.take()?.alternatives)
        const updates = trace.filter((entry) => entry.type === 'inference')
        expect(
            updates.map(({ eventIndex, historyIndex }) => [
                eventIndex,
                historyIndex,
            ]),
        ).toEqual([
            [1, 0],
            [2, 1],
        ])
        expect(updates[0].before).toHaveLength(10)
        expect(updates[0].after).toEqual([
            { moles: ['bot-1', 'bot-2'], probability: 1 },
        ])
    })

    it('records every voter likelihood contribution for a resolved ballot', () => {
        const result = runMatch(config)
        const ballot = result.trace.find(
            (entry) =>
                entry.type === 'inference' &&
                result.state.history[entry.eventIndex - 1].kind === 'votes',
        )
        expect(ballot?.type).toBe('inference')
        if (ballot?.type !== 'inference') return
        for (const row of ballot.likelihoods) {
            expect(row.votes).toHaveLength(5)
            expect(
                row.votes?.reduce((p, voter) => p * voter.probability, 1),
            ).toBe(row.likelihood)
        }
    })

    it.each([true, false])(
        'fails numerically invalid native distributions with diagnostics=%s',
        (diagnostics) => {
            const overflowing = resolveMatchConfig({
                bots: Array(5).fill({
                    algorithm: 'behavioral',
                    level: 1,
                    precision: 1000,
                    expectedOthersPrecision: 1000,
                }),
                seed: 42,
            })
            expect(() => runMatch(overflowing, { diagnostics })).toThrow(
                /nonfinite|numerical|overflow/i,
            )
        },
    )
})
