import { existsSync, readFileSync } from 'node:fs'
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
  [resolve(project, 'server/dns/providers/index.ts')]: shim('providers.ts'),
  [resolve(project, 'server/sources/jobs-ses.ts')]: shim('ses.ts'),
  [resolve(project, 'server/alerts/engine.ts')]: shim('engine.ts'),
}
const NODE: Record<string, string> = { 'node:crypto': shim('crypto.ts'), 'node:net': shim('net.ts'), 'node:url': shim('url.ts') }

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
      name: 'classic-script',
      enforce: 'post',
      transformIndexHtml: {
        order: 'post',
        handler: (html: string) =>
          html
            .replace(/\s*<script type="module"[^>]*><\/script>/, '')
            .replace(/<link rel="stylesheet" crossorigin/, '<link rel="stylesheet"')
            .replace('</body>', '  <script src="app.js"></script>\n  </body>'),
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
