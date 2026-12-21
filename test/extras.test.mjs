import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const pluginRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const readJson = async (file) => JSON.parse(await readFile(path.join(pluginRoot, file), 'utf8'))

function includes(rule, found = new Set()) {
  if (Array.isArray(rule)) {
    for (const item of rule) includes(item, found)
  } else if (rule && typeof rule === 'object') {
    for (const [key, value] of Object.entries(rule)) {
      if (key === 'include' && typeof value === 'string') found.add(value)
      else includes(value, found)
    }
  }
  return found
}

test('every contributed syntax loads a grammar with its scope and a configuration Orca accepts', async () => {
  const { contributes } = await readJson('orca-plugin.json')
  const syntaxes = contributes.syntaxes
  assert.deepEqual(syntaxes.map(({ id }) => id), ['latex', 'tex', 'doctex', 'bibtex', 'bibtex-style'])
  const ours = new Set(syntaxes.map(({ scopeName }) => scopeName))
  const claimed = syntaxes.flatMap(({ extensions }) => extensions)
  assert.equal(new Set(claimed).size, claimed.length, 'two syntaxes claim the same extension')
  assert.ok(!claimed.includes('.log'), 'a .log grammar would recolour every log file')
  const printable = /^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u
  for (const syntax of syntaxes) {
    const grammar = await readJson(syntax.path)
    assert.equal(grammar.scopeName, syntax.scopeName, syntax.path)
    for (const include of includes(grammar)) {
      if (include.startsWith('#') || include === '$self' || include === '$base') continue
      const scope = include.split('#')[0]
      // Orca leaves scopes from outside the plugin plain; a scope of ours must exist.
      if (/^text\.tex\b|^text\.bibtex\b|^source\.bst\b/.test(scope) && !/markdown_latex_combined/.test(scope)) {
        assert.ok(ours.has(scope), `${syntax.path} includes ${scope}, which no syntax contributes`)
      }
    }
    const config = await readJson(syntax.configuration)
    assert.ok(printable.test(config.comments.lineComment))
    assert.ok(config.brackets.length <= 64, `${syntax.configuration} has more than 64 brackets`)
    for (const pair of config.brackets) {
      assert.equal(pair.length, 2)
      for (const side of pair) assert.ok(side.length >= 1 && side.length <= 128 && printable.test(side))
    }
    for (const key of ['autoClosingPairs', 'surroundingPairs']) {
      for (const pair of config[key] ?? []) {
        assert.deepEqual(Object.keys(pair), ['open', 'close'])
        for (const side of [pair.open, pair.close]) {
          assert.ok(side.length >= 1 && side.length <= 8 && printable.test(side), `${key} ${JSON.stringify(pair)}`)
        }
      }
    }
  }
})

import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import { ActiveDocument } from '../worker/extras/active-document.mjs'
import { findTool } from '../worker/extras/find-tool.mjs'
import { countTarget, countWords, describeCount, parseTexcount, texcountArgs, WordCounter } from '../worker/extras/wordcount.mjs'

const fakeSession = (workspacePath, root = 'main.tex', extra = {}) => ({
  workspace: { path: workspacePath }, root, buildNumber: 0, signal: { aborted: false }, ...extra
})

async function tempProject(t, files) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-extras-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true })
    await writeFile(path.join(directory, name), text)
  }
  return directory
}

test('texcount output parses into totals and input errors', () => {
  assert.deepEqual(texcountArgs('./main.tex', 'project'),
    ['-utf8', '-q', '-total', '-merge', '-template={SUM} {1} {2} {3} {4} {5} {6} {7}', './main.tex'])
  assert.ok(!texcountArgs('./a.tex', 'file').includes('-merge'))
  const count = parseTexcount('ERROR: File nothere not found in path [./].\n\n118 112 5 1 2 1 0 1')
  assert.deepEqual(count, {
    total: 118, text: 112, headers: 5, captions: 1, headerCount: 2, floats: 1, inlineMath: 0, displayMath: 1,
    errors: ['File nothere not found in path [./].']
  })
  assert.equal(parseTexcount('ERROR: File not found or not readable: x.tex\n\n'), null)
  const text = describeCount({ ...count, total: 1234 }, 'main.tex and its inputs')
  assert.match(text, /^main\.tex and its inputs: 1,234 words$/m)
  assert.match(text, /2 headers, 1 float, 0 inline formulas, 1 displayed formula/)
  assert.match(text, /texcount: File nothere not found/)
})

test('word count targets stay inside the worktree and fall back to the project', async (t) => {
  const directory = await tempProject(t, { 'paper/main.tex': 'x', 'paper/ch1.tex': 'y', 'notes.txt': 'z' })
  const session = fakeSession(directory, path.join('paper', 'main.tex'))
  assert.deepEqual(await countTarget({ session, sourceFile: path.join('paper', 'ch1.tex') }, 'project'), {
    scope: 'project', relative: path.join('paper', 'main.tex'), cwd: path.join(directory, 'paper'), file: '.' + path.sep + 'main.tex'
  })
  assert.equal((await countTarget({ session, sourceFile: path.join('paper', 'ch1.tex') }, 'file')).relative, path.join('paper', 'ch1.tex'))
  for (const sourceFile of ['../outside.tex', path.join(directory, 'paper', 'ch1.tex'), 'notes.txt', null]) {
    assert.equal((await countTarget({ session, sourceFile }, 'file')).scope, 'project', String(sourceFile))
  }
  assert.equal(await countTarget({ session: fakeSession(directory, 'gone.tex'), sourceFile: null }, 'project'), null)
})

test('the active document follows the focused editor, then the visible one, and forgets closed ones', () => {
  let now = 1000
  const active = new ActiveDocument({ now: () => now })
  const a = fakeSession('/a')
  const b = fakeSession('/b')
  assert.equal(active.current(), null)
  active.note('a', a, 'a.tex', { visible: true })
  now += 1
  active.note('b', b, 'b.tex')
  assert.equal(active.current().key, 'a', 'a visible editor beats one that only polls')
  now += 1
  active.note('b', b, 'b.tex', { focused: true })
  now += 1
  active.note('a', a, 'a.tex', { visible: true })
  assert.equal(active.current().key, 'b', 'focus wins over visibility')
  b.signal.aborted = true
  assert.equal(active.current().key, 'a')
  now += 20_000
  assert.equal(active.current(), null, 'an editor that stopped polling is forgotten')
})

test('the word counter counts once per build, respects the interval and hides when off', async () => {
  let now = 100_000
  const calls = []
  const updates = []
  const settings = { wordCountEnabled: true, wordCountInterval: 5 }
  const session = fakeSession('/w')
  const active = { current: () => (settings.closed ? null : { key: 'k', session, sourceFile: 'main.tex' }) }
  const result = { count: { total: 1500, text: 1400, headers: 60, captions: 40, headerCount: 3, floats: 1, inlineMath: 2, displayMath: 0, errors: [] }, target: { scope: 'project', relative: 'main.tex' } }
  const counter = new WordCounter({
    host: { call: async (method, params) => { updates.push([method, params]); return { ok: true } } },
    active, getSettings: () => settings, now: () => now,
    count: async (document, options) => { calls.push(options); return result }
  })
  await counter.tick()
  assert.equal(calls.length, 1)
  assert.deepEqual(updates.at(-1), ['statusBar.update', {
    id: 'word-count', visible: true, text: '1,500 words', icon: 'file-text', tone: 'neutral',
    tooltip: 'main.tex and its inputs: 1,400 words of text, 60 in headers, 40 in captions. Click to recount.'
  }])
  session.buildNumber = 1
  now += 1000
  await counter.tick()
  assert.equal(calls.length, 1, 'a new build waits for the interval')
  now += 4000
  await counter.tick()
  assert.equal(calls.length, 2)
  now += 10_000
  await counter.tick()
  assert.equal(calls.length, 2, 'nothing changed, automatic builds on: no recount')
  assert.equal(updates.length, 1, 'an unchanged item is not sent again')
  settings.autoCompile = false
  now += 5000
  await counter.tick()
  assert.equal(calls.length, 3, 'with automatic builds off, the interval alone triggers a count')
  settings.wordCountEnabled = false
  await counter.tick()
  assert.deepEqual(updates.at(-1), ['statusBar.update', { id: 'word-count', visible: false }])
  assert.match(await counter.command(), /^main\.tex and its inputs: 1,500 words/)
  settings.closed = true
  assert.match(await counter.command(), /Open a \.tex file/)
})

test('the word counter says when texcount is missing or fails', async () => {
  const updates = []
  const settings = { wordCountEnabled: true }
  const active = { current: () => ({ key: 'k', session: fakeSession('/w'), sourceFile: null }) }
  let answer = { missing: true }
  const counter = new WordCounter({
    host: { call: async (method, params) => { updates.push(params); return { ok: true } } },
    active, getSettings: () => settings, count: async () => answer
  })
  await counter.tick()
  assert.equal(updates.at(-1).text, 'No texcount')
  assert.equal(updates.at(-1).tone, 'warning')
  assert.match(await counter.command(), /tlmgr install texcount/)
  answer = { error: 'texcount timed out.' }
  assert.equal(await counter.command(), 'texcount timed out.')
  assert.equal(updates.at(-1).text, 'Words: error')
})

test('texcount counts the example document with its inputs', async (t) => {
  if (!(await findTool('texcount')).path) return t.skip('texcount is not installed')
  const directory = await tempProject(t, {
    'main.tex': '\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nOne two three.\n\\input{chapters/more}\n\\end{document}\n',
    'chapters/more.tex': 'Four five, six seven.\n% not counted\n'
  })
  const document = { session: fakeSession(directory), sourceFile: path.join('chapters', 'more.tex') }
  const project = await countWords(document, { scope: 'project' })
  assert.equal(project.count.text, 7)
  assert.equal(project.count.headers, 1)
  const file = await countWords(document, { scope: 'file' })
  assert.equal(file.target.relative, path.join('chapters', 'more.tex'))
  assert.equal(file.count.text, 4)
})
