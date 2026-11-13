import { describe, expect, it } from 'vitest'

import { BALANCE, type PlayerCount } from '../../../engine/constants'
import { GamePhase, Role } from '../../../types/game'
import { resolveMatchConfig } from '../config'
import { runMatch } from '../runner'

describe('bot laboratory runner', () => {
    it.each([5, 6, 7, 8] as PlayerCount[])(
        'completes legal %i-seat real-engine matches',
        (count) => {
            const bots = [
                'level1',
                'level0',
                'pands',
                'random',
                'level1',
                'pands',
                'level0',
                'random',
            ].slice(0, count)
            const result = runMatch(resolveMatchConfig({ bots, seed: 42 }))
            expect(result.state.phase).toBe(GamePhase.GameOver)
            expect(['Police', 'Moles']).toContain(result.summary.winner)
            expect(
                result.manifest.setup.players.every((p) =>
                    p.id.startsWith('bot-'),
                ),
            ).toBe(true)
            for (const raid of result.state.raidResults) {
                expect(new Set(raid.team).size).toBe(
                    BALANCE[count].teamSizes[raid.round - 1],
                )
                const moles = raid.team.filter(
                    (id) =>
                        result.state.players.find((p) => p.id === id)?.role ===
                        Role.Mole,
                )
                expect(raid.sabotageCount).toBeLessThanOrEqual(moles.length)
            }
            expect(result.summary.eventCount).toBe(result.state.history.length)
            expect(result.summary.decisionCount).toBeGreaterThan(0)
        },
    )

    it('repeats the same public history, decisions and result with fresh per-match resources', () => {
        const config = resolveMatchConfig({
            bots: ['level1', 'level0', 'pands', 'pands', 'level1'],
            seed: 23,
        })
        const first = runMatch(config)
        runMatch({ ...config, seed: 998 })
        const second = runMatch(config)
        expect(second.state).toEqual(first.state)
        expect(second.trace).toEqual(first.trace)
        expect(second.summary).toEqual(first.summary)
        expect(second.state).not.toBe(first.state)
    })

    it.each([
        { bots: ['random'], seed: 1 },
        { bots: Array(5).fill('unknown'), seed: 1 },
        { bots: Array(5).fill('level0'), seed: -1 },
        { bots: Array(5).fill('level0'), seed: 4294967296 },
        { bots: Array(5).fill('level0'), seed: 1.1 },
        {
            bots: Array(5).fill({
                algorithm: 'behavioral',
                level: 1,
                precision: -1,
                expectedOthersPrecision: 1,
            }),
            seed: 1,
        },
        {
            bots: Array(5).fill({
                algorithm: 'behavioral',
                level: 2,
                precision: 1,
                expectedOthersPrecision: 1,
            }),
            seed: 1,
        },
    ])('rejects invalid configuration %#', (input) => {
        expect(() => resolveMatchConfig(input)).toThrow()
    })
})
