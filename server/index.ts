import { serve } from '@hono/node-server'
import { createRelais, VERSION } from './app.ts'
import { loadConfig } from './config.ts'
import { createDemo, wipeDemo, type Demo } from './demo/index.ts'
import { logger, setLevel } from './lib/log.ts'

process.umask(0o077)

const log = logger('relais')
const config = loadConfig(process.argv.includes('--demo') ? { ...process.env, DEMO: 'true' } : process.env)
setLevel(config.LOG_LEVEL)

let demo: Demo | null = null
if (config.DEMO) {
  wipeDemo(config)
  demo = createDemo()
}

const relais = createRelais(config, demo ? { network: demo.network } : {})
if (demo) await demo.begin(relais.ctx)
relais.start()

const server = serve({ fetch: relais.app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
  log.info(`Version ${VERSION} läuft auf Port ${info.port}${config.DEMO ? ' mit Demo-Daten' : ''}`)
})

let closing = false
async function shutdown(signal: string) {
  if (closing) return
  closing = true
  log.info(`${signal} empfangen, fahre herunter`)
  server.close()
  if ('closeAllConnections' in server) server.closeAllConnections()
  demo?.close()
  await relais.stop()
  process.exit(0)
}

process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('unhandledRejection', (reason) => log.error('Unbehandelter Fehler', reason))
