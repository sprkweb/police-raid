import { describe, expect, it } from 'vitest'

import type { GameEvent } from '../../../../types/game'
import { Level0Estimator } from '../level0'
import { LogitBehavioralStrategy } from '../logitQuantalResponse'
import { createRaidOnlyLevel1Strategy } from '../raidAwareOpponent'
import { proposeCtx, raidCtx, voteCtx } from './fixtures'

describe('raid-aware opponent', () => {
    const create = () => {
        const level0 = new LogitBehavioralStrategy(1.5, new Level0Estimator())
        return { level0, model: createRaidOnlyLevel1Strategy(level0) }
    }
    const raid: GameEvent = {
        kind: 'raid',
        team: ['A', 'C'],
        sabotageCount: 1,
        proposerId: 'C',
        round: 1,
    }
    const proposal: GameEvent = {
        kind: 'proposal',
        proposerId: 'D',
        team: ['A', 'D'],
    }

    it('predicts the same choices as level 0 before public raid results', () => {
        const { level0, model } = create()
        const team = (t: string[]) => t.includes('A')
        const approve = (v: string) => v === 'Approve'
        const p = proposeCtx({ history: [proposal] })
        const v = voteCtx({ history: [proposal] })
        expect(model.strategyForTeamProposal(p).probability(team)).toBeCloseTo(
            level0.strategyForTeamProposal(p).probability(team),
        )
        expect(model.strategyForTeamVote(v).probability(approve)).toBeCloseTo(
            level0.strategyForTeamVote(v).probability(approve),
        )
    })

    it('expects a police observer to act on sabotage they can explain', () => {
        const { level0, model } = create()
        const p = proposeCtx({ history: [proposal, raid] })
        const v = voteCtx({
            history: [proposal, raid],
            proposedTeam: ['A', 'C'],
        })
        const team = (t: string[]) => t.includes('A')
        const approve = (v: string) => v === 'Approve'
        expect(model.strategyForTeamProposal(p).probability(team)).toBeLessThan(
            level0.strategyForTeamProposal(p).probability(team),
        )
        const vote = model.strategyForTeamVote(v).probability(approve)
        expect(vote).toBeGreaterThan(0)
        expect(vote).toBeLessThan(
            level0.strategyForTeamVote(v).probability(approve),
        )
        expect(
            model
                .strategyForTeamVote({ ...v, history: [raid, proposal] })
                .probability(approve),
        ).toBe(vote)
    })

    it('does not change the model of sabotage', () => {
        const { level0, model } = create()
        const ctx = raidCtx({ history: [raid, proposal] })
        const sabotage = (v: string) => v === 'Sabotage'
        expect(model.strategyForRaidAction(ctx).probability(sabotage)).toBe(
            level0.strategyForRaidAction(ctx).probability(sabotage),
        )
    })
})
