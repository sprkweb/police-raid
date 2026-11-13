import { join } from 'node:path'

import type { BotConfig } from '../../engine/bots/types'
import type { Role } from '../../types/game'
import {
    createOutputDirectory,
    writeJson,
    writeMatchArtifacts,
} from './artifacts'
import { resolveMatchConfig, uint32 } from './config'
import { runMatch } from './runner'
import { SCHEMA_VERSION, type MatchManifest, type MatchSummary } from './types'

export function deriveMatchSeed(baseSeed: number, matchIndex: number): number {
    uint32(baseSeed, 'base-seed')
    uint32(matchIndex, 'matchIndex')
    // Odd multiplication is a permutation modulo 2^32: distinct indices never collide.
    return (baseSeed + Math.imul(matchIndex, 0x9e3779b9)) >>> 0
}

interface RoleProfileResult {
    role: Role
    profile: BotConfig
    seatOutcomes: { count: number; wins: number }
    matchTeamOutcomes: { count: number; wins: number }
}
export interface BatchResult {
    manifest: {
        schemaVersion: number
        kind: 'batch'
        config: { bots: BotConfig[] }
        games: number
        baseSeed: number
        seedDerivation: string
        traces: boolean
        code: MatchManifest['code']
        runtime: string
    }
    matches: { matchIndex: number; seed: number; summary: MatchSummary }[]
    summary: {
        byLineup: {
            playerCount: number
            bots: BotConfig[]
            games: number
            policeWins: number
            moleWins: number
        }
        byRoleProfile: RoleProfileResult[]
        samplingNote: string
    }
}

export async function runBatch(
    input: unknown,
    options: {
        games: number
        baseSeed: number
        out?: string
        traces?: boolean
    },
): Promise<BatchResult> {
    if (
        !Number.isInteger(options.games) ||
        options.games < 1 ||
        options.games > 1_000_000
    )
        throw new Error('games must be an integer between 1 and 1000000.')
    uint32(options.baseSeed, 'base-seed')
    if (!input || typeof input !== 'object' || Array.isArray(input))
        throw new Error('Batch config must be a JSON object containing bots.')
    const config = resolveMatchConfig({ ...input, seed: options.baseSeed })
    if (options.out) await createOutputDirectory(options.out)
    const matches: BatchResult['matches'] = []
    const groups = new Map<string, RoleProfileResult>()
    let policeWins = 0
    let code: MatchManifest['code'] | undefined
    for (let matchIndex = 0; matchIndex < options.games; matchIndex++) {
        const seed = deriveMatchSeed(options.baseSeed, matchIndex)
        const result = runMatch(
            { ...config, seed },
            { diagnostics: !!options.traces },
        )
        code ??= result.manifest.code
        matches.push({ matchIndex, seed, summary: result.summary })
        if (result.summary.winner === 'Police') policeWins++
        const teamsCounted = new Set<string>()
        for (const [seat, player] of result.manifest.setup.players.entries()) {
            const profile = config.bots[seat]
            const role = player.role!
            const key = `${role}:${JSON.stringify(profile)}`
            let group = groups.get(key)
            if (!group) {
                group = {
                    role,
                    profile,
                    seatOutcomes: { count: 0, wins: 0 },
                    matchTeamOutcomes: { count: 0, wins: 0 },
                }
                groups.set(key, group)
            }
            const won =
                role === 'Police'
                    ? result.summary.winner === 'Police'
                    : result.summary.winner === 'Moles'
            group.seatOutcomes.count++
            if (won) group.seatOutcomes.wins++
            if (!teamsCounted.has(key)) {
                teamsCounted.add(key)
                group.matchTeamOutcomes.count++
                if (won) group.matchTeamOutcomes.wins++
            }
        }
        if (options.out && options.traces)
            await writeMatchArtifacts(
                join(
                    options.out,
                    'matches',
                    String(matchIndex + 1).padStart(6, '0'),
                ),
                result,
            )
    }
    const result: BatchResult = {
        manifest: {
            schemaVersion: SCHEMA_VERSION,
            kind: 'batch',
            config: { bots: config.bots },
            games: options.games,
            baseSeed: options.baseSeed,
            seedDerivation:
                '(baseSeed + imul(zeroBasedMatchIndex, 0x9e3779b9)) >>> 0',
            traces: !!options.traces,
            code: code!,
            runtime: process.version,
        },
        matches,
        summary: {
            byLineup: {
                playerCount: config.bots.length,
                bots: config.bots,
                games: options.games,
                policeWins,
                moleWins: options.games - policeWins,
            },
            byRoleProfile: [...groups.values()].sort((a, b) =>
                `${a.role}:${JSON.stringify(a.profile)}`.localeCompare(
                    `${b.role}:${JSON.stringify(b.profile)}`,
                ),
            ),
            samplingNote:
                'Lineup games are match samples. Seat outcomes are correlated within a team/match. matchTeamOutcomes counts each role/profile once per match in which present; different profile groups from the same match remain correlated. Counts are denominators, not independent seat samples or a human-likeness score.',
        },
    }
    if (options.out) {
        await writeJson(join(options.out, 'manifest.json'), result.manifest)
        await writeJson(join(options.out, 'summary.json'), {
            ...result.summary,
            matches: result.matches,
        })
    }
    return result
}
