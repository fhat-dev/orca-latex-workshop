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
  assert.equal(custom.revision.pdf, path.join(custom.revision.snapshot, 'paper', 'out', 'main', 'main.pdf'))
  assert.equal(custom.revision.synctex, path.join(custom.revision.snapshot, 'paper', 'out', 'main', 'main.synctex.gz'))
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
  assert.deepEqual(await discover(chapter, 'ask'), { root: null, roots: [one, 'main.tex'], sourceFile: one })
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
  assert.deepEqual(filtered, { root: 'main.tex', roots: ['main.tex'], sourceFile: path.join('figures', 'plot.tex') })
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

  if (process.platform === 'win32') return
  const { buildSnapshot } = await import('../worker/build.mjs')
  const directory = await tempDir(t, 'orca-build-dash-')
  const calls = path.join(directory, 'calls')
  const bin = await fakeBin(directory, { pdflatex: `echo "$@" >> '${calls}'\nexit 1`, latexmk: `echo "$@" >> '${calls}'\nexit 1` })
  const source = path.join(directory, 'source')
  await mkdir(source)
  await writeFile(path.join(source, '-shell-escape.tex'), '\\documentclass{article}\n')
  for (const useLatexmk of [false, true]) {
    await buildSnapshot(path.join(directory, 'builds'), source, '-shell-escape.tex', undefined, { engine: 'pdflatex', useLatexmk, texBinDir: bin })
  }
  const lines = (await readFile(calls, 'utf8')).trim().split('\n')
  assert.equal(lines.length, 2)
  for (const line of lines) {
    assert.match(line, / \.\/-shell-escape\.tex$/)
    assert.doesNotMatch(line, /(^| )-shell-escape/)
  }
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
  const commands = {}
  registerBuildFeatures({
    host: { call: async () => context },
    panels: { handle() {} },
    commands: { register: (id, handler) => { commands[id] = handler } }
  }, { sessions: () => new Map([['k', Promise.resolve({ session: build })]]) })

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
  context = { workspaceId: 'w' }
  assert.equal(await commands['build.stop'](), 'Cancelled a scheduled LaTeX build.')
  assert.equal(await commands['build.clean'](), 'Removed 1 auxiliary file.')
})

test('a root named like an option still gets its bibliography', async (t) => {
  const { parseMagic } = await import('../worker/magic.mjs')
  assert.equal(parseMagic('% !TEX options = -jobname=-x\n').jobname, null)
  assert.equal(parseMagic('% !TEX options = -jobname=a-x\n').jobname, 'a-x')
  // Options without a program are ignored, so they do not bypass latexmk either.
  assert.equal(parseMagic('% !BIB options = --quiet\n').hasBib, false)
  assert.deepEqual(parseMagic('% !BIB program = bibtexu\n% !BIB options = --terse -M 2\n').bibOptions, ['-M', '2'])
  assert.deepEqual(parseMagic('% !BIB program = bibtex8\n% !BIB options = --min-crossrefs=2 --min_crossrefs=2\n').bibOptions, ['--min_crossrefs=2'])

  const { detectTools } = await import('../worker/tools.mjs')
  const { tools } = await detectTools()
  if (!tools.pdflatex || !tools.bibtex || !tools.biber) return t.skip('pdfLaTeX, BibTeX and Biber required')
  const { buildSnapshot } = await import('../worker/build.mjs')
  const directory = await tempDir(t, 'orca-build-dash-bib-')
  const source = path.join(directory, 'source')
  await mkdir(source)
  await writeFile(path.join(source, 'refs.bib'), '@book{knuth, author = {Donald Knuth}, title = {The TeXbook}, year = {1984}}\n')
  const documents = {
    bibtex: '\\documentclass{article}\n\\begin{document}\\cite{knuth}\\bibliographystyle{plain}\\bibliography{refs}\\end{document}\n',
    biber: '\\documentclass{article}\n\\usepackage[backend=biber]{biblatex}\\addbibresource{refs.bib}\n\\begin{document}\\cite{knuth}\\printbibliography\\end{document}\n'
  }
  for (const [tool, text] of Object.entries(documents)) {
    await writeFile(path.join(source, '-x.tex'), text)
    const result = await buildSnapshot(path.join(directory, 'builds'), source, '-x.tex', undefined, { engine: 'pdflatex', useLatexmk: false })
    assert.ok(result.revision, `${tool}: ${result.error}`)
    assert.ok(!result.issues.some((issue) => /failed/.test(issue.message)), `${tool}: ${JSON.stringify(result.issues)}`)
    const bbl = await readFile(path.join(path.dirname(result.revision.pdf), '-x.bbl'), 'utf8')
    assert.match(bbl, /knuth/i, tool)
  }
})
