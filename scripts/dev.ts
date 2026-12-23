import { spawn, type ChildProcess } from 'node:child_process'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const demo = process.argv.includes('--demo')

const run = (...args: string[]): ChildProcess => spawn(process.execPath, args, { cwd: root, stdio: 'inherit' })

const children = [
  run('--env-file-if-exists=.env', '--watch', 'server/index.ts', ...(demo ? ['--demo'] : [])),
  run('node_modules/vite/bin/vite.js'),
]

const stop = () => children.forEach((child) => child.kill())
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const child of children) child.on('exit', stop)
