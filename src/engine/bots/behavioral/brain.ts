import type { BotConfig, BotBrain } from '../types'

type BehavioralBotConfig = Extract<BotConfig, { algorithm: 'behavioral' }>
import {
    createBehavioralStrategyBrain,
    type BehavioralStrategy,
} from './behavioralStrategy'
import { withBehavioralDebug } from './debug'
import { Level0Estimator } from './level0'
import { LevelKPlus1Estimator, MoleHypothesesFromHistory } from './levelKPlus1'
import {
    LogitBehavioralStrategy,
    type ActionUtilityEstimator,
} from './logitQuantalResponse'
import { createRaidOnlyLevel1Strategy } from './raidAwareOpponent'

/** Build hypotheses by modeling other players at each lower reasoning level. */
function createHypotheses({
    level,
    expectedOthersPrecision,
    opponentModel,
}: BehavioralBotConfig): MoleHypothesesFromHistory {
    // first create level 0 strategy
    const level0 = new LogitBehavioralStrategy(
        expectedOthersPrecision,
        new Level0Estimator(),
    )

    if (level === 2 && opponentModel === 'raid-only-level1')
        return new MoleHypothesesFromHistory(
            createRaidOnlyLevel1Strategy(level0),
        )

    let modeledStrategy: BehavioralStrategy = level0
    for (let k = 1; k < level; k++) {
        // then create level 1, 2, ... k strategies
        const hypotheses = new MoleHypothesesFromHistory(modeledStrategy)
        const utilityEstimator = new LevelKPlus1Estimator(hypotheses)
        modeledStrategy = new LogitBehavioralStrategy(
            expectedOthersPrecision,
            utilityEstimator,
        )
    }

    return new MoleHypothesesFromHistory(modeledStrategy)
}

/** Shares hypotheses within one match for bots with the same model of others. */
export function createBehavioralBrainFactory(): (
    config: BehavioralBotConfig,
) => BotBrain {
    const hypothesesByModel = new Map<string, MoleHypothesesFromHistory>()
    return (config) => {
        const { level, precision, expectedOthersPrecision, opponentModel } =
            config
        let utilityEstimator: ActionUtilityEstimator

        if (level === 0) {
            utilityEstimator = new Level0Estimator()
        } else {
            // create an estimator based on the model of other players at level k reasoning
            const modelKey = `${level}:${expectedOthersPrecision}:${opponentModel ?? 'default'}`
            let hypotheses = hypothesesByModel.get(modelKey)
            if (!hypotheses) {
                // Each model owns its nested hypotheses too; sharing across levels
                // could expose later events while reconstructing an earlier decision.
                hypotheses = createHypotheses(config)
                hypothesesByModel.set(modelKey, hypotheses)
            }

            utilityEstimator = new LevelKPlus1Estimator(hypotheses)
        }

        const strategy = new LogitBehavioralStrategy(
            precision,
            utilityEstimator,
        )
        return createBehavioralStrategyBrain(
            opponentModel === 'raid-only-level1'
                ? 'level2-raid-aware'
                : `level${level}`,
            import.meta.env.DEV ? withBehavioralDebug(strategy) : strategy,
        )
    }
}
