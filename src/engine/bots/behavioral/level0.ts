import {
    Role as Roles,
    type PlayerId,
    type RaidAction,
    type Vote,
} from '../../../types/game'
import { WINS_NEEDED } from '../../constants'
import type {
    BotProposeContext,
    BotRaidContext,
    BotVoteContext,
} from '../types'
import {
    type ActionUtilityEstimator,
    type Utility,
} from './logitQuantalResponse'
import { combinations } from './math'
import { proposalUtility, voteUtilities } from './utilityHeuristics'

// choose computes the binomial coefficient "n choose k"
function choose(n: number, k: number): number {
    if (k < 0 || k > n) return 0
    let count = 1
    for (let i = 1; i <= k; i++) count = (count * (n - i + 1)) / i
    return count
}

// priorSafety computes the probability that a team of size othersOnTeam
// has fewer moles than the required sabotages, assuming the actor is innocent.
// Because this is level 0, every team is treated as equally likely,
// so this is just a combinatorial calculation.
function priorSafety(
    ctx: BotProposeContext | BotVoteContext,
    othersOnTeam: number,
): number {
    const others = ctx.playerIds.length - 1
    const moles = ctx.moleIds.length
    let safe = 0
    for (let i = 0; i < ctx.requiredSabotages; i++) {
        safe +=
            choose(othersOnTeam, i) * choose(others - othersOnTeam, moles - i)
    }
    return safe / choose(others, moles)
}

export class Level0Estimator implements ActionUtilityEstimator {
    estimateProposedTeam(
        ctx: BotProposeContext,
    ): readonly Utility<PlayerId[]>[] {
        const withSelf = priorSafety(ctx, ctx.teamSize - 1)
        const withoutSelf = priorSafety(ctx, ctx.teamSize)
        return combinations(ctx.playerIds, ctx.teamSize).map((team) => ({
            action: team,
            utility: proposalUtility(
                ctx,
                team,
                team.includes(ctx.actorId) ? withSelf : withoutSelf,
            ),
        }))
    }

    estimateTeamVote(ctx: BotVoteContext): readonly Utility<Vote>[] {
        const withSelf = priorSafety(ctx, ctx.proposedTeam.length - 1)
        const safety = ctx.proposedTeam.includes(ctx.actorId)
            ? withSelf
            : priorSafety(ctx, ctx.proposedTeam.length)
        return voteUtilities(ctx, safety, () => withSelf)
    }

    estimateRaidAction(ctx: BotRaidContext): readonly Utility<RaidAction>[] {
        if (ctx.role !== Roles.Mole) {
            return [{ action: 'Support', utility: 1 }]
        }

        const molesCount = ctx.proposedTeam.filter((p) =>
            ctx.moleIds.includes(p),
        ).length

        let sabotageUtility = 0
        if (molesCount >= ctx.requiredSabotages) {
            // lower sabotage utility when there are more moles than needed
            switch (molesCount - ctx.requiredSabotages) {
                case 0:
                    sabotageUtility = 1.3
                    break
                case 1:
                    sabotageUtility = 0.2
                    break
                case 2:
                    sabotageUtility = -0.2
                    break
            }
        } else {
            // sabotage is a bad decision when there are not enough moles
            sabotageUtility = -1
        }

        if (
            molesCount === ctx.requiredSabotages &&
            (ctx.scores.police === WINS_NEEDED - 1 ||
                ctx.scores.moles === WINS_NEEDED - 1)
        ) {
            // Stronger pressure to finish a decisive raid.
            sabotageUtility += 0.6
        }

        return [
            { action: 'Support', utility: 0 },
            { action: 'Sabotage', utility: sabotageUtility },
        ]
    }
}
