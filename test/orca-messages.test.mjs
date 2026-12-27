// Orca refuses a panel request or reply that is not plain JSON, and `undefined` is not. The other
// tests call the handlers directly, so this file checks what crosses between editor and worker.
import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { indexRequest } from '../editor/features/completion.js'
import { registerCompletion } from '../worker/completion.mjs'
import { registerHover } from '../worker/hover/index.mjs'
import { registerNavigation } from '../worker/navigation/register.mjs'

/** The places in `value` that JSON cannot hold. */
function notJson(value, at = '$') {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return []
  if (typeof value === 'number') return Number.isFinite(value) ? [] : [at]
  if (Array.isArray(value)) return value.flatMap((item, index) => notJson(item, `${at}[${index}]`))
  if (typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return [at]
  return Object.entries(value).flatMap(([key, item]) => notJson(item, `${at}.${key}`))
}

// Never built, so labels have no number or page; `sec:two` has no type and `gls` no description.
const files = {
  'main.tex': `\\documentclass{article}
\\newcommand{\\foo}[1]{#1}
\\newcommand{\\bare}{x}
\\newenvironment{bar}{}{}
\\newglossaryentry{gls}{name={Gls}}
\\begin{document}
\\section{One}\\label{sec:one}
\\input{two}
\\begin{figure}\\includegraphics{fig.png}\\label{fig:none}\\end{figure}
\\begin{equation}\\label{eq:one} x \\end{equation}
\\bibliography{refs}
\\end{document}
`,
  'two.tex': '\\section{Two}\\label{sec:two}\n',
  'refs.bib': '@misc{k, title={T}}\n',
  'fig.png': 'x'
}

async function handlers(t) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-messages-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) await writeFile(path.join(root, name), text)
  const session = { workspace: { id: 'w', path: root }, root: 'main.tex', settings: {}, latest: null, signal: undefined, touch() {} }
  const handle = new Map()
  const orca = { panels: { handle: (name, run) => handle.set(name, run) } }
  registerCompletion(orca, { session: async () => session, settings: () => ({}) })
  registerHover(orca, async () => session)
  registerNavigation(orca, { sessions: new Map([['k', Promise.resolve({ session })]]), openSource: async () => ({ opened: true }) })
  return async (name, input) => {
    assert.deepEqual(notJson(input), [], `${name} request`)
    const reply = await handle.get(name)(input)
    assert.deepEqual(notJson(reply), [], `${name} reply to ${JSON.stringify(input)}`)
    return reply
  }
}

test('the first completion index request and its reply are plain JSON', async (t) => {
  const request = await handlers(t)
  assert.deepEqual(notJson(indexRequest('k', undefined)), [])
  const index = await request('complete.index', indexRequest('k', undefined))
  assert.deepEqual(index.labels.map(({ name }) => name).sort(), ['eq:one', 'fig:none', 'sec:one', 'sec:two'])
  assert.deepEqual(index.bib.map(({ key }) => key), ['k'])
  assert.deepEqual(await request('complete.index', indexRequest('k', index.version)), { unchanged: true, version: index.version })
})

test('hover, outline and definition replies are plain JSON for a document never built', async (t) => {
  const request = await handlers(t)
  const at = { key: 'k', sourceFile: 'main.tex', text: null }
  for (const label of ['sec:two', 'fig:none', 'eq:one']) assert.equal((await request('hover.ref', { ...at, label })).found, true)
  assert.equal((await request('hover.ref', { ...at, label: 'gone' })).found, false)
  assert.equal((await request('hover.cite', { key: 'k', keys: ['k', 'gone'] })).entries.length, 2)
  assert.ok(await request('hover.graphics', { ...at, path: 'fig.png' }))
  assert.ok((await request('outline.tree', { key: 'k', file: 'main.tex', text: null, floats: true })).items.length)
  for (const [kind, name] of [['ref', 'sec:two'], ['cite', 'k'], ['macro', 'foo'], ['macro', 'bare']]) {
    assert.ok(await request('outline.definition', { key: 'k', file: 'main.tex', text: null, kind, name, dir: null }), `${kind} ${name}`)
  }
  assert.equal(await request('outline.definition', { key: 'k', file: 'main.tex', text: null, kind: 'ref', name: 'gone', dir: null }), null)
})
