import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { readMatchArtifacts, writeMatchArtifacts } from '../artifacts'
import { runCli } from '../cli'
import { resolveMatchConfig } from '../config'
import { inspectMatch } from '../inspect'
import { runMatch } from '../runner'

const config = resolveMatchConfig({
    bots: ['level1', 'level0', 'pands', 'random', 'level1'],
    seed: 42,
})
const directory = () => mkdtemp(join(tmpdir(), 'bot-lab-test-'))

describe('laboratory artifact boundary', () => {
    it('round-trips the versioned public timeline and diagnostics without engine state', async () => {
        const out = await directory()
        const result = runMatch(config)
        await writeMatchArtifacts(out, result)
        const read = await readMatchArtifacts(out)
        expect(read).toEqual({
            manifest: result.manifest,
            trace: result.trace,
            summary: result.summary,
        })
        expect(
            JSON.parse(await readFile(join(out, 'manifest.json'), 'utf8'))
                .schemaVersion,
        ).toBe(1)
        await expect(writeMatchArtifacts(out, result)).rejects.toThrow(
            /nonempty/i,
        )
    })

    it.each([
        'schema',
        'manifest-json',
        'trace-json',
        'trace-shape',
        'summary-count',
        'missing',
    ])('rejects corrupt/incomplete %s artifacts', async (kind) => {
        const out = await directory()
        if (kind === 'missing') {
            await expect(readMatchArtifacts(out)).rejects.toThrow(/manifest/)
            return
        }
        await writeMatchArtifacts(out, runMatch(config))
        if (kind === 'schema') {
            const manifest = JSON.parse(
                await readFile(join(out, 'manifest.json'), 'utf8'),
            )
            manifest.schemaVersion = 999
            await writeFile(
                join(out, 'manifest.json'),
                JSON.stringify(manifest),
            )
        } else if (kind === 'manifest-json')
            await writeFile(join(out, 'manifest.json'), '{')
        else if (kind === 'trace-json')
            await writeFile(join(out, 'trace.jsonl'), '{\n')
        else if (kind === 'trace-shape')
            await writeFile(join(out, 'trace.jsonl'), '{"type":"decision"}\n')
        else {
            const summary = JSON.parse(
                await readFile(join(out, 'summary.json'), 'utf8'),
            )
            summary.eventCount++
            await writeFile(join(out, 'summary.json'), JSON.stringify(summary))
        }
        await expect(readMatchArtifacts(out)).rejects.toThrow(
            /schema|manifest|trace|summary/i,
        )
    })

    it.each([
        {
            winner: 'Police',
            scores: { police: 0, moles: 0 },
            terminalReason: 'score',
        },
        { winner: 'Police' },
        { terminalReason: 'rejection-limit' },
    ])(
        'rejects a summary contradicting the recorded public outcome %#',
        async (tamper) => {
            const out = await directory()
            const result = runMatch(config)
            expect(result.summary.winner).toBe('Moles')
            await writeMatchArtifacts(out, result)
            await writeFile(
                join(out, 'summary.json'),
                JSON.stringify({ ...result.summary, ...tamper }),
            )
            await expect(readMatchArtifacts(out)).rejects.toThrow(
                /summary.*(score|winner|terminal|outcome)/i,
            )
        },
    )

    it('uses one-based inclusive event and seat filters with complete selected-event detail', () => {
        const result = runMatch(config)
        const output = inspectMatch(result, {
            seat: 1,
            events: [1, 2],
            all: true,
        })
        expect(output).toContain('Event 1: proposal')
        expect(output).toContain('Event 2: votes')
        expect(output).not.toContain('Event 3:')
        expect(output).toContain('bot-1')
        expect(output).not.toMatch(/Decision \d+.*bot-2/)
        expect(output).toContain('utility=')
        expect(output).toContain('Common hypotheses')
        expect(output).toContain('Actor-conditioned')
        expect(output).toContain('Likelihood')
        expect(output).toContain('bot-1,bot-2')
    })

    it.each([
        { seat: 0 },
        { seat: 6 },
        { events: [0, 1] },
        { events: [2, 1] },
        { events: [1, 999] },
    ])('rejects out-of-range inspection filters %#', (filters) => {
        expect(() =>
            inspectMatch(
                runMatch(config),
                filters as { seat?: number; events?: [number, number] },
            ),
        ).toThrow(/seat|events/i)
    })

    it('runs match and inspect through the CLI adapter and rejects ambiguous flags', async () => {
        const out = await directory()
        const log: string[] = []
        const io = {
            out: (s: string) => log.push(s),
            err: (s: string) => log.push(s),
        }
        expect(
            await runCli(
                [
                    'match',
                    '--bots',
                    'level1,level0,pands,random,level1',
                    '--seed',
                    '42',
                    '--out',
                    out,
                ],
                io,
            ),
        ).toBe(0)
        expect(
            await runCli(
                ['inspect', out, '--seat', '1', '--events', '1:2'],
                io,
            ),
        ).toBe(0)
        expect(log.join('\n')).toContain('utility=')
        expect(
            await runCli(
                [
                    'match',
                    '--bots',
                    'random,random,random,random,random',
                    '--seed',
                    'garbage',
                    '--out',
                    out,
                ],
                io,
            ),
        ).toBe(1)
        expect(await runCli(['match', '--seed', '1', '--seed', '2'], io)).toBe(
            1,
        )
        expect(await runCli(['inspect', out, '--unknown'], io)).toBe(1)
        expect(await runCli(['inspect', out, '--events', '2:1'], io)).toBe(1)
    })
})
