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

    assert.deepEqual(build.stopBuild(), { stopped: false })
    build.schedule(0)
    const pid = Number(await waitFor(() => readFile(pidFile, 'utf8').catch(() => '')))
    assert.ok(alive(pid))
    const started = Date.now()
    assert.deepEqual(build.stopBuild(), { stopped: true })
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
  assert.deepEqual(build.stopBuild(), { stopped: true })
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
