// The "Lint" group of the build log: warnings from ChkTeX and the other optional linters.
// Rows reuse the build log's issue styles; a click opens the file and line like a diagnostic.

const TOOL_NAMES = { chktex: 'ChkTeX', lacheck: 'LaCheck', checkcites: 'checkcites', labels: 'Labels' }

export function lintSummary(lint) {
  const count = lint?.issues?.length ?? 0
  return count ? `${count} warning${count === 1 ? '' : 's'}` : ''
}

function isProjectTex(file) {
  return typeof file === 'string' && /^[^/\\]/.test(file) && !/^[A-Za-z]:/.test(file) &&
    !file.split(/[/\\]/).includes('..') && /\.(?:tex|bib)$/i.test(file)
}

function row({ source, severity, file, line, column, code, message }, open) {
  const item = document.createElement('li')
  item.dataset.severity = severity === 'error' ? 'error' : 'warning'
  const clickable = Number.isSafeInteger(line) && line > 0 && isProjectTex(file) && /\.tex$/i.test(file)
  const content = document.createElement(clickable ? 'button' : 'div')
  content.className = 'issue-content'
  const heading = document.createElement('span')
  heading.className = 'issue-heading'
  const type = document.createElement('span')
  type.className = 'severity'
  type.textContent = [TOOL_NAMES[source] ?? source, code].filter((part) => part != null).join(' ')
  const location = document.createElement('code')
  location.textContent = file ? [file, line, column].filter(Boolean).join(':') : ''
  location.hidden = !file
  heading.append(type, location)
  const detail = document.createElement('span')
  detail.className = 'issue-message'
  detail.textContent = message
  content.append(heading, detail)
  if (clickable) {
    content.type = 'button'
    content.title = `Go to ${file}, line ${line}`
    content.addEventListener('click', () => open(file, line))
  }
  item.append(content)
  return item
}

/**
 * Shows `lint` ({ buildNumber, running, issues, notes } or null) in the `#lint` section of the build log. `fix` hands
 * the warnings to an agent through the diagnosis picker.
 */
let shown

export function renderLint(lint, { open, fix, scope = '' }) {
  const section = document.getElementById('lint')
  if (!section) return
  // Called on every build-state poll; redraw only when the result changes.
  // `scope` (the review session) changes when the editor switches to another root document.
  const key = `${scope}|` + (lint ? `${lint.buildNumber}:${lint.running ? 'running' : 'done'}` : 'off')
  if (key === shown) return
  shown = key
  section.hidden = !lint
  if (!lint) return
  const summary = lint.running ? 'checking…' : lintSummary(lint)
  section.querySelector('.lint-title').textContent = summary ? 'Lint · ' + summary : 'Lint'
  const fixButton = document.getElementById('lint-fix')
  fixButton.hidden = lint.running || !lint.issues.length
  fixButton.onclick = fix
  const notes = section.querySelector('.lint-notes')
  const messages = [...lint.notes]
  if (lint.running) messages.push('Checking the saved files…')
  else if (!lint.issues.length && !messages.length) messages.push('No lint warnings.')
  notes.replaceChildren(...messages.map((text) => {
    const note = document.createElement('p')
    note.textContent = text
    return note
  }))
  const list = section.querySelector('.lint-issues')
  list.replaceChildren(...lint.issues.map((issue) => row(issue, open)))
  list.hidden = !lint.issues.length
}
