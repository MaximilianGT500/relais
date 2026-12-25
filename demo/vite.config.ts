import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const project = resolve(import.meta.dirname, '..')
const snapshot = resolve(import.meta.dirname, 'public/data/snapshot.json')
const shim = (name: string) => resolve(import.meta.dirname, 'src/shims', name)

const SHIMS: Record<string, string> = {
  [resolve(project, 'server/lib/http.ts')]: shim('http.ts'),
  [resolve(project, 'server/lib/log.ts')]: shim('log.ts'),
  [resolve(project, 'server/lib/speech.ts')]: shim('speech.ts'),
  [resolve(project, 'server/dns/providers/index.ts')]: shim('providers.ts'),
  [resolve(project, 'server/services/index.ts')]: shim('services.ts'),
  [resolve(project, 'server/services/aws.ts')]: shim('aws.ts'),
  [resolve(project, 'web/src/lib/catalogs.ts')]: shim('catalogs.ts'),
  [resolve(project, 'server/alerts/engine.ts')]: shim('engine.ts'),
}
const NODE: Record<string, string> = { 'node:crypto': shim('crypto.ts'), 'node:net': shim('net.ts'), 'node:url': shim('url.ts') }

const languages = resolve(project, 'shared/languages')
const theme = resolve(project, 'web/public/theme.js')

function recordedStart(): number {
  if (!existsSync(snapshot)) throw new Error('Es fehlen die Daten für die Demo. Führe zuerst „npm run demo:record“ aus.')
  return (JSON.parse(readFileSync(snapshot, 'utf8')) as { start: number }).start
}

export default defineConfig({
  root: import.meta.dirname,
  base: './',
  define: { __START__: recordedStart() },
  plugins: [
    {
      name: 'browser-parts',
      enforce: 'pre',
      resolveId(source: string, importer: string | undefined) {
        if (NODE[source]) return NODE[source]
        if (source.startsWith('.') && importer) return SHIMS[resolve(dirname(importer), source)] ?? null
        return null
      },
    },
    react(),
    tailwindcss(),
    {
      name: 'languages',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'theme.js', source: readFileSync(theme, 'utf8') })
        for (const name of readdirSync(languages))
          this.emitFile({
            type: 'asset',
            fileName: `languages/${name}`,
            source: JSON.stringify(JSON.parse(readFileSync(resolve(languages, name), 'utf8'))),
          })
      },
      configureServer(server) {
        server.middlewares.use('/theme.js', (_request, response) => {
          response.setHeader('content-type', 'text/javascript').end(readFileSync(theme))
        })
        server.middlewares.use('/languages', (request, response, next) => {
          const name = request.url?.split('?')[0]?.slice(1) ?? ''
          if (!readdirSync(languages).includes(name)) return next()
          response.setHeader('content-type', 'application/json').end(readFileSync(resolve(languages, name)))
        })
      },
    },
    {
      name: 'classic-script',
      enforce: 'post',
      transformIndexHtml: {
        order: 'post',
        handler: (html: string, { bundle }) => {
          const app = bundle?.['app.js']
          const version = createHash('sha256')
            .update(app?.type === 'chunk' ? app.code : '')
            .digest('hex')
            .slice(0, 8)
          return html
            .replace(/\s*<script type="module"[^>]*><\/script>/, '')
            .replace(/<link rel="stylesheet" crossorigin/, '<link rel="stylesheet"')
            .replace('</body>', `  <script src="app.js?v=${version}"></script>\n  </body>`)
        },
      },
    },
  ],
  resolve: { alias: { '@': resolve(project, 'web/src'), '@shared': resolve(project, 'shared') } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2024',
    assetsInlineLimit: 0,
    modulePreload: false,
    chunkSizeWarningLimit: 2000,
    rolldownOptions: {
      transform: { define: { 'import.meta': '{}' } },
      output: {
        format: 'iife',
        codeSplitting: false,
        entryFileNames: 'app.js',
        assetFileNames: (asset) => (asset.names[0]?.endsWith('.css') ? 'app.css' : 'fonts/[name][extname]'),
      },
    },
  },
})
