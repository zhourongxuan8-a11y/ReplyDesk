import { build } from 'esbuild'
import { cp, mkdir, copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { writeIcons } from './icons.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = resolve(root, process.argv[2] ?? 'dist')
await mkdir(output, { recursive: true })
await cp(resolve(root, 'extension'), output, { recursive: true })
const licensePath = resolve(output, 'licenses')
await mkdir(licensePath, { recursive: true })
await Promise.all([
  build({
    absWorkingDir: root,
    entryPoints: { background: 'src/background.ts', ui: 'src/ui/main.tsx', 'sheet-worker': 'src/sheet-worker.ts' },
    bundle: true,
    format: 'esm',
    outdir: output,
    target: 'chrome116',
    legalComments: 'linked',
    minify: true,
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  }),
  build({
    absWorkingDir: root,
    entryPoints: { content: 'src/content/index.ts' },
    bundle: true,
    format: 'iife',
    outdir: output,
    target: 'chrome116',
    minify: true,
  }),
  copyFile(resolve(root, 'src/ui/ui.css'), resolve(output, 'ui.css')),
  writeIcons(resolve(output, 'icons')),
  ...['react', 'react-dom', 'scheduler', 'xlsx'].map(name => copyFile(resolve(root, 'node_modules', name, 'LICENSE'), resolve(licensePath, name + '.txt'))),
])
process.stdout.write(`ReplyDesk built at ${output}\n`)
