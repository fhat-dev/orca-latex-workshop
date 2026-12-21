import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { chktexArgs, CHKTEX_FORMAT, parseChktex, runChktex } from '../worker/lint/chktex.mjs'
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
  const lint = startLint({ settings: {}, workspace: { path: '/nowhere' }, root: 'main.tex' })
  assert.equal(await lint.finish(null), null)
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
  const lint = await startLint(session).finish(null)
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
  const state = session.buildState()
  assert.equal(state.status, 'ready')
  assert.ok(state.lint.issues.some((issue) => issue.source === 'chktex' && issue.file === 'main.tex' && issue.line === 3))

  session.updateSettings({ useLatexmk: false })
  session.pending = { automatic: false, due: 0 }
  await session.build()
  assert.equal(session.buildState().lint, null)
})
