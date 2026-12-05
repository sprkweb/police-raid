import { Role, type PlayerId, type Vote } from '../../../types/game'
import type { BotMatchContext, BotVoteContext } from '../types'
import type { Utility } from './logitQuantalResponse'

function canSabotage(ctx: BotMatchContext, team: readonly PlayerId[]): boolean {
    return (
        ctx.role === Role.Mole &&
        ctx.moleIds.filter((id) => team.includes(id)).length >=
            ctx.requiredSabotages
    )
}

export function proposalUtility(
    ctx: BotMatchContext,
    team: readonly PlayerId[],
    safety: number,
): number {
    return (
        2 * safety +
        (canSabotage(ctx, team) ? 0.5 : 0) -
        (team.includes(ctx.actorId) ? 0 : 1.2 * (1 - safety))
    )
}

export function voteUtilities(
    ctx: BotVoteContext,
    safety: number,
    bestWithSelf: () => number,
): readonly Utility<Vote>[] {
    if (ctx.consecutiveRejections >= ctx.playerIds.length - 1) {
        const approve = safety + (ctx.role === Role.Mole ? 1.4 : 2.5)
        return [
            { action: 'Approve', utility: approve },
            { action: 'Reject', utility: 1 - approve },
        ]
    }

    const best = bestWithSelf()
    const safetyGap = Math.max(0, best - safety)
    // Waiting costs less when there is a substantially safer alternative.
    const delayCost =
        Math.min(0.8, 0.3 * (ctx.consecutiveRejections + 1)) * (1 - safetyGap)
    const approve =
        safety +
        (canSabotage(ctx, ctx.proposedTeam) ? 0.3 : 0) -
        (ctx.proposedTeam.includes(ctx.actorId) ? 0 : 1.2 * (1 - safety))
    return [
        { action: 'Approve', utility: approve },
        { action: 'Reject', utility: best - delayCost },
    ]
}
