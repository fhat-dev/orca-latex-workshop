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

import { existsSync } from 'node:fs'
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
  assert.deepEqual(texcountArgs(['./main.tex', './ch.tex']),
    ['-utf8', '-q', '-sum', '-total', '-template={SUM} {1} {2} {3} {4} {5} {6} {7}', './main.tex', './ch.tex'])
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
  const directory = await tempProject(t, { 'paper/main.tex': '\\input{ch1}', 'paper/ch1.tex': 'y', 'notes.txt': 'z' })
  const session = fakeSession(directory, path.join('paper', 'main.tex'))
  const dot = (file) => '.' + path.sep + file
  assert.deepEqual(await countTarget({ session, sourceFile: path.join('paper', 'ch1.tex') }, 'project'), {
    scope: 'project', relative: path.join('paper', 'main.tex'), cwd: directory,
    files: [dot(path.join('paper', 'main.tex')), dot(path.join('paper', 'ch1.tex'))], skipped: 0
  })
  assert.deepEqual(await countTarget({ session, sourceFile: path.join('paper', 'ch1.tex') }, 'file'), {
    scope: 'file', relative: path.join('paper', 'ch1.tex'), cwd: directory, files: [dot(path.join('paper', 'ch1.tex'))]
  })
  for (const sourceFile of ['../outside.tex', path.join(directory, 'paper', 'ch1.tex'), 'notes.txt', null]) {
    assert.equal((await countTarget({ session, sourceFile }, 'file')).scope, 'project', String(sourceFile))
  }
  // Whatever an index returns, only .tex files inside the worktree reach texcount.
  const index = async () => ({ files: [
    { path: 'paper/ch1.tex', kind: 'tex' }, { path: '/usr/bin/touch x |', kind: 'tex' }, { path: '../up.tex', kind: 'tex' },
    { path: 'notes.txt', kind: 'other' }, { path: 'paper/main.tex', kind: 'tex' }
  ] })
  assert.deepEqual((await countTarget({ session, sourceFile: null }, 'project', { index })).files,
    [dot(path.join('paper', 'main.tex')), dot(path.join('paper', 'ch1.tex'))])
  assert.equal(await countTarget({ session: fakeSession(directory, 'gone.tex'), sourceFile: null }, 'project'), null)
})

test('word count accepts .ltx files and caps the texcount command line', async (t) => {
  const many = Object.fromEntries(Array.from({ length: 1200 }, (_, i) => [`chapters/part-${String(i).padStart(4, '0')}.tex`, 'x']))
  const directory = await tempProject(t, { 'book.ltx': 'x', 'extra.ltx': 'y', ...many })
  const session = fakeSession(directory, 'book.ltx')
  const dot = (file) => '.' + path.sep + file
  const ltx = await countTarget({ session, sourceFile: null }, 'project', { index: async () => ({ files: [{ path: 'extra.ltx', kind: 'tex' }] }) })
  assert.deepEqual(ltx.files, [dot('book.ltx'), dot('extra.ltx')])
  assert.equal(ltx.skipped, 0)
  const index = async () => ({ files: Object.keys(many).map((file) => ({ path: file, kind: 'tex' })) })
  const capped = await countTarget({ session, sourceFile: null }, 'project', { index })
  assert.ok(capped.skipped > 0 && capped.files.length + capped.skipped === 1201)
  assert.ok(capped.files.join(' ').length < 25_000)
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
  session.watching = true
  let key = 'k'
  const active = { current: () => (settings.closed ? null : { key, session, sourceFile: 'main.tex' }) }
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
  key = 'other'
  now += 100
  await counter.tick()
  assert.equal(calls.length, 3, 'another document is counted at once')
  settings.autoCompile = false
  now += 5000
  await counter.tick()
  assert.equal(calls.length, 4, 'with automatic builds off, the interval alone triggers a count')
  settings.autoCompile = true
  session.watching = false
  now += 5000
  await counter.tick()
  assert.equal(calls.length, 5, 'before the first build nothing watches saves, so the interval triggers a count')
  settings.wordCountEnabled = false
  await counter.tick()
  assert.deepEqual(updates.at(-1), ['statusBar.update', { id: 'word-count', visible: false }])
  await counter.refresh()
  await counter.tick()
  assert.equal(counter.last?.result, result, 'with the setting off, a tick keeps the count the panel asked for')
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
    'main.tex': '',
    'chapters/more.tex': 'Four five, six seven.\n% not counted\n'
  })
  const marker = path.join(directory, 'pwned')
  await writeFile(path.join(directory, 'main.tex'), '\\documentclass{article}\n\\begin{document}\n\\section{Intro}\nOne two three.\n' +
    `\\input{chapters/more}\n\\input{/usr/bin/touch ${marker} |}\n\\end{document}\n`)
  const document = { session: fakeSession(directory), sourceFile: path.join('chapters', 'more.tex') }
  const project = await countWords(document, { scope: 'project' })
  assert.equal(project.count.text, 7)
  assert.equal(project.count.headers, 1)
  const file = await countWords(document, { scope: 'file' })
  assert.equal(file.target.relative, path.join('chapters', 'more.tex'))
  assert.equal(file.count.text, 4)
  // An input ending in | is a command to Perl's two-argument open; texcount must never run it.
  assert.equal(existsSync(marker), false)
})

import { buildBadge, buildSummary, issueItem, issueTarget, wordCountView } from '../panels/latex-model.js'
import { panelState } from '../worker/extras/panel-state.mjs'
import { toolbarActions } from '../worker/extras/toolbar-actions.mjs'

test('the panel model labels builds, links diagnostics and formats word counts', () => {
  assert.deepEqual(buildBadge(null), { label: 'No build', tone: 'neutral' })
  assert.deepEqual(buildBadge({ status: 'building' }), { label: 'Compiling', tone: 'accent' })
  assert.deepEqual(buildBadge({ status: 'ready', errors: 0, warnings: 0 }), { label: 'Compiled', tone: 'success' })
  assert.deepEqual(buildBadge({ status: 'ready', errors: 0, warnings: 2 }), { label: 'Compiled with warnings', tone: 'warning' })
  assert.deepEqual(buildBadge({ status: 'failed' }), { label: 'Build failed', tone: 'danger' })
  assert.deepEqual(buildBadge({ status: 'failed', stopped: true }), { label: 'Build stopped', tone: 'neutral' })
  assert.equal(buildSummary({ buildNumber: 0 }), null)
  assert.equal(buildSummary({ buildNumber: 2, durationMs: 1500, errors: 1, warnings: 2, badboxes: 3 }), 'Build 2 · 1.50 s · 1 error, 2 warnings, 3 bad boxes')
  assert.deepEqual(issueTarget({ file: null, line: 4 }, 'main.tex'), { file: 'main.tex', line: 4 })
  for (const file of ['/abs.tex', '../up.tex', 'C:/x.tex', 'style.sty']) assert.equal(issueTarget({ file, line: 1 }, 'main.tex'), null, file)
  assert.deepEqual(issueTarget({ file: 'refs.bib', line: 2 }, 'main.tex'), { file: 'refs.bib', line: 2 })
  assert.equal(issueTarget({ file: 'a.tex', line: null }, 'main.tex'), null)
  const row = issueItem({ severity: 'badbox', file: 'a.tex', line: 3, message: 'Overfull \\hbox' }, 'main.tex', 0)
  assert.deepEqual(row, { key: '0', icon: 'info', title: 'Overfull \\hbox', description: 'bad box · a.tex:3', target: { file: 'a.tex', line: 3 } })
  assert.match(wordCountView(null).message, /Count words/)
  assert.equal(wordCountView({ missing: true }).tone, 'warning')
  const view = wordCountView({ total: 1234, text: 1200, headers: 20, captions: 14, headerCount: 2, floats: 1, inlineMath: 3, displayMath: 1, errors: [], scope: 'file', file: 'a.tex' })
  assert.equal(view.title, 'a.tex')
  assert.deepEqual(view.items[0], { label: 'Words', value: '1,234' })
})

test('the panel state follows the active document and its build', () => {
  assert.deepEqual(panelState(null, null), { document: null, build: null, issues: [], wordCount: null, actions: [] })
  const session = {
    root: 'main.tex', workspace: { name: 'paper', path: '/w' },
    buildState: () => ({
      status: 'building', completedStatus: 'failed', buildNumber: 2, durationMs: 900, error: 'TeX exited with an error.', logTail: 'x',
      issues: [{ severity: 'error', file: 'main.tex', line: 3, message: 'Oops' }, { severity: 'badbox', file: null, line: null, message: 'Overfull' }]
    })
  }
  const document = { key: 'k', session, sourceFile: 'main.tex' }
  const count = { key: 'k', result: { count: { total: 5, text: 5, headers: 0, captions: 0, headerCount: 0, floats: 0, inlineMath: 0, displayMath: 0, errors: [] }, target: { scope: 'project', relative: 'main.tex' } } }
  const state = panelState(document, count)
  assert.deepEqual(state.document, { key: 'k', root: 'main.tex', sourceFile: 'main.tex', workspace: 'paper' })
  assert.equal(state.build.errors, 1)
  assert.equal(state.build.badboxes, 1)
  assert.equal(state.build.stopped, false)
  assert.equal(panelState({ ...document, session: { ...session, buildState: () => ({ ...session.buildState(), stopped: true }) } }, null).build.stopped, true)
  assert.equal(state.issues.length, 2)
  assert.equal(state.wordCount.total, 5)
  assert.deepEqual(state.actions.map(({ id }) => id), ['stop', 'word-count'], 'Build is hidden while a build runs')
  assert.equal(panelState(document, { ...count, key: 'other' }).wordCount, null, 'a count of another document is not shown')
  assert.deepEqual(toolbarActions(document, false).map(({ id, input }) => [id, input]), [
    ['build', { compile: true, key: 'k', sourceFile: 'main.tex' }],
    ['word-count', { key: 'k', sourceFile: 'main.tex' }],
    ['clean', { key: 'k', sourceFile: 'main.tex' }]
  ])
  const extra = [{ id: 'stop', label: 'Stop', icon: 'stop', request: 'build.stop', when: 'building' }]
  assert.deepEqual(toolbarActions(document, true, extra).map(({ id }) => id), ['stop'])
  assert.deepEqual(toolbarActions(document, false, extra), [])
})

import { indexProject } from '../worker/project-index.mjs'
import { openDocumentation, parseTexdocList, validPackageName } from '../worker/extras/texdoc.mjs'

test('the minimal project index lists files and packages across inputs', async (t) => {
  const directory = await tempProject(t, {
    'paper/main.tex': [
      '\\documentclass{article}',
      '\\usepackage[utf8]{inputenc}',
      '\\usepackage{amsmath, amssymb}',
      '% \\usepackage{commented}',
      '\\input{chapters/one}',
      '\\include{chapters/two.tex}',
      '\\input{missing}',
      '\\input{../../outside}',
      '\\begin{document}\\end{document}'
    ].join('\n'),
    'paper/chapters/one.tex': '\\RequirePackage{tikz}\n\\input{chapters/one}\n',
    'paper/chapters/two.tex': 'text\n\n\\usepackage[final]{graphicx}\n'
  })
  const index = await indexProject({ root: directory, rootFile: path.join('paper', 'main.tex') })
  assert.deepEqual(index.files.map(({ path: file }) => file), ['paper/main.tex', 'paper/chapters/one.tex', 'paper/chapters/two.tex'])
  assert.deepEqual(index.packages, [
    { name: 'inputenc', options: 'utf8', file: 'paper/main.tex', line: 2 },
    { name: 'amsmath', options: '', file: 'paper/main.tex', line: 3 },
    { name: 'amssymb', options: '', file: 'paper/main.tex', line: 3 },
    { name: 'tikz', options: '', file: 'paper/chapters/one.tex', line: 1 },
    { name: 'graphicx', options: 'final', file: 'paper/chapters/two.tex', line: 3 }
  ])
})

test('texdoc names are checked, its list parsed, and the best match opened', async () => {
  for (const name of ['amsmath', 'pgf-pie', 'l3kernel', 'tex4ht.sty']) assert.ok(validPackageName(name), name)
  for (const name of ['-l', '', '../x', 'a b', 'x'.repeat(65), null]) assert.ok(!validPackageName(name), String(name))
  const list = 'amsmath\t11.5\t/tl/doc/amsldoc.pdf\ten\tUser guide (English)\namsmath\t5.5\t/tl/doc/amsmath.pdf\t\t\n'
  assert.deepEqual(parseTexdocList(list)[0], { name: 'amsmath', score: 11.5, path: '/tl/doc/amsldoc.pdf', language: 'en', description: 'User guide (English)' })
  const calls = []
  const find = async () => ({ path: '/bin/texdoc', dirs: ['/bin'] })
  const run = async (tool, args) => {
    calls.push(args)
    if (args[0] === '-l') return { stdout: list }
    return { stdout: '' }
  }
  assert.deepEqual(await openDocumentation(' amsmath ', { run, find }), { opened: true, message: 'Opened User guide (English) for amsmath.' })
  assert.deepEqual(calls, [['-l', '-M', 'amsmath'], ['--just-view', '/tl/doc/amsldoc.pdf']])
  const none = async () => { throw Object.assign(new Error('Command failed'), { code: 3 }) }
  assert.deepEqual(await openDocumentation('nothing', { run: none, find }), { opened: false, message: 'No local documentation found for nothing.' })
  assert.match((await openDocumentation('amsmath', { find: async () => ({ path: null, dirs: [] }) })).message, /texdoc was not found/)
  await assert.rejects(openDocumentation('--version', { run, find }), /Enter a package name/)
})

import { insertionFor, MATH_SYMBOLS } from '../editor/features/math-symbols.js'

test('math symbols are unique, labelled and insert at the right place', () => {
  const commands = MATH_SYMBOLS.flatMap(([, symbols]) => symbols.map(([, command]) => command))
  assert.equal(new Set(commands).size, commands.length, 'a command appears twice')
  for (const [category, symbols] of MATH_SYMBOLS) {
    assert.ok(category && symbols.length)
    for (const [glyph, command] of symbols) {
      assert.ok(glyph.trim(), command)
      assert.match(command, /^[\\^_]/, command)
      assert.ok(command.split('¦').length <= 2, command)
    }
  }
  assert.deepEqual(insertionFor('\\alpha'), { text: '\\alpha', cursor: 6 })
  assert.deepEqual(insertionFor('\\alpha', { next: 'x' }), { text: '\\alpha ', cursor: 7 })
  assert.deepEqual(insertionFor('\\alpha', { next: '_' }), { text: '\\alpha', cursor: 6 })
  assert.deepEqual(insertionFor('\\{', { next: 'x' }), { text: '\\{', cursor: 2 })
  assert.deepEqual(insertionFor('\\frac{¦}{}'), { text: '\\frac{}{}', cursor: 6 })
  assert.deepEqual(insertionFor('\\frac{¦}{}', { selected: 'a+b' }), { text: '\\frac{a+b}{}', cursor: 9 })
  assert.deepEqual(insertionFor('\\left( ¦ \\right)'), { text: '\\left(  \\right)', cursor: 7 })
})
