import { createServer } from 'vite'

// Vite owns the declared TypeScript loader; middleware mode opens no listener.
const server = await createServer({
    configFile: false,
    appType: 'custom',
    server: { middlewareMode: true, watch: null, hmr: false, ws: false },
    optimizeDeps: { noDiscovery: true, include: [] },
    define: { 'import.meta.env.DEV': 'false' },
})
try {
    const { runCli } = await server.ssrLoadModule(
        '/src/devtools/bot-lab/cli.ts',
    )
    process.exitCode = await runCli(process.argv.slice(2))
} finally {
    await server.close()
}
