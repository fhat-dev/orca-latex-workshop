import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { compileDocument } from './compile.mjs'
import { chooseEngine } from './discover.mjs'
import { copySources, isInside } from './files.mjs'
import { detectTools } from './tools.mjs'

let toolchain

export async function buildSnapshot(directory, source, relativeRoot, signal, settings = {}) {
  const { engine: engineSetting = 'auto', useLatexmk = true, texBinDir = '' } = settings
  const folder = texBinDir.trim()
  const extraDir = folder.startsWith('~/') ? path.resolve(os.homedir(), folder.slice(2)) : folder
  if (extraDir && !path.isAbsolute(extraDir)) throw new Error('Extra TeX bin folder must be an absolute path.')
  const id = randomUUID()
  const base = path.join(directory, id)
  const snapshot = path.join(base, 'source')
  const output = path.join(base, 'output')
  const root = path.join(snapshot, relativeRoot)
  try {
    await mkdir(base, { recursive: true, mode: 0o700 })
    await copySources(source, snapshot)
    if (toolchain?.extraDir !== extraDir) toolchain = { extraDir, result: detectTools(extraDir) }
    const { tools, dirs, tex } = await toolchain.result
    const engine = await chooseEngine(root, engineSetting)
    const run = await compileDocument({
      root, engine, tools, tex, searchDirs: dirs, outDir: output, useLatexmk,
      shellEscape: false, trustProjectLatexmkrc: false, signal
    })
    const issues = run.issues.slice(0, 100).map((issue) => {
      if (!issue.file) return issue
      const absolute = path.resolve(path.dirname(root), issue.file)
      return isInside(snapshot, absolute)
        ? { ...issue, file: path.relative(snapshot, absolute) }
        : issue
    })
    const { durationMs, logTail } = run
    if (!run.ok || run.steps.some((step) => !step.missing && step.code !== 0)) {
      await rm(base, { recursive: true, force: true })
      return { issues, durationMs, logTail, error: issues.find((issue) => issue.severity === 'error')?.message ?? 'TeX exited with an error.' }
    }
    const pdf = await readFile(run.pdfPath)
    const checksum = createHash('sha256').update(pdf).digest('hex')
    const synctex = path.join(output, path.basename(relativeRoot, path.extname(relativeRoot)) + '.synctex.gz')
    return { issues, durationMs, logTail, revision: { id, snapshot, root, pdf: run.pdfPath, checksum, synctex } }
  } catch (error) {
    await rm(base, { recursive: true, force: true })
    throw error
  }
}
