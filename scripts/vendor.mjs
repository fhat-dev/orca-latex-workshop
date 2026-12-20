// Rebuilds the third-party files the plugin ships, so an installed copy needs no npm install.
//   editor/vendor/codemirror.mjs + NOTICE.txt  from editor/vendor/codemirror-entry.mjs
//   browser/vendor/embedpdf/                   the files @embedpdf/viewer's embedpdf.js loads
// Run `npm ci && npm run vendor`; `npm run vendor -- --check` fails if the committed copies differ.
import { build } from 'esbuild'
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const check = process.argv.includes('--check')
const out = check ? await mkdtemp(join(tmpdir(), 'latex-workshop-vendor-')) : root

async function licenseText(dir) {
  const names = (await readdir(dir)).filter((name) => /^(licen[cs]e|copying)(\.|$)/i.test(name)).sort()
  if (!names.length) throw new Error(`No licence file in ${relative(root, dir)}`)
  return (await readFile(join(dir, names[0]), 'utf8')).trim()
}

function packageDir(file) {
  const parts = relative(root, file).split(sep)
  const at = parts.lastIndexOf('node_modules')
  if (at < 0) return null
  const length = parts[at + 1].startsWith('@') ? 2 : 1
  return join(root, ...parts.slice(0, at + 1 + length))
}

async function codemirror() {
  const result = await build({
    entryPoints: [join(root, 'editor/vendor/codemirror-entry.mjs')],
    outfile: join(out, 'editor/vendor/codemirror.mjs'),
    bundle: true,
    format: 'esm',
    minify: true,
    legalComments: 'none',
    target: 'es2022',
    metafile: true,
    logLevel: 'warning',
  })
  const dirs = new Set(Object.keys(result.metafile.inputs).map((input) => packageDir(resolve(root, input))).filter(Boolean))
  const notices = []
  for (const dir of [...dirs].sort()) {
    const { name, version } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
    notices.push(`${name} ${version}\n\n${await licenseText(dir)}\n`)
  }
  await writeFile(join(out, 'editor/vendor/NOTICE.txt'), notices.join('\n'))
}

// Chunks the review page never loads, which carry a binary as text: the inline engine (the page
// uses the worker file) and its worker source as one big string.
const unusedChunk = /^chunks\/(?:inline-transport|embedpdf-worker\.source)-[\w-]+\.js$/
// A module that is a font, PDF or wasm file in base64 (the standard-14, signature and fallback
// fonts, the stamp sheets, the PDF-form JavaScript sandbox). The page turns off the fallback fonts
// and removes the signature, stamp and form tools, so it never imports them.
const binarySignatures = ['AAEAAA', 'T1RUTw', 'd09GR', 'd09GMg', 'dHJ1ZQ', 'JVBERi', 'AGFzbQ']
function embedsBinary(source) {
  for (const [run] of source.matchAll(/[A-Za-z0-9+/]{16384,}={0,2}/g)) {
    if (binarySignatures.some((signature) => run.startsWith(signature))) return true
  }
  return false
}

// Follow embedpdf.js through its imports, workers and the PDFium .wasm, skipping source maps,
// types and the chunks above.
async function embedpdf() {
  const dist = join(root, 'node_modules/@embedpdf/viewer/dist')
  const target = join(out, 'browser/vendor/embedpdf')
  const seen = new Set()
  const skipped = new Set()
  const queue = ['embedpdf.js']
  const reference =
    /(?:from\s*|import\s*\(\s*|import\s+|new URL\(\s*|new Worker\(\s*)["'`]((?:\.{1,2}\/)?[\w./-]+\.(?:js|mjs|wasm|json))["'`]|["'`]((?:\.{1,2}\/)?[\w./-]+\.(?:wasm|json))["'`]/g
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file) || skipped.has(file)) continue
    if (!file.endsWith('.js')) {
      seen.add(file)
      continue
    }
    const source = await readFile(join(dist, file), 'utf8')
    if (unusedChunk.test(file.split(sep).join('/')) || embedsBinary(source)) {
      skipped.add(file)
      continue
    }
    seen.add(file)
    for (const match of source.matchAll(reference)) {
      for (const base of [dirname(file), '.']) {
        const next = relative(dist, resolve(dist, base, match[1] ?? match[2]))
        if (!next.startsWith('..') && (await stat(join(dist, next)).catch(() => null))?.isFile()) {
          queue.push(next)
          break
        }
      }
    }
  }
  if (!check) await rm(target, { recursive: true, force: true })
  for (const file of [...seen].sort()) {
    await mkdir(dirname(join(target, file)), { recursive: true })
    await copyFile(join(dist, file), join(target, file))
  }
  const pkg = JSON.parse(await readFile(join(dist, '../package.json'), 'utf8'))
  await writeFile(
    join(target, 'NOTICE.txt'),
    `${pkg.name} ${pkg.version} (${pkg.license})\nFiles copied unmodified from the package's dist folder. Left out, as the review page never loads them: the inline engine, the base64 fonts, stamp sheets and the PDF-form JavaScript sandbox.\n\n${await licenseText(join(dist, '..'))}\n`,
  )
  return { copied: seen.size, skipped: skipped.size }
}

async function files(dir, base = dir) {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? files(join(dir, entry.name), base) : [relative(base, join(dir, entry.name))])),
  )
  return nested.flat().sort()
}

await codemirror()
const count = await embedpdf()

if (check) {
  const differences = []
  for (const dir of ['editor/vendor', 'browser/vendor']) {
    const built = await files(join(out, dir))
    const committed = (await files(join(root, dir))).filter((file) => file !== 'codemirror-entry.mjs')
    for (const file of new Set([...built, ...committed])) {
      const [a, b] = await Promise.all([join(out, dir, file), join(root, dir, file)].map((path) => readFile(path).catch(() => null)))
      if (!a || !b || !a.equals(b)) differences.push(join(dir, file))
    }
  }
  await rm(out, { recursive: true, force: true })
  if (differences.length) {
    console.error(`Vendored files differ from a fresh build:\n  ${differences.join('\n  ')}\nRun npm run vendor.`)
    process.exit(1)
  }
  console.log('Vendored files match a fresh build.')
} else {
  console.log(`Wrote editor/vendor/codemirror.mjs and ${count.copied} EmbedPDF files to browser/vendor/embedpdf, leaving out ${count.skipped}.`)
}
