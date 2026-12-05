import { describe, expect, it } from 'vitest'

import { Role } from '../../../../types/game'
import { Level0Estimator } from '../level0'
import { LogitBehavioralStrategy } from '../logitQuantalResponse'
import { logistic, proposeCtx, raidCtx, voteCtx } from './fixtures'

describe('Level0Estimator', () => {
    const estimator = new Level0Estimator()
    const strategy = new LogitBehavioralStrategy(2, estimator)

    it('enumerates legal teams and favors including the police actor', () => {
        const teams = strategy.strategyForTeamProposal(proposeCtx())
        const utilities = estimator.estimateProposedTeam(proposeCtx())
        expect(utilities).toHaveLength(10)
        for (const { action, utility } of utilities) {
            expect(action).toHaveLength(2)
            expect(new Set(action).size).toBe(2)
            expect(utility).toBeCloseTo(action.includes('C') ? 1 : -2 / 3)
        }
        expect(teams.count()).toBe(10)
        expect(
            teams.probability((t) => t.length === 2 && new Set(t).size === 2),
        ).toBeCloseTo(1)
        expect(teams.probability((t) => t.includes('C'))).toBeCloseTo(
            (4 * Math.exp(10 / 3)) / (4 * Math.exp(10 / 3) + 6),
        )
    })

    it('gives the mole a private bonus only to teams that can sabotage', () => {
        const ctx = proposeCtx({
            actorId: 'A',
            role: Role.Mole,
            requiredSabotages: 2,
        })
        const police = strategy.strategyForTeamProposal({
            ...ctx,
            role: Role.Police,
        })
        const mole = strategy.strategyForTeamProposal(ctx)
        const odds = (teams: typeof mole) =>
            teams.probability((t) => t.join() === 'A,B') /
            teams.probability((t) => t.join() === 'A,C')
        expect(odds(police)).toBeCloseTo(1)
        expect(odds(mole)).toBeCloseTo(Math.exp(1))
    })

    it('prefers a seat on the team and weighs the cost of another rejection without using history', () => {
        const approve = (ctx: ReturnType<typeof voteCtx>) =>
            strategy
                .strategyForTeamVote(ctx)
                .probability((v) => v === 'Approve')
        const outside = voteCtx()
        const inside = voteCtx({ proposedTeam: ['C', 'D'] })
        expect(approve(outside)).toBeLessThan(0.5)
        expect(approve(inside)).toBeGreaterThan(0.5)
        expect(
            approve({ ...outside, consecutiveRejections: 3 }),
        ).toBeGreaterThan(approve(outside))
        expect(
            approve({ ...outside, consecutiveRejections: 4 }),
        ).toBeGreaterThan(0.99)
        expect(approve({ ...inside, currentRound: 1 })).toBeCloseTo(
            approve(inside),
        )
        expect(approve({ ...outside, requiredSabotages: 2 })).toBeGreaterThan(
            approve(outside),
        )
    })

    it('police always support', () => {
        expect(
            estimator.estimateRaidAction(raidCtx({ role: Role.Police })),
        ).toEqual([{ action: 'Support', utility: 1 }])
        expect(
            strategy
                .strategyForRaidAction(raidCtx({ role: Role.Police }))
                .probability((a) => a === 'Support'),
        ).toBe(1)
    })

    it.each([
        { moleIds: ['A'], requiredSabotages: 2, utility: -1 },
        { moleIds: ['A'], requiredSabotages: 1, utility: 1.3 },
        { moleIds: ['A', 'B'], requiredSabotages: 1, utility: 0.2 },
        { moleIds: ['A', 'B', 'C'], requiredSabotages: 1, utility: -0.2 },
    ])(
        'adjusts sabotage for $moleIds and threshold $requiredSabotages',
        ({ moleIds, requiredSabotages, utility }) => {
            const ctx = raidCtx({
                proposedTeam: ['A', 'B', 'C'],
                moleIds,
                requiredSabotages,
            })
            expect(estimator.estimateRaidAction(ctx)).toEqual([
                { action: 'Support', utility: 0 },
                { action: 'Sabotage', utility: expect.closeTo(utility) },
            ])
            const actions = strategy.strategyForRaidAction(ctx)
            expect(actions.probability((a) => a === 'Sabotage')).toBeCloseTo(
                logistic(2 * utility),
            )
        },
    )
    it.each([
        {
            requiredSabotages: 1,
            moleIds: ['A'],
            scores: { police: 2, moles: 0 },
            utility: 1.9,
        },
        {
            requiredSabotages: 2,
            moleIds: ['A', 'B'],
            scores: { police: 0, moles: 2 },
            utility: 1.9,
        },
        {
            requiredSabotages: 1,
            moleIds: ['A'],
            scores: { police: 1, moles: 1 },
            utility: 1.3,
        },
        {
            requiredSabotages: 2,
            moleIds: ['A'],
            scores: { police: 2, moles: 0 },
            utility: -1,
        },
        {
            requiredSabotages: 1,
            moleIds: ['A', 'B'],
            scores: { police: 0, moles: 2 },
            utility: 0.2,
        },
    ])(
        'adds finite terminal pressure only with exactly enough moles: $requiredSabotages / $moleIds / $scores',
        ({ utility, ...overrides }) => {
            const ctx = raidCtx({ ...overrides, proposedTeam: ['A', 'B'] })
            expect(estimator.estimateRaidAction(ctx)).toEqual([
                { action: 'Support', utility: 0 },
                { action: 'Sabotage', utility: expect.closeTo(utility) },
            ])
            const p = new LogitBehavioralStrategy(2.5, estimator)
                .strategyForRaidAction(ctx)
                .probability((a) => a === 'Sabotage')
            expect(p).toBeCloseTo(
                utility === 1.9 ? 0.9914225146 : logistic(2.5 * utility),
            )
            expect(p).toBeLessThan(1)
            expect(p).toBeGreaterThan(0)
            expect(
                estimator.estimateRaidAction({ ...ctx, role: Role.Police }),
            ).toEqual([{ action: 'Support', utility: 1 }])
        },
    )
})
