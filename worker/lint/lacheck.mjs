// LaCheck: a second LaTeX checker. Like ChkTeX it runs on the root file and follows \input.
import path from 'node:path'
import { findTool, projectPath, runTool } from './tools.mjs'

const LINE = /^"(.+)", line (\d+): (.+)$/

export function parseLacheck(stdout, { workspace, cwd }) {
  const issues = []
  for (const text of stdout.split(/\r?\n/)) {
    const match = LINE.exec(text.trim())
    if (!match) continue
    const line = Number(match[2])
    if (!Number.isSafeInteger(line) || line < 1) continue
    issues.push({
      source: 'lacheck', severity: 'warning', file: projectPath(workspace, cwd, match[1]), line,
      column: null, length: null, code: null, message: match[3].trim()
    })
  }
  return issues
}

export async function runLacheck({ workspace, rootFile, extraDir, signal }) {
  const tool = await findTool('lacheck', extraDir)
  if (!tool.path) return { issues: [], notes: ['LaCheck is not installed. It comes with TeX Live; check the Extra TeX bin folder setting.'] }
  const root = path.resolve(workspace, rootFile)
  const cwd = path.dirname(root)
  // `./` keeps a file name that starts with - from being read as an option.
  const result = await runTool(tool.path, ['./' + path.basename(root)], {
    cwd, signal, env: { ...process.env, PATH: [...tool.dirs, process.env.PATH ?? ''].join(path.delimiter) }
  })
  if (signal?.aborted) return { issues: [], notes: [] }
  if (result.timedOut) return { issues: [], notes: ['LaCheck took too long and was stopped.'] }
  const issues = parseLacheck(result.stdout, { workspace, cwd })
  if (!issues.length && result.code !== 0) {
    const detail = result.stderr.trim().split('\n').pop() || `exit code ${result.code}`
    return { issues, notes: [`LaCheck failed: ${detail.slice(0, 300)}`] }
  }
  return { issues, notes: [] }
}
