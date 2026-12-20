import { Role, type PlayerId, type Vote } from '../../../types/game'
import { molesWinByRejectionLimit } from '../../rules'
import type { BotMatchContext, BotVoteContext } from '../types'
import type { Utility } from './logitQuantalResponse'

// penalty for excluding the actor from the team, scaled by how safe the team is
function exclusionPenalty(
    ctx: BotMatchContext,
    team: readonly PlayerId[],
    safety: number,
): number {
    if (team.includes(ctx.actorId)) return 0

    // participation matters less when the team is already safe.
    return 1.2 * (1 - safety)
}

function knowsTeamCanSabotage(
    ctx: BotMatchContext,
    team: readonly PlayerId[],
): boolean {
    return (
        ctx.role === Role.Mole &&
        ctx.moleIds.filter((id) => team.includes(id)).length >=
            ctx.requiredSabotages
    )
}

export function proposalUtility(
    ctx: BotMatchContext,
    team: readonly PlayerId[],
    safety: number, // P(moles on team < required sabotages) assuming the actor is innocent
): number {
    // give safety extra weight when choosing among many possible teams.
    const safetyUtility = 2 * safety
    const moleBonus = knowsTeamCanSabotage(ctx, team) ? 0.5 : 0
    return safetyUtility + moleBonus - exclusionPenalty(ctx, team, safety)
}

function rejectionUtility(
    consecutiveRejections: number,
    safety: number, // P(moles on team < required sabotages) assuming the actor is innocent
    bestSafetyWithSelf: number,
): number {
    // Use the safest team including the actor as a proxy for the next offer.
    // Repeated rejections make waiting costly. A safer alternative offsets that cost.
    const potentialGain = Math.max(0, bestSafetyWithSelf - safety)
    const baseDelayCost = Math.min(0.8, 0.3 * (consecutiveRejections + 1))
    const delayCost = baseDelayCost * (1 - potentialGain)
    return bestSafetyWithSelf - delayCost
}

export function voteUtilities(
    ctx: BotVoteContext,
    safety: number, // P(moles on team < required sabotages) assuming the actor is innocent
    bestSafetyWithSelf: () => number,
): readonly Utility<Vote>[] {
    if (
        // hammer
        molesWinByRejectionLimit(
            ctx.consecutiveRejections + 1,
            ctx.playerIds.length,
        )
    ) {
        // on hammer both roles lean toward approval,
        // with a weaker preference for moles
        const approvalBonus = ctx.role === Role.Mole ? 1.4 : 2.5
        const approve = safety + approvalBonus
        return [
            { action: 'Approve', utility: approve },
            { action: 'Reject', utility: 1 - approve },
        ]
    }

    const team = ctx.proposedTeam
    const moleBonus = knowsTeamCanSabotage(ctx, team) ? 0.3 : 0
    const approve = safety + moleBonus - exclusionPenalty(ctx, team, safety)
    const reject = rejectionUtility(
        ctx.consecutiveRejections,
        safety,
        bestSafetyWithSelf(),
    )
    return [
        { action: 'Approve', utility: approve },
        { action: 'Reject', utility: reject },
    ]
}
