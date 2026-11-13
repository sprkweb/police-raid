import { LOBBY_BOT_TACTICS } from '../../engine/bots/lobbyTactics'
import type { BotConfig } from '../../engine/bots/types'
import type { MatchConfig } from './types'

export function uint32(value: unknown, name: string): number {
    if (
        typeof value !== 'number' ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > 0xffffffff
    )
        throw new Error(`${name} must be an integer between 0 and 4294967295.`)
    return value
}

export function resolveBot(input: unknown): BotConfig {
    if (typeof input === 'string') {
        const tactic = LOBBY_BOT_TACTICS.find((entry) => entry.id === input)
        if (!tactic)
            throw new Error(
                `Unknown bot profile "${input}"; use random, level0, level1 or pands.`,
            )
        return { ...tactic.config }
    }
    if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new Error('Each bot must be a profile name or BotConfig object.')
    const value = input as Record<string, unknown>
    if (value.algorithm === 'random' || value.algorithm === 'pands') {
        if (Object.keys(value).some((key) => key !== 'algorithm'))
            throw new Error('Unexpected bot configuration field.')
        return { algorithm: value.algorithm }
    }
    if (
        value.algorithm !== 'behavioral' ||
        (value.level !== 0 && value.level !== 1)
    )
        throw new Error('Behavioral level must be 0 or 1 in the laboratory.')
    if (
        Object.keys(value).some(
            (key) =>
                ![
                    'algorithm',
                    'level',
                    'precision',
                    'expectedOthersPrecision',
                ].includes(key),
        )
    )
        throw new Error('Unexpected behavioral configuration field.')
    for (const key of ['precision', 'expectedOthersPrecision']) {
        if (
            typeof value[key] !== 'number' ||
            !Number.isFinite(value[key]) ||
            value[key] < 0
        )
            throw new Error(`${key} must be finite and non-negative.`)
    }
    return {
        algorithm: 'behavioral',
        level: value.level,
        precision: value.precision as number,
        expectedOthersPrecision: value.expectedOthersPrecision as number,
    }
}

export function resolveMatchConfig(input: unknown): MatchConfig {
    if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new Error(
            'Configuration must be a JSON object with bots and seed.',
        )
    const value = input as Record<string, unknown>
    if (Object.keys(value).some((key) => key !== 'bots' && key !== 'seed'))
        throw new Error(
            'Unknown match configuration field; expected bots and seed.',
        )
    if (
        !Array.isArray(value.bots) ||
        value.bots.length < 5 ||
        value.bots.length > 8
    )
        throw new Error('A match requires 5–8 bot seats.')
    return {
        bots: value.bots.map(resolveBot),
        seed: uint32(value.seed, 'seed'),
    }
}
