import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { performance } from 'node:perf_hooks'

import { createServer } from 'vite'

const args = process.argv.slice(2)
const options = { games: 200, warmup: 30, seed: 42, source: process.cwd() }
for (let i = 0; i < args.length; i += 2) {
    const key = args[i].slice(2)
    if (
        !args[i].startsWith('--') ||
        !Object.hasOwn(options, key) ||
        args[i + 1] === undefined
    )
        throw new Error(
            'Usage: npm run bench:bots -- [--source path] [--games 200] [--warmup 30] [--seed 42]',
        )
    options[key] = key === 'source' ? resolve(args[i + 1]) : Number(args[i + 1])
}
for (const key of ['games', 'warmup', 'seed']) {
    if (
        !Number.isSafeInteger(options[key]) ||
        options[key] < (key === 'games' ? 1 : 0)
    )
        throw new Error(
            `${key} must be a ${key === 'games' ? 'positive' : 'nonnegative'} integer`,
        )
}
if (options.seed > 0xffffffff) throw new Error('seed must fit uint32')

const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: {
        middlewareMode: true,
        watch: null,
        hmr: false,
        ws: false,
        fs: { allow: [options.source] },
    },
    optimizeDeps: { noDiscovery: true, include: [] },
    define: { 'import.meta.env.DEV': 'false' },
})
try {
    const load = (path) => server.ssrLoadModule(`${options.source}/src/${path}`)
    const [
        { GameEngine },
        { createSeededRandom },
        { GamePhase },
        { LOBBY_BOT_TACTICS },
    ] = await Promise.all([
        load('engine/GameEngine.ts'),
        load('engine/rng.ts'),
        load('types/game.ts'),
        load('engine/bots/lobbyTactics.ts'),
    ])
    const config = LOBBY_BOT_TACTICS.find(({ id }) => id === 'level1').config
    const ids = Array.from({ length: 5 }, (_, i) => `bot-${i + 1}`)
    function match(seed) {
        const engine = new GameEngine(ids[0], 'Officer 1', () => {}, {
            random: createSeededRandom(seed),
            now: () => 0,
            timersEnabled: false,
            voteResultDurationMs: 0,
            roundEndDurationMs: 0,
            botConfigsBySeat: Object.fromEntries(ids.map((id) => [id, config])),
        })
        for (const id of ids.slice(1)) engine.addPlayer(id, id)
        engine.startGame()
        for (
            let round = 0;
            engine.getState().phase !== GamePhase.GameOver;
            round++
        ) {
            if (round >= 5 || engine.getState().phase !== GamePhase.Discussion)
                throw new Error('Match failed to finish normally')
            engine.endDiscussion()
        }
        return engine.getState()
    }
    const seedFor = (i) => (options.seed + Math.imul(i, 0x9e3779b9)) >>> 0
    for (let i = 0; i < options.warmup; i++) match(seedFor(i))
    const times = []
    let raids = 0,
        ballots = 0
    for (let i = 0; i < options.games; i++) {
        const start = performance.now()
        const state = match(seedFor(options.warmup + i))
        times.push(performance.now() - start)
        raids += state.history.filter(({ kind }) => kind === 'raid').length
        ballots += state.history.filter(({ kind }) => kind === 'votes').length
    }
    const total = times.reduce((sum, time) => sum + time, 0)
    times.sort((a, b) => a - b)
    const percentile = (p) => times[Math.ceil(p * times.length) - 1]
    console.log(
        JSON.stringify(
            {
                source: options.source,
                revision: execFileSync('git', ['rev-parse', 'HEAD'], {
                    cwd: options.source,
                    encoding: 'utf8',
                }).trim(),
                node: process.version,
                players: 5,
                config,
                games: options.games,
                warmup: options.warmup,
                baseSeed: options.seed,
                timing: 'Engine construction, seating and complete match; no timers, debug traces, file writes or module-loading time.',
                milliseconds: {
                    mean: total / times.length,
                    median: percentile(0.5),
                    p95: percentile(0.95),
                    min: times[0],
                    max: times.at(-1),
                    total,
                },
                gamesPerSecond: (1000 * times.length) / total,
                averageRaids: raids / times.length,
                averageBallots: ballots / times.length,
            },
            null,
            2,
        ),
    )
} finally {
    await server.close()
}
