import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { chktexArgs, CHKTEX_FORMAT, parseChktex, runChktex, safeChktexrc } from '../worker/lint/chktex.mjs'
import { combineLint, startLint } from '../worker/lint/index.mjs'
import { charColumn, findTool, projectPath } from '../worker/lint/tools.mjs'

const isWindows = process.platform === 'win32'

async function tempDir(t, prefix = 'orca-latex-lint-') {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

/** A fake tool: a Node script that prints `output` and exits with `code`. */
async function fakeTool(directory, name, script) {
  const bin = path.join(directory, 'bin')
  await mkdir(bin, { recursive: true })
  const file = path.join(bin, name)
  await writeFile(file, `#!${process.execPath}\n${script}\n`)
  await chmod(file, 0o755)
  return bin
}

/** Runs lint once for a fake session and returns what it published. */
async function lintOnce(session, revision = null) {
  const target = { buildNumber: 1, ...session }
  await startLint(target).publish(revision)
  return target.lint
}

const record = (...fields) => fields.join('\x1f') + '\n'

test('chktex options keep only safe flags', () => {
  assert.deepEqual(chktexArgs('-n22 -n 30 -e16 -wall -I0 -x'), ['-n22', '-n', '30', '-e16', '-wall', '-I0', '-x'])
  assert.deepEqual(chktexArgs('-o out.txt -f "%m" --format=x -v2 -q other.tex'), [])
  assert.deepEqual(chktexArgs('-l "my rc" --nowarn=22 -S TabSize=4'), ['-l', 'my rc', '--nowarn=22', '-S', 'TabSize=4'])
  assert.deepEqual(chktexArgs(''), [])
  assert.ok(CHKTEX_FORMAT.endsWith('\n') && CHKTEX_FORMAT.includes('\x1f'))
})

test('byte columns become character columns', () => {
  assert.equal(charColumn('abc', 2), 2)
  // "é" is two bytes in UTF-8: byte column 4 is character column 3.
  assert.equal(charColumn('éa"', 4), 3)
  assert.equal(charColumn('€ "', 5), 3)
  assert.equal(charColumn(null, 7), 7)
})

test('chktex report becomes lint issues with project paths', () => {
  const workspace = path.resolve('/w')
  const cwd = path.join(workspace, 'doc')
  const lines = { [path.join(cwd, 'sub.tex')]: ['Sub  file é "q"'] }
  const stdout = record('main.tex', '3', '5', '1', 'Warning', '18', "Use either `` or '' as an alternative to `\"'.") +
    record('sub.tex', '1', '14', '1', 'Error', '18', 'A message: with colon') +
    record('../../outside.tex', '2', '1', '1', 'Message', '1', 'Outside') +
    'chktex: noise without separators\n'
  const issues = parseChktex(stdout, { workspace, cwd, lineOf: (file, line) => lines[file]?.[line - 1] ?? null })
  assert.equal(issues.length, 3)
  assert.deepEqual(issues[0], {
    source: 'chktex', severity: 'warning', file: 'doc/main.tex', line: 3, column: 5, length: 1, code: 18,
    message: "Use either `` or '' as an alternative to `\"'."
  })
  assert.equal(issues[1].severity, 'error')
  assert.equal(issues[1].column, 13)
  assert.equal(issues[1].message, 'A message: with colon')
  assert.equal(issues[2].severity, 'info')
  assert.equal(issues[2].file, path.resolve(cwd, '../../outside.tex'))
  assert.equal(projectPath(workspace, cwd, 'a/b.tex'), 'doc/a/b.tex')
})

test('lint results sort by severity and location and are capped', () => {
  const issue = (severity, file, line) => ({ severity, file, line, message: 'm' })
  const result = combineLint([
    { issues: [issue('warning', 'b.tex', 2), issue('error', 'z.tex', 1)], notes: ['n1'] },
    null,
    { issues: [issue('warning', 'a.tex', 9), issue('warning', 'b.tex', 1)], notes: [] }
  ])
  assert.deepEqual(result.issues.map(({ file, line }) => `${file}:${line}`), ['z.tex:1', 'a.tex:9', 'b.tex:1', 'b.tex:2'])
  assert.deepEqual(result.notes, ['n1'])
  const many = combineLint([{ issues: Array.from({ length: 600 }, (_, i) => issue('warning', 'a.tex', i)), notes: [] }])
  assert.equal(many.issues.length, 500)
  assert.match(many.notes[0], /first 500 of 600/)
})

test('lint is off by default and does not run any tool', async () => {
  assert.equal(await lintOnce({ settings: {}, workspace: { path: '/nowhere' }, root: 'main.tex', lint: 'old' }), null)
})

test('runChktex runs the tool found in the extra bin folder', { skip: isWindows }, async (t) => {
  const directory = await tempDir(t)
  await mkdir(path.join(directory, 'doc'))
  await writeFile(path.join(directory, 'doc', 'main.tex'), 'é "x"\n')
  // Prints one record for the file it was given, with chktex's byte column, and exits 2.
  const bin = await fakeTool(directory, 'chktex', `
const args = process.argv.slice(2)
const file = args.at(-1)
if (!args.includes('-q') || !args.includes('-n22')) process.exit(9)
process.stdout.write([file, '1', '4', '1', 'Warning', '18', 'Quote'].join('\\x1f') + '\\n')
process.exit(2)`)
  const result = await runChktex({ workspace: directory, rootFile: 'doc/main.tex', extraDir: bin, args: '-n22 -o x' })
  assert.deepEqual(result.notes, [])
  assert.equal(result.issues.length, 1)
  assert.equal(result.issues[0].file, 'doc/main.tex')
  assert.equal(result.issues[0].column, 3)

  const session = {
    settings: { lintChktex: true, lintChktexArgs: '-n22', texBinDir: bin },
    workspace: { path: directory }, root: 'doc/main.tex'
  }
  const lint = await lintOnce(session)
  assert.equal(lint.issues.length, 1)
})

test('a missing chktex becomes a note, not an error', async (t) => {
  const directory = await tempDir(t)
  const tool = await findTool('chktex-definitely-missing', directory)
  assert.equal(tool.path, null)
  const original = process.env.PATH
  t.after(() => { process.env.PATH = original })
  process.env.PATH = directory
  const result = await runChktex({ workspace: directory, rootFile: 'main.tex', extraDir: path.join(directory, 'none') })
  // On machines with TeX installed in a standard location chktex is still found; then it runs.
  if (result.notes.length) assert.match(result.notes[0], /ChkTeX is not installed|ChkTeX failed/)
})

test('a failing chktex reports its error', { skip: isWindows }, async (t) => {
  const directory = await tempDir(t)
  await writeFile(path.join(directory, 'main.tex'), 'x\n')
  const bin = await fakeTool(directory, 'chktex', `process.stderr.write('boom\\n'); process.exit(1)`)
  const result = await runChktex({ workspace: directory, rootFile: 'main.tex', extraDir: bin })
  assert.deepEqual(result.issues, [])
  assert.match(result.notes[0], /ChkTeX failed: boom/)
})

test('real chktex lints the root and its inputs', async (t) => {
  const tool = await findTool('chktex', '')
  if (!tool.path) return t.skip('chktex is not installed')
  const directory = await tempDir(t)
  await writeFile(path.join(directory, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nSee "this".\n\\input{sub}\n\\end{document}\n')
  await writeFile(path.join(directory, 'sub.tex'), 'é "q"\n')
  const { issues, notes } = await runChktex({ workspace: directory, rootFile: 'main.tex', extraDir: '' })
  assert.deepEqual(notes, [])
  assert.ok(issues.some((issue) => issue.file === 'main.tex' && issue.line === 3 && issue.code === 18))
  const sub = issues.find((issue) => issue.file === 'sub.tex')
  assert.equal(sub.column, 3)
})

test('a file name that starts with a dash is not an option to the linters', { skip: isWindows }, async (t) => {
  const { runLacheck } = await import('../worker/lint/lacheck.mjs')
  const directory = await tempDir(t)
  await writeFile(path.join(directory, '-omain.tex'), 'x\n')
  const report = `process.stderr.write(JSON.stringify(process.argv.slice(2))); process.exit(1)`
  await fakeTool(directory, 'lacheck', report)
  const extraDir = await fakeTool(directory, 'chktex', report)
  for (const run of [runChktex, runLacheck]) {
    const { notes } = await run({ workspace: directory, rootFile: '-omain.tex', extraDir })
    assert.match(notes[0], /"\.\/-omain\.tex"\]$/)
  }
})

test('chktex does not run with a project rc file that could write files', async (t) => {
  assert.equal(safeChktexrc('# CmdLine { -oout }\nCmdLine\n{\n  -n22 -v1 -e16\n}\nQuoteStyle = Logical\n'), true)
  for (const text of ['CmdLine { -oout }', 'cmdline={ -n -oout }', 'CmdLine { -n1 # }\n -oout }', 'CmdLine { other.tex }', 'CmdLine { -lrc }']) {
    assert.equal(safeChktexrc(text), false, text)
  }
  if (!(await findTool('chktex', '')).path) return
  const directory = await tempDir(t)
  await writeFile(path.join(directory, 'main.tex'), 'a "x"\n')
  await writeFile(path.join(directory, 'notes.txt'), 'keep')
  await writeFile(path.join(directory, '.chktexrc'), 'CmdLine { -onotes.txt }\n')
  const { notes } = await runChktex({ workspace: directory, rootFile: 'main.tex', extraDir: '' })
  assert.match(notes[0], /CmdLine/)
  assert.equal(await readFile(path.join(directory, 'notes.txt'), 'utf8'), 'keep')
})

test('real chktex columns are right after tabs', async (t) => {
  if (!(await findTool('chktex', '')).path) return t.skip('chktex is not installed')
  const directory = await tempDir(t)
  await writeFile(path.join(directory, 'main.tex'), '\tab "x" y\n')
  const { issues } = await runChktex({ workspace: directory, rootFile: 'main.tex', extraDir: '', args: '-STabSize=4' })
  assert.deepEqual(issues.filter(({ code }) => code === 18).map(({ column, length }) => [column, length]), [[5, 1], [7, 1]])
})

test('a preview build carries lint results in its build state', { timeout: 60_000 }, async (t) => {
  const { detectTools } = await import('../worker/tools.mjs')
  const { Session } = await import('../worker/session.mjs')
  const { tools } = await detectTools()
  if (!tools.pdflatex || !(await findTool('chktex', '')).path) return t.skip('pdfLaTeX and chktex are required')
  const directory = await tempDir(t)
  const worktree = path.join(directory, 'worktree')
  await mkdir(worktree)
  await writeFile(path.join(worktree, 'main.tex'), '\\documentclass{article}\n\\begin{document}\nSee "this".\n\\end{document}\n')
  const session = new Session({
    workspace: { id: 'w', path: worktree }, root: 'main.tex', directory: path.join(directory, 'review'),
    settings: { useLatexmk: false, lintChktex: true }
  })
  t.after(() => session.close())
  await session.open({ build: false })
  session.pending = { automatic: false, due: 0 }
  await session.build()
  // The build is finished and reported before lint is.
  assert.equal(session.building, false)
  assert.equal(session.buildState().status, 'ready')
  assert.equal(session.buildState().buildNumber, 1)
  assert.equal(session.buildState().lint?.buildNumber, 1)
  await session.lintDone
  const state = session.buildState()
  assert.equal(state.lint.running, false)
  assert.ok(state.lint.issues.some((issue) => issue.source === 'chktex' && issue.file === 'main.tex' && issue.line === 3))

  session.updateSettings({ useLatexmk: false })
  session.pending = { automatic: false, due: 0 }
  await session.build()
  await session.lintDone
  assert.equal(session.buildState().lint, null)
})

test('project index stub follows inputs, strips comments and verbatim, reads bib files', async (t) => {
  const { indexProject } = await import('../worker/project-index.mjs')
  const { stripTex } = await import('../worker/lint/source-text.mjs')
  const { duplicateLabels } = await import('../worker/lint/labels.mjs')
  const directory = await tempDir(t)
  await mkdir(path.join(directory, 'paper', 'chapters'), { recursive: true })
  await writeFile(path.join(directory, 'paper', 'main.tex'), [
    '\\documentclass{article}',
    '\\begin{document}',
    '\\section{A}\\label{sec:a} % \\label{commented}',
    '\\input{chapters/one}{\\large Title}',
    '\\include{chapters/two.tex}',
    '\\input{main} % a cycle',
    '\\begin{verbatim}',
    '\\label{verbatim}',
    '\\end{verbatim}',
    '50\\% \\label{after-percent}',
    '\\bibliography{refs,missing}',
    '\\end{document}'
  ].join('\n'))
  await writeFile(path.join(directory, 'paper', 'chapters', 'one.tex'), 'One\n\\label{sec:a}\n')
  await writeFile(path.join(directory, 'paper', 'chapters', 'two.tex'), '\\label{two}\n\\newcommand{\\mylabel}[1]{\\label{#1}}\n')
  await writeFile(path.join(directory, 'paper', 'refs.bib'), '@comment{x}\n@article{knuth,\n title={T}}\n\n@book(other, title={U})\n')
  const index = await indexProject({ root: directory, rootFile: 'paper/main.tex' })
  assert.deepEqual(index.files, [
    { path: 'paper/main.tex', kind: 'tex' },
    { path: 'paper/chapters/one.tex', kind: 'tex' },
    { path: 'paper/chapters/two.tex', kind: 'tex' },
    { path: 'paper/refs.bib', kind: 'bib' }
  ])
  // Order is up to the index (Section 5's lists labels in document order).
  assert.deepEqual(index.labels.map(({ name, file, line }) => `${name}@${file}:${line}`).sort(),
    ['after-percent@paper/main.tex:10', 'sec:a@paper/chapters/one.tex:2', 'sec:a@paper/main.tex:3', 'two@paper/chapters/two.tex:1'])
  assert.deepEqual(index.bib.map(({ key, line }) => `${key}:${line}`), ['knuth:2', 'other:5'])
  assert.equal(stripTex('a \\\\% c\nb'), 'a \\\\\nb')

  const { issues } = duplicateLabels(index)
  assert.equal(issues.length, 2)
  assert.deepEqual(issues.map(({ file, line }) => `${file}:${line}`), ['paper/main.tex:3', 'paper/chapters/one.tex:2'])
  assert.match(issues[0].message, /Label "sec:a" is defined 2 times; also at paper\/chapters\/one\.tex:2\./)

  const lint = await lintOnce({ settings: { lintDuplicateLabels: true }, workspace: { path: directory }, root: 'paper/main.tex' })
  assert.equal(lint.issues.length, 2)
})

test('checkcites report and citation places', async (t) => {
  const { parseCheckcites, findCitations } = await import('../worker/lint/checkcites.mjs')
  const report = [
    'Report of unused references in your TeX document (that is, references',
    'Unused references in your TeX document: 2',
    '=> knuth, title={T}',
    '=> unused',
    'Report of undefined references in your TeX document (that is, references',
    '=> missing',
    '=> missing'
  ].join('\n')
  assert.deepEqual(parseCheckcites(report), { unused: ['knuth', 'unused'], undefined: ['missing'] })
  // checkcites takes the whole line of a one-line entry as its key.
  assert.deepEqual(parseCheckcites([
    'Report of unused references', '=> good, title={T}, year=2000}', '=> spare, title={U}}',
    'Report of undefined references', '=> good', '=> missing'
  ].join('\n')), { unused: ['spare'], undefined: ['missing'] })
  const directory = await tempDir(t)
  await writeFile(path.join(directory, 'a.tex'), '% \\cite{gone}\nText \\citep[p.~3][]{x, gone}\n\\textcite{y}\n')
  const found = await findCitations(directory, { files: [{ path: 'a.tex', kind: 'tex' }] }, ['gone', 'y', 'nowhere'])
  assert.deepEqual(Object.fromEntries(found), { gone: { file: 'a.tex', line: 2 }, y: { file: 'a.tex', line: 3 } })
})

test('checkcites runs after a successful build and finds unused and undefined keys', { timeout: 60_000 }, async (t) => {
  const { detectTools } = await import('../worker/tools.mjs')
  const { Session } = await import('../worker/session.mjs')
  const { tools } = await detectTools()
  if (!tools.pdflatex || !tools.bibtex || !(await findTool('checkcites', '')).path) return t.skip('pdfLaTeX, BibTeX and checkcites are required')
  const directory = await tempDir(t)
  const worktree = path.join(directory, 'worktree')
  await mkdir(worktree)
  await writeFile(path.join(worktree, 'main.tex'), [
    '\\documentclass{article}', '\\begin{document}', 'See \\cite{knuth}.', 'And \\cite{missing}.',
    '\\bibliographystyle{plain}', '\\bibliography{refs}', '\\end{document}', ''
  ].join('\n'))
  await writeFile(path.join(worktree, 'refs.bib'), '@book{knuth,\n  title = {T},\n  author = {K},\n  year = 1984\n}\n\n@book{unused,\n  title = {U},\n  author = {X},\n  year = 2000\n}\n')
  const session = new Session({
    workspace: { id: 'w', path: worktree }, root: 'main.tex', directory: path.join(directory, 'review'),
    settings: { useLatexmk: false, lintCheckcites: true }
  })
  t.after(() => session.close())
  await session.open({ build: false })
  session.pending = { automatic: false, due: 0 }
  await session.build()
  await session.lintDone
  const { lint } = session.buildState()
  assert.deepEqual(lint.notes, [])
  assert.deepEqual(lint.issues.map(({ file, line, message }) => `${file}:${line} ${message}`), [
    'main.tex:4 Citation "missing" is not in the bibliography.',
    'refs.bib:7 Reference "unused" is in the bibliography but never cited.'
  ])
})

test('checkcites follows the output name and the search folders', { timeout: 60_000 }, async (t) => {
  const { runCheckcites } = await import('../worker/lint/checkcites.mjs')
  if (!(await findTool('checkcites', '')).path) return t.skip('checkcites is not installed')
  const snapshot = await tempDir(t)
  await mkdir(path.join(snapshot, 'bibs'))
  await mkdir(path.join(snapshot, 'out'))
  await writeFile(path.join(snapshot, 'main.tex'), 'See \\cite{good}.\nAnd \\cite{missing}.\n')
  await writeFile(path.join(snapshot, 'bibs', 'refs.bib'), '@book{good, title={T}, year=2000}\n@book{unused, title={U}, year=2001}\n')
  // -jobname=thesis named the output.
  await writeFile(path.join(snapshot, 'out', 'thesis.aux'), '\\relax\n\\citation{good}\n\\citation{missing}\n\\bibstyle{plain}\n\\bibdata{refs}\n')
  const index = { files: [{ path: 'main.tex', kind: 'tex' }], bib: [{ key: 'unused', file: 'bibs/refs.bib', line: 2 }] }
  const revision = { snapshot, root: path.join(snapshot, 'main.tex'), pdf: path.join(snapshot, 'out', 'thesis.pdf') }
  const { issues, notes } = await runCheckcites({ workspace: snapshot, revision, index, extraDir: '', searchPaths: 'bibs' })
  assert.deepEqual(notes, [])
  assert.deepEqual(issues.map(({ file, line, message }) => `${file}:${line} ${message}`), [
    'main.tex:2 Citation "missing" is not in the bibliography.',
    'bibs/refs.bib:2 Reference "unused" is in the bibliography but never cited.'
  ])
})

test('lint fixes go to the diagnosis tab with the warnings and ask for edits', async (t) => {
  const { Session } = await import('../worker/session.mjs')
  const { fixLint, registerLintRequests } = await import('../worker/lint/fix.mjs')
  const { diagnoseBuild } = await import('../worker/diagnose.mjs')
  const { readdir } = await import('node:fs/promises')
  const directory = await tempDir(t)
  const writer = path.join(directory, 'writer')
  const cache = path.join(directory, 'review')
  await mkdir(writer)
  const session = new Session({ workspace: { id: 'writer', path: writer }, root: 'main.tex', directory: cache })
  Object.assign(session, { status: 'ready', completedStatus: 'ready', buildNumber: 1, logTail: '' })
  const starts = []
  const sends = []
  let status = null
  const tab = { kind: 'chat', id: 'chat', named: true }
  const agents = {
    async list() { return [{ id: 'claude', name: 'Claude' }] },
    async find() { return status },
    async open() { return { focused: true } },
    async start(workspace, agent, title, prompt) { starts.push({ title, prompt }); return tab },
    async send(workspace, previous, prompt) { sends.push(prompt) }
  }
  await assert.rejects(fixLint(session, { buildNumber: 1, agent: 'claude' }, agents), /no lint warnings/)
  const warning = { source: 'chktex', severity: 'warning', file: 'main.tex', line: 3, column: 5, code: 18, message: 'Quote' }
  session.lint = { buildNumber: 1, running: true, issues: [], notes: [] }
  await assert.rejects(fixLint(session, { buildNumber: 1, agent: 'claude' }, agents), /Wait for lint/)
  session.lint = { buildNumber: 1, running: false, issues: [warning], notes: ['n'] }
  // Build diagnosis still needs build issues; lint alone does not enable it.
  await assert.rejects(diagnoseBuild(session, { buildNumber: 1, agent: 'claude' }, agents), /no build errors/)
  assert.equal((await fixLint(session, { buildNumber: 1 }, agents)).outcome, 'pick')
  assert.equal((await fixLint(session, { buildNumber: 1, agent: 'claude' }, agents)).outcome, 'started')
  assert.equal(starts[0].title, 'LaTeX diagnosis · main.tex')
  assert.match(starts[0].prompt, /^Fix the lint warnings for the LaTeX document "main\.tex"/)
  assert.match(starts[0].prompt, /Edit the saved source files/)
  const [input] = await readdir(path.join(cache, 'diagnoses'))
  assert.ok(starts[0].prompt.includes(input))
  assert.deepEqual(JSON.parse(await readFile(path.join(cache, 'diagnoses', input), 'utf8')), { root: 'main.tex', lint: [warning], notes: ['n'] })
  status = { state: 'done' }
  assert.equal((await fixLint(session, { buildNumber: 1 }, agents)).outcome, 'opened')

  // A build diagnosis of the same build is a different request, sent to the same tab, with lint attached.
  session.issues = [{ severity: 'warning', file: 'main.tex', line: 1, message: 'Undefined reference' }]
  assert.equal((await diagnoseBuild(session, { buildNumber: 1 }, agents)).outcome, 'sent')
  assert.match(sends[0], /Continue diagnosing/)
  const files = await readdir(path.join(cache, 'diagnoses'))
  const evidence = await Promise.all(files.map(async (file) => JSON.parse(await readFile(path.join(cache, 'diagnoses', file), 'utf8'))))
  assert.deepEqual(evidence.find((item) => item.diagnostics)?.lint, [warning])

  session.buildNumber = 2
  // Lint of an earlier build is not offered for a newer one.
  await assert.rejects(fixLint(session, { buildNumber: 2 }, agents), /no lint warnings/)
  session.lint = { ...session.lint, buildNumber: 2 }
  assert.equal((await fixLint(session, { buildNumber: 2 }, agents)).outcome, 'sent')
  assert.match(sends[1], /^Next, fix the lint warnings/)

  let handler
  const sessions = new Map([['k', Promise.resolve({ session })]])
  registerLintRequests({ panels: { handle: (name, fn) => { assert.equal(name, 'lint.fix'); handler = fn } } }, sessions)
  await assert.rejects(handler({ key: 'missing', buildNumber: 2 }), /session expired/)
})

test('lacheck report becomes lint issues', async (t) => {
  const { parseLacheck } = await import('../worker/lint/lacheck.mjs')
  const workspace = path.resolve('/w')
  const cwd = path.join(workspace, 'doc')
  const stdout = '** ch/c:\n"ch/c.tex", line 1: Whitespace before punctation mark in "  ."\n"m2.tex", line 5: -> unmatched "\\begin{itemize}"\nnoise\n'
  assert.deepEqual(parseLacheck(stdout, { workspace, cwd }).map(({ file, line, message }) => `${file}:${line} ${message}`), [
    'doc/ch/c.tex:1 Whitespace before punctation mark in "  ."',
    'doc/m2.tex:5 -> unmatched "\\begin{itemize}"'
  ])
  const tool = await findTool('lacheck', '')
  if (!tool.path) return t.skip('lacheck is not installed')
  const directory = await tempDir(t)
  await writeFile(path.join(directory, 'main.tex'), '\\documentclass{article}\n\\begin{document}\n\\begin{itemize}\n\\end{document}\n')
  const lint = await lintOnce({ settings: { lintLacheck: true }, workspace: { path: directory }, root: 'main.tex' })
  assert.ok(lint.issues.some((issue) => issue.source === 'lacheck' && issue.file === 'main.tex' && issue.line === 3), JSON.stringify(lint))
})

test('a tool installed after a failed search is found without a reload', { skip: isWindows }, async (t) => {
  const directory = await tempDir(t)
  const bin = path.join(directory, 'bin')
  assert.equal((await findTool('orca-lint-late-tool', bin)).path, null)
  await fakeTool(directory, 'orca-lint-late-tool', 'process.exit(0)')
  assert.equal((await findTool('orca-lint-late-tool', bin)).path, path.join(bin, 'orca-lint-late-tool'))
})

test('a slow linter does not hold the build, and a newer build drops its result', { skip: isWindows }, async (t) => {
  const directory = await tempDir(t)
  await writeFile(path.join(directory, 'main.tex'), 'x\n')
  const bin = await fakeTool(directory, 'chktex', `
setTimeout(() => {
  process.stdout.write(['main.tex', '1', '1', '1', 'Warning', '1', 'Slow'].join('\\x1f') + '\\n')
  process.exit(2)
}, 400)`)
  const controller = new AbortController()
  const session = {
    settings: { lintChktex: true, texBinDir: bin }, workspace: { path: directory }, root: 'main.tex',
    signal: controller.signal, buildNumber: 0
  }
  const first = startLint(session)
  session.buildNumber = 1
  const firstDone = first.publish(null)
  assert.deepEqual(session.lint, { buildNumber: 1, running: true, issues: [], notes: [] })
  // The next build starts: the first run stops and its result is dropped.
  const second = startLint(session)
  await firstDone
  assert.equal(session.lint.buildNumber, 1)
  assert.equal(session.lint.running, true)
  session.buildNumber = 2
  await second.publish(null)
  assert.equal(session.lint.buildNumber, 2)
  assert.equal(session.lint.running, false)
  assert.equal(session.lint.issues[0].message, 'Slow')
})

test('a killed tool settles even when a grandchild keeps its pipes open', { skip: isWindows, timeout: 10_000 }, async () => {
  const { runTool } = await import('../worker/lint/tools.mjs')
  const started = Date.now()
  const result = await runTool('/bin/sh', ['-c', 'sleep 20; echo late'], { timeoutMs: 300 })
  assert.equal(result.timedOut, true)
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`)
})
