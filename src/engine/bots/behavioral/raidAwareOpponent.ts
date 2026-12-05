import type { BotMatchContext } from '../types'
import type { BehavioralStrategy } from './behavioralStrategy'
import { LevelKPlus1Estimator, MoleHypothesesFromHistory } from './levelKPlus1'
import { LogitBehavioralStrategy } from './logitQuantalResponse'

/** One match-local opponent model: condition on raids, not on social actions. */
export function createRaidAwareOpponent(
    level0: LogitBehavioralStrategy,
): BehavioralStrategy {
    const estimator = new LevelKPlus1Estimator(
        new MoleHypothesesFromHistory(level0),
    )
    const social = new LogitBehavioralStrategy(level0.precision, estimator)

    function raidHistory<C extends BotMatchContext>(ctx: C): C {
        return {
            ...ctx,
            history: ctx.history.filter((event) => event.kind === 'raid'),
        }
    }

    return {
        strategyForTeamProposal: (ctx) => {
            const publicCtx = raidHistory(ctx)
            return publicCtx.history.length
                ? social.strategyForTeamProposal(publicCtx)
                : level0.strategyForTeamProposal(ctx)
        },
        strategyForTeamVote: (ctx) => {
            const publicCtx = raidHistory(ctx)
            return publicCtx.history.length
                ? social.strategyForTeamVote(publicCtx)
                : level0.strategyForTeamVote(ctx)
        },
        strategyForRaidAction: (ctx) => level0.strategyForRaidAction(ctx),
    }
}
