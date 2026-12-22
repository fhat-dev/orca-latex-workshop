// Section 1 (build) tests.
import assert from 'node:assert/strict'
import { chmod, mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'node:test'
import { Session } from '../worker/session.mjs'

async function tempDir(t, prefix) {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), prefix)))
  t.after(() => rm(directory, { recursive: true, force: true }))
  return directory
}

/** A fake TeX bin folder whose programs run `body` (POSIX shell). */
async function fakeBin(directory, programs) {
  const bin = path.join(directory, 'bin')
  await mkdir(bin, { recursive: true })
  for (const [name, body] of Object.entries(programs)) {
    const file = path.join(bin, name)
    await writeFile(file, `#!/bin/sh\n${body}\n`)
    await chmod(file, 0o755)
  }
  return bin
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitFor(check, ms = 10_000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    const value = await check()
    if (value) return value
    await delay(50)
  }
  throw new Error('Timed out waiting.')
}

async function session(t, directory, settings) {
  const worktree = path.join(directory, 'worktree')
  await mkdir(worktree, { recursive: true })
  await writeFile(path.join(worktree, 'main.tex'), '\\documentclass{article}\\begin{document}x\\end{document}\n')
  const result = new Session({
    workspace: { id: 'w', path: worktree, name: 'w' }, root: 'main.tex',
    directory: path.join(directory, 'store'), settings
  })
  t.after(() => result.close())
  await result.open({ build: false })
  return result
}

for (const useLatexmk of [false, true]) {
  test(`stop build ends the step and the processes it started (${useLatexmk ? 'latexmk' : 'direct'})`, { skip: process.platform === 'win32' }, async (t) => {
    const directory = await tempDir(t, 'orca-build-stop-')
    const pidFile = path.join(directory, 'grandchild.pid')
    // The step starts a grandchild, as latexmk starts the engine, then waits for it.
    const slow = `sleep 30 &\necho $! > '${pidFile}'\nwait`
    const bin = await fakeBin(directory, { pdflatex: slow, latexmk: slow })
    const build = await session(t, directory, { engine: 'pdflatex', useLatexmk, texBinDir: bin, autoCompile: false })

    assert.deepEqual(build.stopBuild(), { stopped: false, cancelled: false })
    build.schedule(0)
    const pid = Number(await waitFor(() => readFile(pidFile, 'utf8').catch(() => '')))
    assert.ok(alive(pid))
    const started = Date.now()
    assert.deepEqual(build.stopBuild(), { stopped: true, cancelled: false })
    // A second stop while the first takes effect stops nothing new.
    assert.deepEqual(build.stopBuild(), { stopped: false, cancelled: false })
    await waitFor(() => !build.building)
    assert.ok(Date.now() - started < 5000)
    const state = build.buildState()
    assert.equal(state.status, 'failed')
    assert.equal(state.stopped, true)
    assert.equal(state.error, 'Build stopped.')
    assert.deepEqual(state.issues, [])
    await waitFor(() => !alive(pid))
  })
}

test('stop build drops a scheduled build', async (t) => {
  const directory = await tempDir(t, 'orca-build-stop-')
  const build = await session(t, directory, { autoCompile: false })
  build.schedule(60_000)
  assert.equal(build.status, 'building')
  assert.deepEqual(build.stopBuild(), { stopped: false, cancelled: true })
  assert.equal(build.pending, null)
  assert.equal(build.status, 'idle')
})

test('external build commands split like a shell without running one', async () => {
  const { splitCommand, expandPlaceholders, placeholders } = await import('../worker/external-build.mjs')
  assert.deepEqual(splitCommand(`make  -C "my dir" 'a b' c\\ d "q\\"x" $HOME;rm`), ['make', '-C', 'my dir', 'a b', 'c d', 'q"x', '$HOME;rm'])
  assert.deepEqual(splitCommand(`a "" ''`), ['a', '', ''])
  assert.throws(() => splitCommand('make "pdf'), /unclosed quote/)
  const values = placeholders({ root: '/s/src/thesis/main.tex', projectRoot: '/s/src', outDir: '/s/out', tmpDir: '/s/tmp' })
  assert.equal(expandPlaceholders('%DOC%|%DOC_EXT%|%DOCFILE%|%DOCFILE_EXT%|%DIR%|%OUTDIR%|%TMPDIR%', values),
    '/s/src/thesis/main|/s/src/thesis/main.tex|main|main.tex|/s/src/thesis|/s/out|/s/tmp')
  assert.equal(expandPlaceholders('%WORKSPACE_FOLDER% %RELATIVE_DIR% %RELATIVE_DOC% %UNKNOWN%', values),
    '/s/src thesis thesis/main %UNKNOWN%')
})

test('an external build command replaces the TeX run', { skip: process.platform === 'win32' }, async (t) => {
  const { buildSnapshot } = await import('../worker/build.mjs')
  const directory = await tempDir(t, 'orca-build-external-')
  const source = path.join(directory, 'source')
  await mkdir(path.join(source, 'paper'), { recursive: true })
  await writeFile(path.join(source, 'paper', 'main.tex'), '\\documentclass{article}\n')
  // A stale PDF in the worktree must not count as this build's output.
  await writeFile(path.join(source, 'paper', 'main.pdf'), '%PDF-stale')
  const script = `const fs = require('node:fs'); const [out, name, code] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
if (code !== 'nopdf') fs.writeFileSync(out + '/' + name + '.pdf', '%PDF-1.4 ' + process.cwd());
if (code === 'fail') fs.writeFileSync(out + '/' + name + '.log', './main.tex:3: Undefined control sequence.\\n');
process.exit(code === 'fail' ? 2 : 0)`
  await writeFile(path.join(source, 'make.cjs'), script)
  const build = (command, extra = {}) => buildSnapshot(path.join(directory, 'builds'), source, path.join('paper', 'main.tex'), undefined,
    { buildExternalCommand: command, ...extra })
  const node = JSON.stringify(process.execPath)

  const failed = await build(`${node} make.cjs %OUTDIR% %DOCFILE% fail`)
  assert.equal(failed.revision, undefined)
  assert.match(failed.issues[0].message, /exited with code 2/)
  assert.deepEqual(failed.issues.find((issue) => issue.file), { severity: 'error', file: path.join('paper', 'main.tex'), line: 3, message: failed.issues.find((issue) => issue.file).message })

  const nothing = await build(`${node} make.cjs %OUTDIR% %DOCFILE% nopdf`)
  assert.match(nothing.error, /without writing main\.pdf/)

  const missing = await build('no-such-build-tool-xyz %DOC%')
  assert.match(missing.error, /no-such-build-tool-xyz was not found/)

  // A custom output folder, relative to the document's folder, with a relative script.
  await writeFile(path.join(source, 'build.sh'), `#!/bin/sh\n${node} make.cjs "$1" main ok\n`)
  await chmod(path.join(source, 'build.sh'), 0o755)
  const custom = await build('./build.sh %OUTDIR%', { buildOutDir: 'out/%DOCFILE%' })
  assert.ok(custom.revision, custom.error)
  assert.equal(custom.revision.pdf, path.join(custom.revision.snapshot, '..', 'built', 'paper', 'out', 'main', 'main.pdf'))
  assert.equal(custom.revision.synctex, path.join(custom.revision.snapshot, '..', 'built', 'paper', 'out', 'main', 'main.synctex.gz'))
  // The command runs from the snapshot root.
  assert.equal(await readFile(custom.revision.pdf, 'utf8'), '%PDF-1.4 ' + custom.revision.snapshot)

  await assert.rejects(build('./build.sh', { buildOutDir: '../../../elsewhere' }), /must be inside the worktree/)
})

test('clean removes untracked auxiliary files beside the document and its chapters', async (t) => {
  const { cleanPatterns, cleanWorktree } = await import('../worker/clean.mjs')
  const { git } = await import('../worker/files.mjs')
  const { symlink } = await import('node:fs/promises')
  const names = (setting) => cleanPatterns(setting, 'paper/main.tex')
  assert.ok(names('').some((pattern) => pattern.test('main.aux')))
  assert.ok(!names('').some((pattern) => pattern.test('notes.log')))
  assert.ok(names('').some((pattern) => pattern.test('intro.aux')))
  assert.deepEqual(names('%DOCFILE%.x?z, ../*.aux, a/b.log').map(String), ['/^main\\.x.z$/'])

  const worktree = await tempDir(t, 'orca-build-clean-')
  await git(worktree, 'init', '-q')
  const outside = await tempDir(t, 'orca-build-clean-outside-')
  await writeFile(path.join(outside, 'main.aux'), 'keep')
  const files = {
    'paper/main.tex': '', 'paper/main.aux': '', 'paper/main.log': '', 'paper/main.synctex.gz': '',
    'paper/notes.log': '', 'paper/chapters/intro.tex': '', 'paper/chapters/intro.aux': '',
    'paper/data/run.aux': '', 'paper/tracked.aux': '', 'other/main.aux': ''
  }
  for (const [file, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(worktree, file)), { recursive: true })
    await writeFile(path.join(worktree, file), text)
  }
  await symlink(outside, path.join(worktree, 'paper', 'linked'), 'dir')
  await git(worktree, 'add', 'paper/tracked.aux', 'paper/main.tex')
  const result = await cleanWorktree(worktree, path.join('paper', 'main.tex'), '')
  assert.deepEqual(result.removed.map((file) => file.split(path.sep).join('/')),
    ['paper/chapters/intro.aux', 'paper/main.aux', 'paper/main.log', 'paper/main.synctex.gz'])
  assert.deepEqual(result.kept.map((file) => file.split(path.sep).join('/')), ['paper/tracked.aux'])
  for (const file of ['paper/notes.log', 'paper/data/run.aux', 'paper/tracked.aux', 'other/main.aux']) {
    assert.equal(await readFile(path.join(worktree, file), 'utf8'), '', file)
  }
  assert.equal(await readFile(path.join(outside, 'main.aux'), 'utf8'), 'keep')
})

test('clean and retry rebuilds without stale auxiliary files only when there were some', { skip: process.platform === 'win32' }, async (t) => {
  const { buildSnapshot } = await import('../worker/build.mjs')
  const directory = await tempDir(t, 'orca-build-retry-')
  // A fake engine that fails while a stale main.aux sits beside the document.
  const bin = await fakeBin(directory, {
    pdflatex: `for a in "$@"; do case $a in -output-directory=*) out="\${a#-output-directory=}";; esac; done
echo run >> '${path.join(directory, 'runs')}'
if [ -f main.aux ]; then exit 1; fi
printf '%%PDF-1.4' > "$out/main.pdf"`
  })
  const source = path.join(directory, 'source')
  await mkdir(source)
  await writeFile(path.join(source, 'main.tex'), '\\documentclass{article}\n')
  await writeFile(path.join(source, 'main.aux'), '\\stale')
  const runs = async () => (await readFile(path.join(directory, 'runs'), 'utf8').catch(() => '')).split('\n').filter(Boolean).length
  const build = (settings) => buildSnapshot(path.join(directory, 'builds'), source, 'main.tex', undefined,
    { engine: 'pdflatex', useLatexmk: false, texBinDir: bin, ...settings })

  assert.equal((await build({})).revision, undefined)
  assert.equal(await runs(), 1)
  const retried = await build({ buildCleanAndRetry: true })
  assert.ok(retried.revision, retried.error)
  assert.match(retried.issues[0].message, /without 1 auxiliary file/)
  assert.equal(await runs(), 3)
  // The worktree keeps its file; only the snapshot copy was removed.
  assert.equal(await readFile(path.join(source, 'main.aux'), 'utf8'), '\\stale')

  // Nothing stale: a failed build is not repeated.
  await rm(path.join(source, 'main.aux'))
  await writeFile(path.join(source, 'main.tex'), 'broken')
  await writeFile(path.join(bin, 'pdflatex'), `#!/bin/sh\necho run >> '${path.join(directory, 'runs')}'\nexit 1\n`)
  assert.equal((await build({ buildCleanAndRetry: true })).revision, undefined)
  assert.equal(await runs(), 4)
})

test('a subfile builds alone, through its main document, or asks', async (t) => {
  const { discoverReviewRoot } = await import('../worker/discover.mjs')
  const { subfileMain } = await import('../worker/subfiles.mjs')
  assert.equal(subfileMain('% x\n\\documentclass[ ../main ]{subfiles}\n'), '../main')
  assert.equal(subfileMain('% \\documentclass[../main]{subfiles}\n\\documentclass{article}'), null)
  const worktree = await tempDir(t, 'orca-build-subfiles-')
  await mkdir(path.join(worktree, 'chapters'))
  const main = '\\documentclass{book}\n\\usepackage{subfiles}\n'
  const chapter = '\\documentclass[../main]{subfiles}\n\\begin{document}Hi\\end{document}\n'
  const orphan = '\\documentclass[../../outside.tex]{subfiles}\n'
  await writeFile(path.join(worktree, 'main.tex'), main)
  await writeFile(path.join(worktree, 'chapters', 'one.tex'), chapter)
  await writeFile(path.join(worktree, 'chapters', 'orphan.tex'), orphan)
  const one = path.join('chapters', 'one.tex')
  const discover = (text, subfiles) => discoverReviewRoot(worktree, text, true, { subfiles })
  assert.equal((await discover(chapter)).root, one)
  assert.equal((await discover(chapter, 'subfile')).root, one)
  assert.equal((await discover(chapter, 'main')).root, 'main.tex')
  assert.deepEqual(await discover(chapter, 'ask'), { matched: true, root: null, roots: [one, 'main.tex'], sourceFile: one })
  // A main document outside the worktree, or missing, falls back to the subfile.
  assert.equal((await discover(orphan, 'main')).root, path.join('chapters', 'orphan.tex'))
  assert.equal((await discover(main, 'main')).root, 'main.tex')
})

test('magic comments: only the leading block, safe options, jobname and bibliography tool', async () => {
  const { parseMagic } = await import('../worker/magic.mjs')
  const magic = parseMagic([
    '% !TEX options = -halt-on-error -shell-escape -jobname thesis --output-directory /tmp stray -output-driver="sh -c x" --lua=a.lua',
    '% !BIB program = Bibtex8',
    '% !BIB options = -c utf8.csf --output-file=/x --tool stray',
    '\\documentclass{article}',
    '% !TEX options = -etex'
  ].join('\n'))
  assert.deepEqual(magic.texOptions, ['-halt-on-error'])
  assert.equal(magic.jobname, 'thesis')
  assert.equal(magic.bibProgram, 'bibtex8')
  assert.deepEqual(magic.bibOptions, ['-c', 'utf8.csf'])
  assert.equal(magic.warnings.length, 8)
  assert.match(magic.warnings[0], /-shell-escape .*keeps shell escape off/)
  assert.ok(magic.warnings.some((warning) => /-output-driver=sh -c x .*does not pass it/.test(warning)))
  assert.deepEqual(parseMagic('\\documentclass{article}\n% !TEX options = -etex\n').texOptions, [])
  assert.equal(parseMagic('% !TEX options = -jobname=../x\n').jobname, null)
  assert.match(parseMagic('% !BIB program = sh\n').warnings[0], /Ignored % !BIB program = sh/)
})

test('magic comments reach the engine, latexmk and the bibliography tool when enabled', { skip: process.platform === 'win32' }, async (t) => {
  const { buildSnapshot } = await import('../worker/build.mjs')
  const directory = await tempDir(t, 'orca-build-magic-')
  const calls = path.join(directory, 'calls')
  const record = (name) => `echo "${name} $*" >> '${calls}'`
  const writePdf = `for a in "$@"; do case $a in -output-directory=*|-outdir=*) out="\${a#*=}";; -jobname=*) job="\${a#*=}";; esac; done
printf '\\\\bibdata{refs}' > "$out/\${job:-main}.aux"
printf '%%PDF-1.4' > "$out/\${job:-main}.pdf"`
  const bin = await fakeBin(directory, {
    pdflatex: `${record('pdflatex')}\n${writePdf}`,
    latexmk: `${record('latexmk')}\n${writePdf}`,
    bibtex: record('bibtex'),
    bibtex8: record('bibtex8')
  })
  const source = path.join(directory, 'source')
  await mkdir(source)
  const build = async (text, settings) => {
    await writeFile(path.join(source, 'main.tex'), text)
    await rm(calls, { force: true })
    const result = await buildSnapshot(path.join(directory, 'builds'), source, 'main.tex', undefined,
      { engine: 'pdflatex', texBinDir: bin, ...settings })
    return { result, calls: (await readFile(calls, 'utf8')).trim().split('\n') }
  }
  const text = '% !TEX options = -halt-on-error -jobname=thesis -shell-escape\n\\documentclass{article}\n'

  // Off by default: today's behaviour.
  const plain = await build(text, { useLatexmk: true })
  assert.ok(plain.result.revision, plain.result.error)
  assert.doesNotMatch(plain.calls[0], /halt-on-error|thesis/)

  const latexmk = await build(text, { useLatexmk: true, buildMagicOptions: true })
  assert.ok(latexmk.result.revision, latexmk.result.error)
  assert.match(latexmk.calls[0], /^latexmk .*-no-shell-escape .*-jobname=thesis .*-latexoption=-halt-on-error/)
  assert.doesNotMatch(latexmk.calls[0], / -shell-escape/)
  assert.equal(path.basename(latexmk.result.revision.pdf), 'thesis.pdf')
  assert.equal(path.basename(latexmk.result.revision.synctex), 'thesis.synctex.gz')
  assert.match(latexmk.result.issues[0].message, /Ignored -shell-escape/)

  const direct = await build('% !BIB program = bibtex8\n% !BIB options = -W\n' + text, { useLatexmk: true, buildMagicOptions: true })
  assert.ok(direct.result.revision, direct.result.error)
  assert.match(direct.calls[0], /^pdflatex .*-jobname=thesis -halt-on-error main\.tex$/)
  assert.equal(direct.calls[1], 'bibtex8 -W thesis')
  assert.ok(direct.calls.length > 2)
})

test('root filter globs include and exclude main documents', async (t) => {
  const { pathGlob, rootFilter } = await import('../worker/build-paths.mjs')
  assert.ok(pathGlob('**/*.tex').test('a/b/c.tex'))
  assert.ok(pathGlob('**/*.tex').test('c.tex'))
  assert.ok(!pathGlob('src/*.tex').test('src/a/b.tex'))
  const filter = rootFilter('paper/**, main.tex, !**/figures/**, !draft-*.tex')
  assert.ok(filter('paper/a/main.tex'))
  assert.ok(filter('other/main.tex'))
  assert.ok(!filter('paper/figures/plot.tex'))
  assert.ok(!filter('paper/draft-1.tex'))
  assert.ok(!filter('notes.tex'))
  assert.ok(rootFilter('')('anything.tex'))
  assert.ok(!rootFilter('!figures/*')('figures/x.tex'))

  const { discoverReviewRoot } = await import('../worker/discover.mjs')
  const worktree = await tempDir(t, 'orca-build-filter-')
  await mkdir(path.join(worktree, 'figures'))
  const figure = '\\documentclass{standalone}\n\\begin{document}x\\end{document}\n'
  await writeFile(path.join(worktree, 'main.tex'), '\\documentclass{article}\n')
  await writeFile(path.join(worktree, 'figures', 'plot.tex'), figure)
  assert.equal((await discoverReviewRoot(worktree, figure, true)).root, path.join('figures', 'plot.tex'))
  // Excluded: the standalone figure belongs to the nearest main document instead.
  const filtered = await discoverReviewRoot(worktree, figure, true, { rootFilter: '!figures/**' })
  assert.deepEqual(filtered, { matched: true, root: 'main.tex', roots: ['main.tex'], sourceFile: path.join('figures', 'plot.tex') })
})

test('extra search folders reach TeX', async (t) => {
  const { searchPaths } = await import('../worker/build-paths.mjs')
  const snapshot = path.join(path.sep, 'snap', 'source')
  const { dirs, warnings } = searchPaths('styles, bib//, /opt/tex, ~/texmf/tex, ../outside', snapshot)
  assert.deepEqual(dirs, [path.join(snapshot, 'styles'), path.join(snapshot, 'bib') + path.sep + path.sep, '/opt/tex', path.join(os.homedir(), 'texmf', 'tex')])
  assert.match(warnings[0], /Ignored the search folder \.\.\/outside/)

  const { detectTools } = await import('../worker/tools.mjs')
  if (!(await detectTools()).tools.pdflatex) return t.skip('pdfLaTeX required')
  const { buildSnapshot } = await import('../worker/build.mjs')
  const directory = await tempDir(t, 'orca-build-paths-')
  const source = path.join(directory, 'source')
  await mkdir(path.join(source, 'shared', 'styles'), { recursive: true })
  await writeFile(path.join(source, 'shared', 'styles', 'housestyle.sty'), '\\ProvidesPackage{housestyle}\n\\newcommand\\house{House}\n')
  await writeFile(path.join(source, 'main.tex'), '\\documentclass{article}\n\\usepackage{housestyle}\n\\begin{document}\\house\\end{document}\n')
  const build = (settings) => buildSnapshot(path.join(directory, 'builds'), source, 'main.tex', undefined,
    { engine: 'pdflatex', useLatexmk: false, ...settings })
  assert.equal((await build({})).revision, undefined)
  const found = await build({ buildSearchPaths: 'shared//' })
  assert.ok(found.revision, found.error)
})

test('changes to ignored files do not start an automatic build', { skip: process.platform === 'win32' }, async (t) => {
  const { ignoredChange } = await import('../worker/build-paths.mjs')
  assert.ok(ignoredChange('data/**, *.csv', path.join('data', 'raw', 'x.txt')))
  assert.ok(ignoredChange('data/**, *.csv', path.join('results', 'table.csv')))
  assert.ok(!ignoredChange('data/**, *.csv', 'main.tex'))
  assert.ok(!ignoredChange('', 'main.tex'))

  const directory = await tempDir(t, 'orca-build-ignore-')
  const bin = await fakeBin(directory, { pdflatex: 'exit 1' })
  const build = await session(t, directory, { engine: 'pdflatex', useLatexmk: false, texBinDir: bin, debounceMs: 0, buildIgnore: 'data/**, *.csv' })
  await mkdir(path.join(build.workspace.path, 'data'))
  build.ensureBuild()
  // Settle: the file system may still report the files written before watching started.
  let settled = -1
  await waitFor(async () => {
    const quiet = build.buildNumber > 0 && !build.building && !build.pending && build.buildNumber === settled
    settled = build.buildNumber
    if (!quiet) await delay(300)
    return quiet
  })
  await writeFile(path.join(build.workspace.path, 'data', 'log.txt'), 'x')
  await writeFile(path.join(build.workspace.path, 'table.csv'), 'x')
  await delay(500)
  assert.equal(build.buildNumber, settled)
  assert.equal(build.pending, null)
  await writeFile(path.join(build.workspace.path, 'main.tex'), '\\documentclass{article}\n')
  await waitFor(() => build.buildNumber > settled)
})

test('BIB options pass only exact, known names for the named program', async () => {
  const { parseMagic } = await import('../worker/magic.mjs')
  const biber = parseMagic('% !BIB program = biber\n% !BIB options = --quiet -l de --sortlocale=en_US -m 3 ' +
    '--output_file=/Users/x/.zshrc -O /tmp/a --output-dir=/tmp --logfile=/tmp/l --outfile=/x -o /x --output-file /x ' +
    '--configfile=/x -g /x --tool --quiet=1 --sortl=de stray -l\n')
  assert.deepEqual(biber.bibOptions, ['--quiet', '-l', 'de', '--sortlocale=en_US', '-m', '3'])
  for (const spelling of ['--output_file=/Users/x/.zshrc', '-O', '/tmp/a', '--output-dir=/tmp', '--logfile=/tmp/l', '-o', '--configfile=/x', '-g', '--tool', '--quiet=1', '--sortl=de', 'stray']) {
    assert.ok(biber.warnings.some((warning) => warning.includes(`Ignored ${spelling} `)), spelling)
  }
  assert.ok(!biber.bibOptions.some((arg) => arg.includes('/')))
  // bibtex8 short options are not biber's, and options without a program are not passed.
  assert.deepEqual(parseMagic('% !BIB program = bibtex8\n% !BIB options = -W -c x.csf -M 2 -O /x\n').bibOptions, ['-W', '-c', 'x.csf', '-M', '2'])
  assert.deepEqual(parseMagic('% !BIB program = biber\n% !BIB options = -W -c x.csf\n').bibOptions, [])
  const unnamed = parseMagic('% !BIB options = --quiet\n')
  assert.deepEqual(unnamed.bibOptions, [])
  assert.match(unnamed.warnings[0], /add a % !BIB program/)
})

test('a long unclosed \\documentclass[ does not stall subfile detection', async () => {
  const { subfileMain } = await import('../worker/subfiles.mjs')
  const started = Date.now()
  for (const text of ['\\documentclass[' + ' '.repeat(200_000), ' '.repeat(100_000) + '\\documentclass' + ' '.repeat(100_000) + '[',
    '\\documentclass[' + 'a '.repeat(100_000) + ']{article}']) {
    assert.equal(subfileMain(text), null)
  }
  assert.ok(Date.now() - started < 500, `took ${Date.now() - started} ms`)
  assert.equal(subfileMain('\\documentclass[ ../main.tex ]{ subfiles }'), '../main.tex')
})

test('placeholders and the engine never read a root named like an option as an option', async (t) => {
  const { placeholders, expandPlaceholders } = await import('../worker/external-build.mjs')
  const values = placeholders({ root: '/s/src/-shell-escape.tex', projectRoot: '/s/src', outDir: '/s/out', tmpDir: '/s/tmp' })
  assert.equal(expandPlaceholders('%DOCFILE%|%DOCFILE_EXT%|%RELATIVE_DOC%|%RELATIVE_DIR%', values),
    './-shell-escape|./-shell-escape.tex|./-shell-escape|.')
  const nested = placeholders({ root: '/s/src/-x/main.tex', projectRoot: '/s/src', outDir: '/s/out', tmpDir: '/s/tmp' })
  assert.equal(expandPlaceholders('%RELATIVE_DIR% %RELATIVE_DOC%', nested), './-x ./-x/main')

  const { buildSnapshot } = await import('../worker/build.mjs')
  const directory = await tempDir(t, 'orca-build-dash-')
  await assert.rejects(buildSnapshot(path.join(directory, 'builds'), directory, '-shell-escape.tex'), /Rename the main document/)
})

test('build commands act only on the focused worktree', async (t) => {
  const { registerBuildFeatures } = await import('../worker/build-control.mjs')
  const directory = await tempDir(t, 'orca-build-commands-')
  const build = await session(t, directory, { autoCompile: false })
  const worktree = build.workspace.path
  const { git } = await import('../worker/files.mjs')
  await git(worktree, 'init', '-q')
  await writeFile(path.join(worktree, 'main.aux'), '')
  let context = null
  let focused = null
  const commands = {}
  registerBuildFeatures({
    host: { call: async () => context },
    panels: { handle() {} },
    commands: { register: (id, handler) => { commands[id] = handler } }
  }, { sessions: () => new Map([['k', Promise.resolve({ session: build })]]), windows: async () => ({ focused, others: [] }) })

  build.schedule(60_000)
  for (const value of [null, { branch: 'x' }]) {
    context = value
    assert.equal(await commands['build.clean'](), 'Focus a worktree in Orca first.')
    assert.equal(await commands['build.stop'](), 'Focus a worktree in Orca first.')
  }
  assert.ok(build.pending)
  assert.equal(await readFile(path.join(worktree, 'main.aux'), 'utf8'), '')
  context = { workspaceId: 'other' }
  assert.equal(await commands['build.clean'](), 'Open a .tex file in the LaTeX Review editor first.')
  assert.equal(await commands['build.stop'](), 'No LaTeX build is running.')
  // The window the command was run in wins over the workspace Orca names for the whole app.
  context = { workspaceId: 'w' }
  focused = 'other'
  assert.equal(await commands['build.stop'](), 'No LaTeX build is running.')
  context = { workspaceId: 'other' }
  focused = 'w'
  assert.equal(await commands['build.stop'](), 'Cancelled a scheduled LaTeX build.')
  assert.equal(await commands['build.clean'](), 'Removed 1 auxiliary file.')
})

test('magic comments keep only job names and options the tool can take safely', async () => {
  const { parseMagic } = await import('../worker/magic.mjs')
  assert.equal(parseMagic('% !TEX options = -jobname=-x\n').jobname, null)
  assert.equal(parseMagic('% !TEX options = -jobname=a-x\n').jobname, 'a-x')
  // Options without a program are ignored, so they do not bypass latexmk either.
  assert.equal(parseMagic('% !BIB options = --quiet\n').hasBib, false)
  assert.deepEqual(parseMagic('% !BIB program = bibtexu\n% !BIB options = --terse -M 2\n').bibOptions, ['-M', '2'])
  assert.deepEqual(parseMagic('% !BIB program = bibtex8\n% !BIB options = --min-crossrefs=2 --min_crossrefs=2\n').bibOptions, ['--min_crossrefs=2'])
})

test('clean keeps files tracked in submodules or under another spelling, and takes the document name literally', async (t) => {
  const { cleanWorktree } = await import('../worker/clean.mjs')
  const { git } = await import('../worker/files.mjs')
  const { readdir } = await import('node:fs/promises')
  const worktree = await tempDir(t, 'orca-build-clean-names-')
  const chapters = path.join(worktree, 'chapters')
  await mkdir(chapters)
  const write = (names, folder = worktree) => Promise.all(names.map((name) => writeFile(path.join(folder, name), '')))
  await git(worktree, 'init', '-q')
  await git(chapters, 'init', '-q')
  await write(['one.tex', 'main.bbl', 'one.aux'], chapters)
  await git(chapters, 'add', '-A')
  await write(['stray.aux'], chapters)
  // The index has one spelling and the disk another, as after a case-only rename or on macOS.
  const accented = 're\u0301sume\u0301'
  await write(['Main.bbl', accented.normalize('NFC') + '.bbl'])
  await git(worktree, 'add', 'Main.bbl', accented.normalize('NFC') + '.bbl')
  await rm(path.join(worktree, 'Main.bbl'))
  await rm(path.join(worktree, accented.normalize('NFC') + '.bbl'))
  await write(['main.tex', 'main.bbl', 'main.log', accented + '.tex', accented + '.bbl'])
  const run = async (root) => (await cleanWorktree(worktree, root, '')).removed
  assert.deepEqual(await run('main.tex'), ['main.log'])
  assert.deepEqual(await run(accented + '.tex'), [])
  assert.deepEqual((await readdir(chapters)).filter((name) => name !== '.git').sort(), ['main.bbl', 'one.aux', 'one.tex', 'stray.aux'])
  // A document that is itself in the nested repository is cleaned by that repository's list.
  assert.deepEqual(await run(path.join('chapters', 'one.tex')), [path.join('chapters', 'stray.aux')])

  const names = (root) => cleanPatterns('%DOCFILE%.log, %DOCFILE%.t*', root)
  const { cleanPatterns } = await import('../worker/clean.mjs')
  assert.ok(!names('*.tex').some((pattern) => pattern.test('other.log')))
  assert.ok(names('*.tex').some((pattern) => pattern.test('*.log')))
  assert.ok(names('a?(1).tex').some((pattern) => pattern.test('a?(1).toc')))
  assert.ok(!names('a?.tex').some((pattern) => pattern.test('ab.log')))
})

test('an external build reports the log beside the document, and retries only for copied auxiliary files', { skip: process.platform === 'win32' }, async (t) => {
  const { buildSnapshot } = await import('../worker/build.mjs')
  const directory = await tempDir(t, 'orca-build-external-log-')
  const source = path.join(directory, 'source')
  const runs = path.join(directory, 'runs')
  await mkdir(source)
  await writeFile(path.join(source, 'main.tex'), '\\documentclass{article}\n')
  await writeFile(path.join(source, 'build.sh'), `#!/bin/sh\nls >> '${runs}'\necho run >> '${runs}'\necho '\\relax' > main.aux\necho './main.tex:3: Undefined control sequence.' > main.log\nexit 1\n`)
  await chmod(path.join(source, 'build.sh'), 0o755)
  const build = async () => {
    await rm(runs, { force: true })
    const result = await buildSnapshot(path.join(directory, 'builds'), source, 'main.tex', undefined,
      { buildExternalCommand: './build.sh', buildCleanAndRetry: true })
    return { result, output: await readFile(runs, 'utf8') }
  }
  const first = await build()
  assert.ok(first.result.issues.some(({ file, line }) => file === 'main.tex' && line === 3), JSON.stringify(first.result.issues))
  assert.equal(first.output.match(/^run$/gm).length, 1)
  await writeFile(path.join(source, 'main.toc'), '')
  const second = await build()
  assert.equal(second.output.match(/^run$/gm).length, 2)
  assert.match(second.result.issues.find(({ severity }) => severity === 'info').message, /without 1 auxiliary file /)
  // The second run starts from a clean copy, without what the first one wrote.
  assert.doesNotMatch(second.output.split('run\n')[1], /main\.(?:aux|log|toc)/)
})

test('an external build reports BibTeX and Biber problems and honours their exclusions', { skip: process.platform === 'win32' }, async (t) => {
  const { buildSnapshot } = await import('../worker/build.mjs')
  const directory = await tempDir(t, 'orca-build-external-bib-')
  const source = path.join(directory, 'source')
  await mkdir(path.join(source, 'paper'), { recursive: true })
  await writeFile(path.join(source, 'paper', 'main.tex'), '\\documentclass{article}\n')
  await writeFile(path.join(source, 'paper', 'main.blg'), "I couldn't open stale file\n")
  await writeFile(path.join(source, 'paper', 'refs.bib'), '@article{k,\n}\n')
  await writeFile(path.join(source, 'build.sh'), `#!/bin/sh\nprintf '%%PDF' > "$1/main.pdf"\ncat "blg-$2" > "$1/main.blg"\n`)
  await chmod(path.join(source, 'build.sh'), 0o755)
  await writeFile(path.join(source, 'blg-bibtex'), 'Database file #1: refs.bib\nWarning--empty journal in k\n')
  await writeFile(path.join(source, 'blg-biber'), "[0] Config.pm:328> INFO - This is Biber 2.21\n[1] bibtex.pm:1> INFO - Found BibTeX data source 'refs.bib'\n[2] Biber.pm:1> WARN - Datamodel: article entry 'k' (refs.bib): Missing field\n")
  const build = async (tool, settings) => {
    const { revision, error, issues } = await buildSnapshot(path.join(directory, 'builds'), source, path.join('paper', 'main.tex'), undefined,
      { buildExternalCommand: `./build.sh %OUTDIR% ${tool}`, ...settings })
    assert.ok(revision, error)
    return issues.map(({ severity, file, line, source: from }) => [severity, file, line, from])
  }
  const bib = path.join('paper', 'refs.bib')
  assert.deepEqual(await build('bibtex'), [['warning', bib, 1, 'bibtex']])
  assert.deepEqual(await build('biber'), [['warning', bib, 1, 'biber']])
  assert.deepEqual(await build('bibtex', { logBibtexExclude: '^empty' }), [])
  assert.deepEqual(await build('biber', { logBiberExclude: '^Datamodel' }), [])
})

test('build copies keep modification times, so make rebuilds what is out of date', { skip: process.platform === 'win32' }, async (t) => {
  const { copySources } = await import('../worker/files.mjs')
  const { stat, utimes } = await import('node:fs/promises')
  const directory = await tempDir(t, 'orca-build-times-')
  const source = path.join(directory, 'source')
  await mkdir(source)
  await writeFile(path.join(source, 'gen.tex'), 'old')
  await writeFile(path.join(source, 'data.txt'), 'new')
  await utimes(path.join(source, 'gen.tex'), 1_600_000_000, 1_600_000_000)
  await copySources(source, path.join(directory, 'copy'))
  assert.equal((await stat(path.join(directory, 'copy', 'gen.tex'))).mtimeMs, 1_600_000_000_000)
})

for (const program of ['bibtex8', 'bibtexu', 'bibtex']) {
  test(`${program} warnings, or a document that cites nothing yet, do not fail the build`, async (t) => {
    const { detectTools } = await import('../worker/tools.mjs')
    const { tools } = await detectTools()
    if (!tools.pdflatex || !tools[program]) return t.skip(`pdfLaTeX and ${program} required`)
    const { buildSnapshot } = await import('../worker/build.mjs')
    const directory = await tempDir(t, 'orca-build-bibexit-')
    const source = path.join(directory, 'source')
    await mkdir(source)
    await writeFile(path.join(source, 'refs.bib'), '@article{k,author={A},title={T},journal={J}}\n')
    const build = async (body, settings) => {
      await writeFile(path.join(source, 'main.tex'), `% !BIB program = ${program}\n\\documentclass{article}\\begin{document}Hi ${body}\\end{document}\n`)
      return buildSnapshot(path.join(directory, 'builds'), source, 'main.tex', undefined, { engine: 'pdflatex', buildMagicOptions: true, ...settings })
    }
    const warned = await build('\\cite{k}\\bibliographystyle{plain}\\bibliography{refs}')
    assert.ok(warned.revision, warned.error)
    assert.ok(warned.issues.some(({ message }) => /empty year/.test(message)))
    const uncited = [{}, ...(tools.latexmk && program === 'bibtex' ? [{ buildMagicOptions: false }] : [])]
    for (const settings of uncited) {
      const result = await build('\\bibliographystyle{plain}\\bibliography{refs}', settings)
      assert.ok(result.revision, result.error)
      assert.ok(result.issues.some(({ severity, message }) => severity === 'warning' && /no \\citation commands/.test(message)))
    }
    // A real BibTeX error still fails.
    assert.equal((await build('\\cite{k}\\bibliographystyle{no-such-style}\\bibliography{refs}')).revision, undefined)
  })
}

test('biblatex without citations builds', async (t) => {
  const { detectTools } = await import('../worker/tools.mjs')
  const { tools } = await detectTools()
  if (!tools.pdflatex || !tools.biber) return t.skip('pdfLaTeX and Biber required')
  const { buildSnapshot } = await import('../worker/build.mjs')
  const directory = await tempDir(t, 'orca-build-biber-nocite-')
  const source = path.join(directory, 'source')
  await mkdir(source)
  await writeFile(path.join(source, 'refs.bib'), '@book{k,title={T}}\n')
  await writeFile(path.join(source, 'main.tex'), '\\documentclass{article}\\usepackage{biblatex}\\addbibresource{refs.bib}\\begin{document}Hi\\printbibliography\\end{document}\n')
  for (const useLatexmk of [true, false]) {
    const { revision, error } = await buildSnapshot(path.join(directory, 'builds'), source, 'main.tex', undefined, { engine: 'pdflatex', useLatexmk })
    assert.ok(revision, error)
  }
})

test('stopping does not wait for a process that left the group', { skip: process.platform === 'win32' }, async (t) => {
  const { run } = await import('../worker/compile.mjs')
  const directory = await tempDir(t, 'orca-build-escaped-')
  const pidFile = path.join(directory, 'pid')
  // The grandchild has its own process group and keeps the output pipes open.
  const script = `const child = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'inherit' })
require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(child.pid)); setTimeout(() => {}, 60000)`
  const controller = new AbortController()
  const running = run(process.execPath, ['-e', script], { cwd: directory, env: process.env, signal: controller.signal })
  const pid = Number(await waitFor(() => readFile(pidFile, 'utf8').catch(() => '')))
  t.after(() => { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } })
  controller.abort()
  const result = await Promise.race([running, delay(10_000, null, { ref: false })])
  assert.ok(result, 'run() still waits for the escaped process')
  assert.equal(result.timedOut, false)
  assert.ok(alive(pid))
})

test('a stop between passes and a latexmk timeout both fail with the right result', { skip: process.platform === 'win32' }, async (t) => {
  const { compileDocument } = await import('../worker/compile.mjs')
  const directory = await tempDir(t, 'orca-build-passes-')
  const root = path.join(directory, 'main.tex')
  await writeFile(root, '')
  const bin = await fakeBin(directory, {
    pdflatex: `for a in "$@"; do case $a in -output-directory=*) out="\${a#*=}";; esac; done
printf '%%PDF' > "$out/main.pdf"; echo 'Rerun to get cross-references right' > "$out/main.log"`,
    latexmk: 'sleep 30'
  })
  const tools = { pdflatex: path.join(bin, 'pdflatex'), latexmk: path.join(bin, 'latexmk') }
  const options = { root, engine: 'pdflatex', tools, tex: {}, searchDirs: [], outDir: path.join(directory, 'out'), shellEscape: false }
  // Aborted exactly when the second pass is about to start.
  let checks = 0
  const signal = { get aborted() { return ++checks > 2 }, addEventListener() {}, removeEventListener() {} }
  const stopped = await compileDocument({ ...options, useLatexmk: false, signal })
  assert.ok(stopped.produced)
  assert.deepEqual(stopped.steps.map(({ code }) => code), [0, -1])

  const slow = await compileDocument({ ...options, useLatexmk: true, stepTimeoutMs: 300 })
  assert.match(slow.issues[0].message, /^latexmk took longer than 0\.3 s/)
})

test('tools installed after the first build are used by the next one', { skip: process.platform === 'win32' }, async (t) => {
  const { buildSnapshot } = await import('../worker/build.mjs')
  const directory = await tempDir(t, 'orca-build-install-')
  const calls = path.join(directory, 'calls')
  const script = (name) => `echo ${name} >> '${calls}'
for a in "$@"; do case $a in -output-directory=*|-outdir=*) out="\${a#*=}";; esac; done
printf '%%PDF' > "$out/main.pdf"`
  const source = path.join(directory, 'source')
  await mkdir(source)
  await writeFile(path.join(source, 'main.tex'), '\\documentclass{article}\n')
  const bin = await fakeBin(directory, { latexmk: script('first') })
  const build = () => buildSnapshot(path.join(directory, 'builds'), source, 'main.tex', undefined, { engine: 'pdflatex', texBinDir: bin, useLatexmk: false })
  await build()
  await fakeBin(directory, { pdflatex: script('installed') })
  assert.ok((await build()).revision)
  assert.match(await readFile(calls, 'utf8'), /^installed$/m)
})

test('install advice names the packages that hold upBibTeX and pBibTeX', async () => {
  const { findRequirements } = await import('../worker/requirements.mjs')
  const advice = async (tool) => (await findRequirements({ log: '', steps: [{ tool, missing: true }], tools: {},
    tex: { kind: 'texlive', userWritable: true }, system: { os: 'linux', family: 'debian', name: 'Debian' } }))[0].install[0]
  assert.equal(await advice('upbibtex'), 'tlmgr install uptex')
  assert.equal(await advice('pbibtex'), 'tlmgr install ptex')
  assert.equal(await advice('bibtex8'), 'tlmgr install bibtex8')
})

test('Stop build works again once its request is answered', async (t) => {
  const { setupBuildControls } = await import('../editor/features/build-controls.js')
  const button = () => ({ hidden: false, disabled: false, focus() {}, addEventListener(_type, listener) { this.click = listener } })
  const [stop, compile, clean] = [button(), button(), button()]
  globalThis.document = { activeElement: null }
  globalThis.orca = { plugin: { request: async () => ({ stopped: true }) } }
  t.after(() => { delete globalThis.document; delete globalThis.orca })
  const controls = setupBuildControls({ stop, compile, clean, cleanStatus: {}, key: () => 'key', onError: assert.fail })
  controls.render('building')
  await stop.click()
  // The next build started before the editor saw this one end.
  controls.render('building')
  assert.equal(stop.disabled, false)
})
