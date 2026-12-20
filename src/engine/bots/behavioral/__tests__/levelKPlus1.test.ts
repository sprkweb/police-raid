import { describe, expect, it, vi } from 'vitest'

import { Role, type GameEvent } from '../../../../types/game'
import type {
    BotProposeContext,
    BotRaidContext,
    BotVoteContext,
} from '../../types'
import { LocalStrategy } from '../behavioralStrategy'
import { Level0Estimator } from '../level0'
import { LevelKPlus1Estimator, MoleHypothesesFromHistory } from '../levelKPlus1'
import { LogitBehavioralStrategy } from '../logitQuantalResponse'
import { logistic, proposeCtx, raidCtx, voteCtx } from './fixtures'

describe('LevelKPlus1Estimator', () => {
    const createEstimator = () =>
        new LevelKPlus1Estimator(
            new MoleHypothesesFromHistory(
                new LogitBehavioralStrategy(0, new Level0Estimator()),
            ),
        )
    const create = () => new LogitBehavioralStrategy(2, createEstimator())
    // Two moles among the four other players: P(no mole in C+D) = 1/2,
    // P(no mole in A+B) = 1/6, since the actor C is assumed innocent.
    it.each([Role.Police, Role.Mole])(
        'uses an innocent-actor perspective for %s proposals',
        (role) => {
            const ctx = proposeCtx({ role })
            const utilities = createEstimator().estimateProposedTeam(ctx)
            expect(utilities).toHaveLength(10)
            expect(
                utilities.find(({ action }) => action.join() === 'C,D')
                    ?.utility,
            ).toBeCloseTo(1)
            expect(
                utilities.find(({ action }) => action.join() === 'A,B')
                    ?.utility,
            ).toBeCloseTo(role === Role.Mole ? -1 / 6 : -2 / 3)
            const teams = create().strategyForTeamProposal(ctx)
            expect(
                teams.probability((t) => t.join() === 'C,D') /
                    teams.probability((t) => t.join() === 'A,B'),
            ).toBeCloseTo(Math.exp(role === Role.Mole ? 7 / 3 : 10 / 3))
            expect(teams.probability(() => true)).toBeCloseTo(1)
        },
    )

    it('adds a private bonus to sabotage-capable teams at both thresholds', () => {
        for (const [threshold, policeAB, moleAB, policeCD, moleCD] of [
            [1, -2 / 3, -1 / 6, 1, 1],
            [2, 22 / 15, 59 / 30, 2, 2],
        ]) {
            const ctx = proposeCtx({ requiredSabotages: threshold })
            const police = createEstimator().estimateProposedTeam(ctx)
            const mole = createEstimator().estimateProposedTeam({
                ...ctx,
                role: Role.Mole,
            })
            const utility = (rows: typeof police, team: string) =>
                rows.find(({ action }) => action.join() === team)!.utility
            expect(utility(police, 'A,B')).toBeCloseTo(policeAB)
            expect(utility(mole, 'A,B')).toBeCloseTo(moleAB)
            expect(utility(police, 'C,D')).toBeCloseTo(policeCD)
            expect(utility(mole, 'C,D')).toBeCloseTo(moleCD)
            const changedPrivate = createEstimator().estimateProposedTeam({
                ...ctx,
                moleIds: ['D', 'E'],
            })
            expect(changedPrivate).toEqual(police)
            const estimator = createEstimator()
            const policeVote = estimator.estimateTeamVote(voteCtx(ctx))
            const moleVote = estimator.estimateTeamVote(
                voteCtx({ ...ctx, role: Role.Mole }),
            )
            expect(moleVote[0].utility - policeVote[0].utility).toBeCloseTo(0.3)
            expect(moleVote[1]).toEqual(policeVote[1])
        }
    })

    it.each([Role.Police, Role.Mole])(
        'agrees with level0 before observing any events for %s',
        (role) => {
            const level1 = createEstimator()
            const level0 = new Level0Estimator()
            const ctx = proposeCtx({ role })
            const votes = voteCtx({ role })
            const proposed = level1.estimateProposedTeam(ctx)
            level0
                .estimateProposedTeam(ctx)
                .forEach(({ action, utility }, i) => {
                    expect(proposed[i].action).toEqual(action)
                    expect(proposed[i].utility).toBeCloseTo(utility)
                })
            const voted = level1.estimateTeamVote(votes)
            level0.estimateTeamVote(votes).forEach(({ action, utility }, i) => {
                expect(voted[i].action).toEqual(action)
                expect(voted[i].utility).toBeCloseTo(utility)
            })
        },
    )

    it('votes using team safety and the required sabotage threshold', () => {
        for (const [threshold, approval] of [
            [1, 1 / 6],
            [2, 5 / 6],
        ]) {
            expect(
                createEstimator().estimateTeamVote(
                    voteCtx({ requiredSabotages: threshold }),
                ),
            ).toEqual([
                {
                    action: 'Approve',
                    utility: expect.closeTo(approval - 1.2 * (1 - approval)),
                },
                {
                    action: 'Reject',
                    utility: expect.closeTo(threshold === 1 ? 0.3 : 0.75),
                },
            ])
        }
        expect(
            create()
                .strategyForTeamVote(voteCtx())
                .probability((v) => v === 'Approve'),
        ).toBeCloseTo(logistic(-34 / 15))
        expect(
            create()
                .strategyForTeamVote(voteCtx({ requiredSabotages: 2 }))
                .probability((v) => v === 'Approve'),
        ).toBeCloseTo(logistic(-7 / 30))
    })

    it.each([Role.Police, Role.Mole])(
        'prices exclusion using public safety for %s while retaining both votes',
        (role) => {
            const estimator = createEstimator()
            const ctx = voteCtx({ role })
            expect(estimator.estimateTeamVote(ctx)).toEqual([
                {
                    action: 'Approve',
                    utility: expect.closeTo(
                        1 / 6 - (1.2 * 5) / 6 + (role === Role.Mole ? 0.3 : 0),
                    ),
                },
                { action: 'Reject', utility: expect.closeTo(0.3) },
            ])
            const onTeam = estimator.estimateTeamVote({
                ...ctx,
                proposedTeam: ['C', 'D'],
            })
            expect(onTeam).toEqual([
                { action: 'Approve', utility: expect.closeTo(1 / 2) },
                { action: 'Reject', utility: expect.closeTo(0.2) },
            ])
            const hammer = estimator.estimateTeamVote({
                ...ctx,
                consecutiveRejections: 4,
            })
            const bonus = role === Role.Mole ? 1.4 : 2.5
            expect(hammer).toEqual([
                { action: 'Approve', utility: expect.closeTo(1 / 6 + bonus) },
                {
                    action: 'Reject',
                    utility: expect.closeTo(1 - (1 / 6 + bonus)),
                },
            ])
        },
    )

    it('prefers a proven safe excluded team to a proven unsafe team with the actor', () => {
        const ctx = proposeCtx({
            history: [
                {
                    kind: 'raid',
                    team: ['A', 'B'],
                    proposerId: 'C',
                    sabotageCount: 2,
                    round: 1,
                },
            ],
        })
        const estimator = createEstimator()
        const utilities = estimator.estimateProposedTeam(ctx)
        const utility = (team: string) =>
            utilities.find(({ action }) => action.join() === team)!.utility
        expect(utility('D,E')).toBeCloseTo(2)
        expect(utility('A,C')).toBeCloseTo(0)
        expect(
            estimator.estimateTeamVote(
                voteCtx({ ...ctx, proposedTeam: ['D', 'E'] }),
            ),
        ).toEqual([
            { action: 'Approve', utility: expect.closeTo(1) },
            { action: 'Reject', utility: expect.closeTo(0.7) },
        ])
    })

    it('gives finite participation preference at beta 2.5 in a five-player opening', () => {
        const ctx = proposeCtx({
            currentRound: 1,
            scores: { police: 0, moles: 0 },
        })
        const strategy = new LogitBehavioralStrategy(2.5, createEstimator())
        const proposals = strategy.strategyForTeamProposal(ctx)
        expect(
            proposals.probability((team) => !team.includes(ctx.actorId)),
        ).toBeCloseTo(0.0227, 4)
        expect(
            proposals.samplePoints.every(({ probability }) => probability > 0),
        ).toBe(true)
        expect(
            strategy
                .strategyForTeamVote(voteCtx(ctx))
                .probability((vote) => vote === 'Approve'),
        ).toBeCloseTo(logistic(-17 / 6))
    })

    it('weighs attainable alternatives and increasingly costly rejections', () => {
        const estimator = createEstimator()
        const ctx = voteCtx({ proposedTeam: ['C', 'D'] })
        const first = estimator.estimateTeamVote(ctx)
        const later = estimator.estimateTeamVote({
            ...ctx,
            consecutiveRejections: 3,
        })
        expect(first[0].utility).toBeGreaterThan(first[1].utility)
        expect(later[1].utility).toBeLessThan(first[1].utility)
        const excluded = estimator.estimateTeamVote(voteCtx())
        expect(excluded[0].utility).toBeLessThan(excluded[1].utility)
    })

    it.each([
        [5, 2, 2],
        [6, 2, 2],
        [7, 3, 2],
        [8, 3, 3],
    ])(
        'favors opening teams with the actor for %i players and keeps both votes possible',
        (count, moles, size) => {
            const playerIds = Array.from({ length: count }, (_, i) => String(i))
            const ctx = voteCtx({
                playerIds,
                actorId: '0',
                moleIds: playerIds.slice(1, 1 + moles),
                proposedTeam: playerIds.slice(0, size),
            })
            const strategy = new LogitBehavioralStrategy(2.5, createEstimator())
            const included = strategy.strategyForTeamVote(ctx)
            const excluded = strategy.strategyForTeamVote({
                ...ctx,
                proposedTeam: playerIds.slice(1, size + 1),
            })
            expect(
                included.probability((vote) => vote === 'Approve'),
            ).toBeGreaterThan(0.5)
            expect(
                excluded.probability((vote) => vote === 'Approve'),
            ).toBeLessThan(0.2)
            for (const rejections of [0, count - 2, count - 1]) {
                const votes = strategy.strategyForTeamVote({
                    ...ctx,
                    consecutiveRejections: rejections,
                })
                expect(
                    votes.samplePoints.every(
                        ({ probability }) =>
                            Number.isFinite(probability) && probability > 0,
                    ),
                ).toBe(true)
            }
        },
    )

    it('rejects a proven unsafe team when safer alternatives exist', () => {
        const ctx = voteCtx({
            proposedTeam: ['A', 'C'],
            history: [
                {
                    kind: 'raid',
                    team: ['A', 'B'],
                    proposerId: 'C',
                    sabotageCount: 2,
                    round: 1,
                },
            ],
        })
        const estimator = createEstimator()
        const unsafe = estimator.estimateTeamVote(ctx)
        const safe = estimator.estimateTeamVote({
            ...ctx,
            proposedTeam: ['C', 'D'],
        })
        expect(unsafe[0].utility).toBeLessThan(unsafe[1].utility)
        expect(safe[0].utility).toBeGreaterThan(safe[1].utility)
        expect(unsafe[1].utility).toBeGreaterThan(safe[1].utility)
        const late = estimator.estimateTeamVote({
            ...ctx,
            consecutiveRejections: 3,
        })
        expect(late).toEqual(unsafe)
        const strategy = new LogitBehavioralStrategy(2.5, estimator)
        const p = strategy
            .strategyForTeamVote({ ...ctx, consecutiveRejections: 3 })
            .probability((vote) => vote === 'Approve')
        expect(p).toBeCloseTo(logistic(-2.5))
    })

    it('falls back to level zero when history proves the actor is a mole', () => {
        const ctx = proposeCtx({
            actorId: 'A',
            role: Role.Mole,
            history: [
                {
                    kind: 'raid',
                    team: ['A'],
                    proposerId: 'B',
                    sabotageCount: 1,
                    round: 1,
                },
            ],
        })
        const estimator = createEstimator()
        const baselineEstimator = new Level0Estimator()
        expect(estimator.estimateProposedTeam(ctx)).toEqual(
            baselineEstimator.estimateProposedTeam(ctx),
        )
        expect(estimator.estimateTeamVote(voteCtx(ctx))).toEqual(
            baselineEstimator.estimateTeamVote(voteCtx(ctx)),
        )
        const higher = create()
        const baseline = new LogitBehavioralStrategy(2, new Level0Estimator())
        const proposed = higher.strategyForTeamProposal(ctx)
        const expected = baseline.strategyForTeamProposal(ctx)
        for (const id of ctx.playerIds) {
            expect(proposed.probability((t) => t.includes(id))).toBeCloseTo(
                expected.probability((t) => t.includes(id)),
            )
        }
        const vote = voteCtx(ctx)
        expect(
            higher
                .strategyForTeamVote(vote)
                .probability((v) => v === 'Approve'),
        ).toBeCloseTo(
            baseline
                .strategyForTeamVote(vote)
                .probability((v) => v === 'Approve'),
        )
    })

    it.each([Role.Police, Role.Mole])(
        'uses level zero for %s raid actions',
        (role) => {
            const ctx = raidCtx({ role })
            expect(createEstimator().estimateRaidAction(ctx)).toEqual(
                new Level0Estimator().estimateRaidAction(ctx),
            )
            expect(
                create()
                    .strategyForRaidAction(ctx)
                    .probability((a) => a === 'Sabotage'),
            ).toBeCloseTo(
                new LogitBehavioralStrategy(2, new Level0Estimator())
                    .strategyForRaidAction(ctx)
                    .probability((a) => a === 'Sabotage'),
            )
        },
    )
})

function model() {
    return {
        strategyForTeamProposal: vi.fn(
            (_ctx: BotProposeContext) =>
                new LocalStrategy([{ value: ['A', 'B'], probability: 1 }]),
        ),
        strategyForTeamVote: vi.fn(
            (_ctx: BotVoteContext) =>
                new LocalStrategy([
                    { value: 'Approve' as const, probability: 0.5 },
                    { value: 'Reject' as const, probability: 0.5 },
                ]),
        ),
        strategyForRaidAction: vi.fn(
            (_ctx: BotRaidContext) =>
                new LocalStrategy([
                    { value: 'Support' as const, probability: 0.5 },
                    { value: 'Sabotage' as const, probability: 0.5 },
                ]),
        ),
    }
}

const raid = (sabotageCount: number, team = ['A', 'B']): GameEvent => ({
    kind: 'raid',
    team,
    sabotageCount,
    proposerId: 'C',
    round: 1,
})
const votes = (approved: boolean): GameEvent => ({
    kind: 'votes',
    team: ['A', 'B'],
    consecutiveRejections: 0,
    votes: {
        A: approved ? 'Approve' : 'Reject',
        B: 'Approve',
        C: 'Approve',
        D: 'Reject',
        E: 'Reject',
    },
})
const proposal: GameEvent = {
    kind: 'proposal',
    proposerId: 'A',
    team: ['B', 'A'],
}

describe('MoleHypothesesFromHistory', () => {
    it('starts with uniform priors before any observations', () => {
        const strategy = model()
        const history = new MoleHypothesesFromHistory(strategy)
        const ctx = proposeCtx()
        const prior = history.get(ctx)
        expect(prior.count()).toBe(10)
        expect(prior.probability((h) => h.includes('A'))).toBeCloseTo(0.4)
        expect(strategy.strategyForRaidAction).not.toHaveBeenCalled()
        expect(strategy.strategyForTeamProposal).not.toHaveBeenCalled()
        expect(strategy.strategyForTeamVote).not.toHaveBeenCalled()
    })

    it.each([
        { sabotages: 0, both: 1 / 25, neither: 12 / 25 },
        { sabotages: 1, both: 1 / 7, neither: 0 },
        { sabotages: 2, both: 1, neither: 0 },
    ])(
        'updates raid hypotheses for $sabotages sabotages',
        ({ sabotages, both, neither }) => {
            // Prior counts for 0/1/2 moles on A+B are 3/6/1.
            // With p(sabotage)=1/2, likelihoods are binomial probabilities.
            const history = new MoleHypothesesFromHistory(model())
            const posterior = history.get(
                proposeCtx({ history: [raid(sabotages)] }),
            )
            expect(
                posterior.probability(
                    (h) => h.includes('A') && h.includes('B'),
                ),
            ).toBeCloseTo(both)
            expect(
                posterior.probability(
                    (h) => !h.includes('A') && !h.includes('B'),
                ),
            ).toBeCloseTo(neither)
            expect(posterior.probability(() => true)).toBeCloseTo(1)
        },
    )

    it('uses each mole’s individual sabotage probability', () => {
        const strategy = model()
        strategy.strategyForRaidAction.mockImplementation(
            (ctx) =>
                new LocalStrategy([
                    {
                        value: 'Support',
                        probability: ctx.actorId === 'A' ? 0.8 : 0.2,
                    },
                    {
                        value: 'Sabotage',
                        probability: ctx.actorId === 'A' ? 0.2 : 0.8,
                    },
                ]),
        )
        const posterior = new MoleHypothesesFromHistory(strategy).get(
            proposeCtx({ history: [raid(1)] }),
        )
        // A+B: .2*.2 + .8*.8 = .68; A+other: .2; B+other: .8.
        expect(
            posterior.probability((h) => h.includes('A') && h.includes('B')),
        ).toBeCloseTo(0.68 / 3.68)
        for (const [ctx] of strategy.strategyForRaidAction.mock.calls) {
            expect(ctx.role).toBe(Role.Mole)
            expect(ctx.moleIds).toContain(ctx.actorId)
            expect(ctx.proposerId).toBe('C')
        }
    })

    it('allows a clean raid without moles and eliminates impossible sabotage evidence', () => {
        const ctx = proposeCtx({ moleIds: [] })
        const clean = new MoleHypothesesFromHistory(model()).get({
            ...ctx,
            history: [raid(0)],
        })
        expect(clean.count()).toBe(1)
        expect(clean.probability(() => true)).toBe(1)
        const impossible = new MoleHypothesesFromHistory(model()).get({
            ...ctx,
            history: [raid(1)],
        })
        expect(impossible.count()).toBe(0)
    })

    it('matches proposed teams regardless of order and infers the proposer’s role', () => {
        const strategy = model()
        strategy.strategyForTeamProposal.mockImplementation(
            (ctx) =>
                new LocalStrategy([
                    {
                        value: ['A', 'B'],
                        probability: ctx.role === Role.Mole ? 0.8 : 0.2,
                    },
                    {
                        value: ['C', 'D'],
                        probability: ctx.role === Role.Mole ? 0.2 : 0.8,
                    },
                ]),
        )
        const posterior = new MoleHypothesesFromHistory(strategy).get(
            proposeCtx({ history: [proposal] }),
        )
        expect(posterior.probability((h) => h.includes('A'))).toBeCloseTo(
            0.7 * 0.4 + (0.3 * (4 * 0.8)) / (4 * 0.8 + 6 * 0.2),
        )
        expect(strategy.strategyForTeamProposal).toHaveBeenCalledTimes(10)
        for (const [ctx] of strategy.strategyForTeamProposal.mock.calls) {
            expect(ctx.actorId).toBe('A')
            expect(ctx.teamSize).toBe(2)
            expect(ctx.role).toBe(
                ctx.moleIds.includes('A') ? Role.Mole : Role.Police,
            )
        }
    })

    it('multiplies the likelihoods of all observed ballots', () => {
        const strategy = model()
        strategy.strategyForTeamVote.mockImplementation(
            (ctx) =>
                new LocalStrategy([
                    {
                        value: 'Approve',
                        probability: ctx.role === Role.Mole ? 0.8 : 0.2,
                    },
                    {
                        value: 'Reject',
                        probability: ctx.role === Role.Mole ? 0.2 : 0.8,
                    },
                ]),
        )
        const posterior = new MoleHypothesesFromHistory(strategy).get(
            proposeCtx({ history: [votes(false)] }),
        )
        // Two approvers B,C: both moles have likelihood .8^5;
        // one mole among approvers: .8^3*.2^2 (6 hypotheses);
        // neither: .8*.2^4 (3 hypotheses).
        const likelihood = 0.8 ** 5
        const total = likelihood + 6 * 0.8 ** 3 * 0.2 ** 2 + 3 * 0.8 * 0.2 ** 4
        expect(
            posterior.probability((h) => h.includes('B') && h.includes('C')),
        ).toBeCloseTo(0.07 + (0.3 * likelihood) / total)
        expect(strategy.strategyForTeamVote).toHaveBeenCalledTimes(50)
    })

    it('processes appended events once and agrees with a fresh full-history reconstruction', () => {
        const strategy = model()
        const history = new MoleHypothesesFromHistory(strategy)
        const events = [proposal, votes(true), raid(1)]
        history.get(proposeCtx({ history: events.slice(0, 1) }))
        const posterior = history.get(proposeCtx({ history: events }))
        const calls =
            strategy.strategyForTeamProposal.mock.calls.length +
            strategy.strategyForTeamVote.mock.calls.length +
            strategy.strategyForRaidAction.mock.calls.length
        const ctx = proposeCtx({ history: [...events] })
        for (const actorId of ['A', 'B']) {
            const personal = history.get(ctx, actorId)
            expect(personal.probability((h) => h.includes(actorId))).toBe(0)
            expect(personal.probability(() => true)).toBeCloseTo(1)
        }
        expect(history.get(ctx)).toEqual(posterior)
        expect(
            strategy.strategyForTeamProposal.mock.calls.length +
                strategy.strategyForTeamVote.mock.calls.length +
                strategy.strategyForRaidAction.mock.calls.length,
        ).toBe(calls)
        const fresh = new MoleHypothesesFromHistory(model()).get(
            proposeCtx({ history: events }),
        )
        for (const id of proposeCtx().playerIds) {
            expect(posterior.probability((h) => h.includes(id))).toBeCloseTo(
                fresh.probability((h) => h.includes(id)),
            )
        }
    })

    it('reconstructs rejections, scores, rounds and history prefixes for modeled decisions', () => {
        const strategy = model()
        const history = new MoleHypothesesFromHistory(strategy)
        const events = [
            votes(false),
            proposal,
            votes(true),
            raid(0),
            proposal,
            raid(1),
            proposal,
        ]
        // Current context is deliberately later than the first historical event.
        history.get(
            proposeCtx({
                history: events,
                currentRound: 3,
                consecutiveRejections: 3,
            }),
        )
        const proposals = strategy.strategyForTeamProposal.mock.calls.map(
            ([ctx]) => ctx,
        )
        expect(proposals).toHaveLength(27)
        expect(proposals[0]).toMatchObject({
            currentRound: 1,
            consecutiveRejections: 1,
            history: events.slice(0, 1),
        })
        expect(proposals[10]).toMatchObject({
            currentRound: 2,
            consecutiveRejections: 0,
            history: events.slice(0, 4),
        })
        expect(proposals[20]).toMatchObject({
            currentRound: 3,
            consecutiveRejections: 0,
            history: events.slice(0, 6),
        })
        // Record score values at call time: the model maintains one mutable score object.
        const observed: { police: number; moles: number }[] = []
        strategy.strategyForTeamProposal.mockImplementation((ctx) => {
            observed.push({ ...ctx.scores })
            return new LocalStrategy([{ value: ['A', 'B'], probability: 1 }])
        })
        new MoleHypothesesFromHistory(strategy).get(
            proposeCtx({ history: events }),
        )
        expect(observed[0]).toEqual({ police: 0, moles: 0 })
        expect(observed[10]).toEqual({ police: 1, moles: 0 })
        expect(observed[20]).toEqual({ police: 1, moles: 1 })
    })

    it('uses two required sabotages in round four with seven players', () => {
        const strategy = model()
        const events = [raid(0, []), raid(0, []), raid(0, []), proposal]
        new MoleHypothesesFromHistory(strategy).get(
            proposeCtx({
                playerIds: ['A', 'B', 'C', 'D', 'E', 'F', 'G'],
                history: events,
            }),
        )
        expect(strategy.strategyForTeamProposal.mock.calls[0][0]).toMatchObject(
            {
                currentRound: 4,
                requiredSabotages: 2,
            },
        )
    })
})
