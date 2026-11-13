import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { deriveMatchSeed, runBatch } from '../batch'
import { runCli } from '../cli'
import { resolveMatchConfig } from '../config'
import { runMatch } from '../runner'

const bots = ['level1', 'level0', 'pands', 'random', 'level1']

describe('laboratory batch experiments', () => {
    it('derives distinct uint32 seeds by zero-based index independently of order', () => {
        expect(deriveMatchSeed(42, 0)).toBe(42)
        expect(deriveMatchSeed(42, 1)).toBe(2654435811)
        const seeds = Array.from({ length: 10000 }, (_, i) =>
            deriveMatchSeed(0xffffffff, i),
        )
        expect(new Set(seeds).size).toBe(seeds.length)
        expect(
            [10, 1, 0, 3].map((i) => deriveMatchSeed(0xffffffff, i)),
        ).toEqual([seeds[10], seeds[1], seeds[0], seeds[3]])
    })

    it('repeats summaries and reproduces an individual game using its recorded seed', async () => {
        const first = await runBatch({ bots }, { games: 3, baseSeed: 42 })
        const second = await runBatch({ bots }, { games: 3, baseSeed: 42 })
        expect(second.summary).toEqual(first.summary)
        expect(second.matches).toEqual(first.matches)
        const individual = runMatch(
            resolveMatchConfig({ bots, seed: first.matches[1].seed }),
            { diagnostics: false },
        )
        expect(individual.summary).toEqual(first.matches[1].summary)
        expect(first.matches.map((m) => m.seed)).toEqual([
            42, 2654435811, 1013904284,
        ])
    })

    it('counts same-team seats separately from match-team samples', async () => {
        const result = await runBatch(
            { bots: Array(5).fill('random') },
            { games: 3, baseSeed: 42 },
        )
        expect(result.summary.byLineup.games).toBe(3)
        expect(
            result.summary.byLineup.policeWins +
                result.summary.byLineup.moleWins,
        ).toBe(3)
        const police = result.summary.byRoleProfile.find(
            (row) => row.role === 'Police',
        )!
        const moles = result.summary.byRoleProfile.find(
            (row) => row.role === 'Mole',
        )!
        expect(police.seatOutcomes.count).toBe(9)
        expect(police.matchTeamOutcomes.count).toBe(3)
        expect(moles.seatOutcomes.count).toBe(6)
        expect(moles.matchTeamOutcomes.count).toBe(3)
        expect(police.seatOutcomes.wins).toBe(police.matchTeamOutcomes.wins * 3)
        expect(moles.seatOutcomes.wins).toBe(moles.matchTeamOutcomes.wins * 2)
    })

    it.each([
        { games: 0, baseSeed: 1 },
        { games: 1.1, baseSeed: 1 },
        { games: 1000001, baseSeed: 1 },
        { games: 1, baseSeed: -1 },
        { games: 1, baseSeed: 4294967296 },
    ])('rejects invalid batch limits %#', async (options) => {
        await expect(runBatch({ bots }, options)).rejects.toThrow(
            /games|base.seed/i,
        )
    })

    it('persists seed metadata by default and optional complete match traces via CLI', async () => {
        const root = await mkdtemp(join(tmpdir(), 'bot-lab-batch-'))
        const { writeFile } = await import('node:fs/promises')
        const config = join(root, 'lineup.json')
        await writeFile(config, JSON.stringify({ bots }))
        const out = join(root, 'results')
        const logs: string[] = []
        const io = {
            out: (s: string) => logs.push(s),
            err: (s: string) => logs.push(s),
        }
        expect(
            await runCli(
                [
                    'batch',
                    '--config',
                    config,
                    '--games',
                    '2',
                    '--base-seed',
                    '42',
                    '--out',
                    out,
                    '--traces',
                ],
                io,
            ),
        ).toBe(0)
        const manifest = JSON.parse(
            await readFile(join(out, 'manifest.json'), 'utf8'),
        )
        expect(manifest.kind).toBe('batch')
        expect(manifest.seedDerivation).toContain('9e3779b9')
        const summary = JSON.parse(
            await readFile(join(out, 'summary.json'), 'utf8'),
        )
        expect(summary.matches.map((m: { seed: number }) => m.seed)).toEqual([
            42, 2654435811,
        ])
        expect(
            JSON.parse(
                await readFile(
                    join(out, 'matches', '000002', 'manifest.json'),
                    'utf8',
                ),
            ).config.seed,
        ).toBe(2654435811)
        expect(
            await runCli(
                [
                    'batch',
                    '--config',
                    config,
                    '--games',
                    '2',
                    '--base-seed',
                    '42',
                    '--out',
                    out,
                ],
                io,
            ),
        ).toBe(1)
    })

    it('never aggregates numerically invalid native models when traces are disabled', async () => {
        const overflowing = {
            bots: Array(5).fill({
                algorithm: 'behavioral',
                level: 1,
                precision: 1000,
                expectedOthersPrecision: 1000,
            }),
        }
        await expect(
            runBatch(overflowing, { games: 1, baseSeed: 42 }),
        ).rejects.toThrow(/nonfinite|numerical|overflow/i)
    })
})
