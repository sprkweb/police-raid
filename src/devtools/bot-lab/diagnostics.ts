import type { BehavioralStrategyObserver } from '../../engine/bots/behavioral/brain'
import {
    LevelKPlus1Estimator,
    type MoleHypothesesFromHistory,
} from '../../engine/bots/behavioral/levelKPlus1'
import type { LogitQuantalResponse } from '../../engine/bots/behavioral/logitQuantalResponse'
import type { MoleHypothesisSpace } from '../../engine/bots/behavioral/moleHypotheses'
import type { BotMatchContext } from '../../engine/bots/types'
import type { DecisionRecord, TraceRecord } from './types'

const snapshot = (space: MoleHypothesisSpace) =>
    space.moleHypotheses.samplePoints.map(({ value, probability }) => ({
        moles: [...value],
        probability,
    }))

/** Observes already-calculated distributions; never samples an action. */
export function createDiagnostics(trace: TraceRecord[], enabled = true) {
    const models = new Map<
        MoleHypothesesFromHistory,
        { id: string; ctx: BotMatchContext }
    >()
    let pending:
        | Pick<DecisionRecord, 'alternatives' | 'beliefs' | 'explanation'>
        | undefined
    let source: 'decision' | 'post-match-analysis' = 'decision'

    const observe: BehavioralStrategyObserver = (strategy, config) => {
        const estimator = strategy.estimator
        const model =
            estimator instanceof LevelKPlus1Estimator
                ? estimator.hypotheses
                : undefined
        const modelId = `level${config.level}:othersPrecision=${config.expectedOthersPrecision}`
        function record<T extends string | string[]>(
            ctx: BotMatchContext,
            kind: string,
            distribution: LogitQuantalResponse<T>,
        ) {
            if (
                distribution.utilities.some(
                    (entry) => !Number.isFinite(entry.utility),
                ) ||
                distribution.samplePoints.some(
                    (entry) => !Number.isFinite(entry.probability),
                )
            ) {
                throw new Error(
                    `Numerical overflow/nonfinite behavioral distribution for ${ctx.actorId} ${kind} at history ${ctx.history.length}. Reduce precision/expectedOthersPrecision; native bot arithmetic is unchanged.`,
                )
            }
            if (!enabled) return distribution
            const alternatives = distribution.utilities.map(
                ({ action, utility }, i) => ({
                    action: structuredClone(action),
                    utility,
                    probability: distribution.samplePoints[i].probability,
                }),
            )
            pending = {
                alternatives,
                explanation:
                    kind === 'raid'
                        ? 'Native level0 raid estimator (also used by level1); no identity hypotheses used.'
                        : config.level === 0
                          ? 'Native level0 utility and logit distribution.'
                          : 'Common behavioral model conditioned on this actor being innocent, including when the actor is a mole.',
            }
            if (model && kind !== 'raid') {
                // Utilities just synchronized this model to this prefix. No new event is processed here.
                const common = model.get(ctx)
                const conditioned = common.bayesianInference((moles) =>
                    moles.includes(ctx.actorId) ? 0 : 1,
                )
                pending.beliefs = {
                    modelId,
                    common: snapshot(common),
                    actorConditioned: snapshot(conditioned),
                    fallbackToLevel0: conditioned.count() === 0,
                }
            }
            if (model) models.set(model, { id: modelId, ctx })
            return distribution
        }
        function prepare(ctx: BotMatchContext) {
            if (model && !models.has(model)) {
                models.set(model, { id: modelId, ctx })
                model.onUpdate = (update) => {
                    if (
                        [...update.before, ...update.after].some(
                            (entry) => !Number.isFinite(entry.probability),
                        ) ||
                        update.likelihoods.some(
                            (entry) =>
                                !Number.isFinite(entry.likelihood) ||
                                entry.votes?.some(
                                    (vote) =>
                                        !Number.isFinite(vote.probability),
                                ),
                        )
                    ) {
                        throw new Error(
                            `Numerical overflow/nonfinite inference for ${modelId} at event ${update.eventIndex}. Reduce expectedOthersPrecision; native bot arithmetic is unchanged.`,
                        )
                    }
                    if (enabled)
                        trace.push(
                            structuredClone({
                                type: 'inference',
                                modelId,
                                ...update,
                                historyIndex: update.eventIndex - 1,
                                source,
                            }),
                        )
                }
            }
        }
        return {
            strategyForTeamProposal(ctx) {
                prepare(ctx)
                return record(
                    ctx,
                    'proposal',
                    strategy.strategyForTeamProposal(ctx),
                )
            },
            strategyForTeamVote(ctx) {
                prepare(ctx)
                return record(ctx, 'vote', strategy.strategyForTeamVote(ctx))
            },
            strategyForRaidAction(ctx) {
                prepare(ctx)
                return record(ctx, 'raid', strategy.strategyForRaidAction(ctx))
            },
        }
    }

    return {
        observe,
        take() {
            const value = pending
            pending = undefined
            return value
        },
        finish(history: BotMatchContext['history']) {
            if (!enabled) return
            source = 'post-match-analysis'
            for (const [model, { ctx }] of models)
                model.get({ ...ctx, history })
        },
    }
}
