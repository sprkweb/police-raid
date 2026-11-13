import { readJson, readMatchArtifacts, writeMatchArtifacts } from './artifacts'
import { runBatch } from './batch'
import { resolveMatchConfig } from './config'
import { inspectMatch } from './inspect'
import { runMatch } from './runner'

const HELP = `Police Raid bot laboratory
  npm run bots -- match --bots level1,level0,pands,random,level1 --seed 42 --out artifacts/bots/match42
  npm run bots -- match --config lineup.json --seed 42 --out artifacts/bots/match42
  npm run bots -- inspect artifacts/bots/match42 --seat 1 --events 8:14 --all
  npm run bots -- batch --config lineup.json --games 1000 --base-seed 42 --out artifacts/bots/batch42

Config JSON: { "seed": 42, "bots": ["level1", "level0", "pands", "random", "level1"] }
Each seat can instead be an existing BotConfig, e.g.
{ "algorithm": "behavioral", "level": 1, "precision": 2, "expectedOthersPrecision": 1 }.
Supported profiles: random, level0, level1, pands. Requires 5–8 seats.
Seeds are uint32 integers. --seed overrides config.seed. No .env/network required.
inspect: seat and events are one-based; A:B includes both endpoints. Decisions
lead into event historyIndex+1. Default: first 20 events, top 5 rows per table.
--all includes every alternative, hypothesis and voter likelihood in that range.`

function parse(args: string[], allowed: string[], booleans: string[] = []) {
    const values: Record<string, string | boolean> = {}
    for (let i = 0; i < args.length; i++) {
        const flag = args[i]
        if (!flag.startsWith('--') || !allowed.includes(flag.slice(2)))
            throw new Error(`Unknown argument ${flag}. Use --help.`)
        const key = flag.slice(2)
        if (key in values) throw new Error(`Duplicate flag ${flag}.`)
        if (booleans.includes(key)) values[key] = true
        else {
            const value = args[++i]
            if (value === undefined || value.startsWith('--'))
                throw new Error(`Missing value for ${flag}.`)
            values[key] = value
        }
    }
    return values
}
function required(
    values: Record<string, string | boolean>,
    key: string,
): string {
    if (typeof values[key] !== 'string' || !values[key])
        throw new Error(`--${key} is required.`)
    return values[key] as string
}
export function numeric(
    value: string | boolean | undefined,
    name: string,
): number {
    if (typeof value !== 'string' || !/^\d+$/.test(value))
        throw new Error(`${name} must be a nonnegative integer.`)
    const number = Number(value)
    if (!Number.isSafeInteger(number))
        throw new Error(`${name} exceeds the safe integer range.`)
    return number
}

export async function runCli(
    args: string[],
    io = {
        out: (s: string) => console.log(s),
        err: (s: string) => console.error(s),
    },
): Promise<number> {
    try {
        const [command, ...rest] = args
        if (args.length === 0 || command === '--help' || command === 'help') {
            io.out(HELP)
            return 0
        }
        if (command === 'match') {
            const flags = parse(
                rest,
                ['bots', 'config', 'seed', 'out', 'no-diagnostics'],
                ['no-diagnostics'],
            )
            if (!!flags.bots === !!flags.config)
                throw new Error('Choose exactly one of --bots or --config.')
            const raw = flags.config
                ? await readJson(required(flags, 'config'))
                : { bots: required(flags, 'bots').split(',') }
            if (!raw || typeof raw !== 'object' || Array.isArray(raw))
                throw new Error('Configuration must be a JSON object.')
            const config = resolveMatchConfig({
                ...raw,
                ...(flags.seed === undefined
                    ? {}
                    : { seed: numeric(flags.seed, 'seed') }),
            })
            const out = required(flags, 'out')
            const result = runMatch(config, {
                diagnostics: !flags['no-diagnostics'],
            })
            await writeMatchArtifacts(out, result)
            io.out(
                `Saved match seed ${config.seed} to ${out}: ${result.summary.winner} win ${result.summary.scores.police}:${result.summary.scores.moles}, ${result.summary.eventCount} events, ${result.summary.decisionCount} decisions.`,
            )
        } else if (command === 'batch') {
            const flags = parse(
                rest,
                ['config', 'games', 'base-seed', 'out', 'traces'],
                ['traces'],
            )
            const result = await runBatch(
                await readJson(required(flags, 'config')),
                {
                    games: numeric(required(flags, 'games'), 'games'),
                    baseSeed: numeric(
                        required(flags, 'base-seed'),
                        'base-seed',
                    ),
                    out: required(flags, 'out'),
                    traces: !!flags.traces,
                },
            )
            io.out(
                `Saved ${result.matches.length} matches to ${flags.out}: Police ${result.summary.byLineup.policeWins}, Moles ${result.summary.byLineup.moleWins}. Each match seed is recorded in summary.json.`,
            )
        } else if (command === 'inspect') {
            const directory = rest[0]
            if (!directory || directory.startsWith('--'))
                throw new Error('inspect requires an artifact directory.')
            const flags = parse(
                rest.slice(1),
                ['seat', 'events', 'all'],
                ['all'],
            )
            let events: [number, number] | undefined
            if (flags.events !== undefined) {
                const parts = required(flags, 'events').split(':')
                if (parts.length !== 2)
                    throw new Error('events must be an inclusive A:B range.')
                events = [
                    numeric(parts[0], 'events'),
                    numeric(parts[1], 'events'),
                ]
            }
            io.out(
                inspectMatch(await readMatchArtifacts(directory), {
                    seat:
                        flags.seat === undefined
                            ? undefined
                            : numeric(flags.seat, 'seat'),
                    events,
                    all: !!flags.all,
                }),
            )
        } else throw new Error(`Unknown command "${command}". Use --help.`)
        return 0
    } catch (error) {
        io.err(
            `Bot laboratory: ${error instanceof Error ? error.message : error}`,
        )
        return 1
    }
}
