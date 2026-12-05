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
import { proposalUtility, voteUtilities } from './teamUtilities'

function choose(n: number, k: number): number {
    if (k < 0 || k > n) return 0
    let count = 1
    for (let i = 1; i <= k; i++) count = (count * (n - i + 1)) / i
    return count
}

// Under a uniform prior all teams with the same number of other players
// are equally safe. The actor is treated as innocent in the public estimate.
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
    // TODO: tune utilities using inspect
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
            // TODO: lower sabotage when there are just 2 people?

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
