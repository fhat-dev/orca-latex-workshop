// Desktop notifications for preview builds with errors (or warnings), off by default.
import path from 'node:path'

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`

/**
 * The notification for a finished build, or null when there is nothing to show.
 * @param {{ completedStatus?: string | null, issues?: object[], error?: string | null }} state  Session.buildState()
 * @param {string} root  the main .tex file, relative to the worktree
 * @param {'off' | 'errors' | 'warnings' | undefined} mode  the logNotify setting
 */
export function buildNotification(state, root, mode) {
  // A build the user stopped (Section 1's Stop button) is not a problem to report.
  if ((mode !== 'errors' && mode !== 'warnings') || state.stopped) return null
  const issues = state.issues ?? []
  const errors = issues.filter(({ severity }) => severity === 'error')
  if (state.completedStatus === 'failed' && !errors.length) {
    errors.push({ severity: 'error', file: null, line: null, message: state.error || 'TeX exited with an error.' })
  }
  const warnings = mode === 'warnings' ? issues.filter(({ severity }) => severity === 'warning') : []
  const shown = errors.length ? errors : warnings
  if (!shown.length) return null
  const name = path.basename(root)
  const title = errors.length
    ? `LaTeX build failed · ${name}`
    : `LaTeX build: ${plural(warnings.length, 'warning')} · ${name}`
  const [first] = shown
  const where = first.file ? `${first.file}${first.line ? `:${first.line}` : ''}: ` : ''
  let body = `${where}${first.message}`.replace(/\s+/g, ' ').trim()
  if (body.length > 200) body = `${body.slice(0, 199)}…`
  if (shown.length > 1) body += ` (and ${shown.length - 1} more)`
  return { title, body, key: `${title}\n${body}` }
}

const lastShown = new WeakMap()

/** Shows the notification for the session's latest build, unless it repeats the previous one. */
export async function notifyBuild(orca, session) {
  if (session.signal?.aborted) return
  const note = buildNotification(session.buildState(), session.root, session.settings?.logNotify)
  if (!note) {
    lastShown.delete(session)
    return
  }
  if (lastShown.get(session) === note.key) return
  lastShown.set(session, note.key)
  try {
    await orca.host.call('notifications.show', { title: note.title, body: note.body })
  } catch (error) {
    orca.log?.(`Could not show the build notification: ${error.message}`)
  }
}
