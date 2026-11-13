import type { PlayerId } from '../../types/game'
import {
    createBehavioralBrainFactory,
    type BehavioralStrategyObserver,
} from './behavioral/brain'
import { createPandSBrain } from './pands'
import { createRandomBrain } from './random'
import type { BotBrain, BotConfig, BotFactory, CreateBotFactory } from './types'

function validateConfig(config: BotConfig): void {
    switch (config.algorithm) {
        case 'random':
        case 'pands':
            return
        case 'behavioral':
            if (!Number.isInteger(config.level) || config.level < 0) {
                throw new Error('Bot level must be a non-negative integer.')
            }
            for (const value of [
                config.precision,
                config.expectedOthersPrecision,
            ]) {
                if (!Number.isFinite(value) || value < 0) {
                    throw new Error(
                        'Bot precision must be finite and non-negative.',
                    )
                }
            }
            return
        default:
            throw new Error('Unknown bot algorithm.')
    }
}

/** A fixed roster and one append-only history. Never reuse across matches. */
export function createBotFactory(
    configs: Parameters<CreateBotFactory>[0],
    observe?: BehavioralStrategyObserver,
): BotFactory {
    const configMap = new Map<PlayerId, BotConfig>()
    for (const [playerId, config] of configs) {
        validateConfig(config)
        configMap.set(playerId, { ...config })
    }

    const brains = new Map<PlayerId, BotBrain>()
    const createBehavioralBrain = createBehavioralBrainFactory(observe)

    return {
        brainFor(actorId) {
            const config = configMap.get(actorId)
            if (!config) throw new Error(`Unknown bot seat "${actorId}".`)

            let brain = brains.get(actorId)
            if (!brain) {
                switch (config.algorithm) {
                    case 'random':
                        brain = createRandomBrain()
                        break
                    case 'pands':
                        brain = createPandSBrain()
                        break
                    case 'behavioral':
                        brain = createBehavioralBrain(config)
                        break
                }
                brains.set(actorId, brain)
            }

            return brain
        },
    }
}
