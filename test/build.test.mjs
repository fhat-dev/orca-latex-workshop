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
