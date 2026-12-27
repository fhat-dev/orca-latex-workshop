import {
  basicSetup, Compartment, defaultHighlightStyle, EditorState, EditorView, indentUnit,
  oneDarkHighlightStyle, stex, StreamLanguage, syntaxHighlighting
} from './vendor/codemirror.mjs'
import { indexRequest, latexCompletion } from './features/completion.js'
import { setupBuildControls } from './features/build-controls.js'
import { issueLabel, openableLocation, renderLog as renderRawLog } from './features/log-view.js'
import { renderLint } from './features/lint-log.js'
import { createFocusTracker, cursorLine, describeForward, forwardSync, synctexKeymap } from './features/synctex.js'
import { hoverFeatures } from './features/hover.js'
import { navigationExtensions, startNavigation } from './features/navigation.js'
import { latexEditing } from './features/editing.js'
import { replacementChanges } from './features/external-replace.js'
import { mountMathSymbols } from './features/math-symbols.js'
import { setupMoreMenu } from './features/more-menu.js'

const $ = (id) => document.getElementById(id)
const compile = $('compile')
const openBrowser = $('open-browser')
const status = $('status')
const buildIndicator = $('build-indicator')
const buildTooltip = $('build-tooltip')
const compileTime = $('compile-time')
const feedback = $('feedback')
const logToggle = $('toggle-log')
const diagnose = $('diagnose')
const diagnosisPicker = $('diagnosis-picker')
const diagnosisForm = $('diagnosis-form')
const diagnosisOptions = $('diagnosis-agents')
const diagnosisPickerStatus = $('diagnosis-picker-status')
const diagnosisStatus = $('diagnosis-status')
let entry
let root
let workspaceId
let checkout = null
let sourceFile
let sourceView
let pollTimer
let discoveryTimer
let rootOptions
let buildNumber
let closed = false
let requestInFlight = false
let compileQueued = false
let opening = false
let diagnosisBusy = false
const buildControls = setupBuildControls({ stop: $('stop-build'), compile, clean: $('clean-aux'), cleanStatus: $('clean-status'), key: () => entry?.key, onError: (error) => showToolbarError(error) })
// The agent picker serves both build diagnosis and lint fixes (editor/features/lint-log.js).
let diagnosisRequest = 'review.diagnose'

function toggleLog(show) {
  logToggle.setAttribute('aria-expanded', String(show))
  $('log').hidden = !show
}

logToggle.addEventListener('click', () => toggleLog($('log').hidden))
setupMoreMenu({
  root: $('more'),
  context: () => entry ? { key: entry.key, sourceFile } : null,
  showLog: () => {
    toggleLog(true)
    logToggle.focus()
  }
})

function jumpToLine(line) {
  if (!sourceView || !Number.isSafeInteger(line) || line < 1) return
  const { doc } = sourceView.state
  const position = doc.line(Math.min(line, doc.lines)).from
  sourceView.dispatch({
    selection: { anchor: position },
    effects: EditorView.scrollIntoView(position, { y: 'center' })
  })
  sourceView.focus()
}

async function openDiagnostic(file, line) {
  if (file === sourceFile) {
    jumpToLine(line)
    return
  }
  try {
    await orca.plugin.request('review.openSource', { key: entry.key, file, line })
  } catch (error) {
    showToolbarError(error)
  }
}

function renderLog(state) {
  const issues = [...state.issues]
  const failed = state.completedStatus === 'failed' && !state.stopped
  if (failed && !issues.some(({ severity }) => severity === 'error')) {
    issues.unshift({ severity: 'error', message: state.error || 'TeX exited with an error.' })
  }
  const counts = { error: 0, warning: 0 }
  for (const { severity } of issues) {
    if (severity === 'error' || severity === 'warning') counts[severity] += 1
  }
  const label = Object.entries(counts).filter(([, count]) => count)
    .map(([severity, count]) => `${count} ${severity}${count === 1 ? '' : 's'}`).join(', ')
  $('log-title').textContent = label ? 'Build log · ' + label : 'Build log'
  logToggle.setAttribute('aria-label', label ? 'Build log: ' + label : 'Build log')
  diagnose.hidden = !label
  if (!label && diagnosisPicker.open) diagnosisPicker.close()

  const rows = issues.map((issue) => {
    const { severity, file, line, message } = issue
    const row = document.createElement('li')
    const target = file || (line ? root : null)
    const clickable = openableLocation(target, line)
    const content = document.createElement(clickable ? 'button' : 'div')
    const type = document.createElement('span')
    const location = document.createElement('code')
    const heading = document.createElement('span')
    const detail = document.createElement('span')
    row.dataset.severity = severity
    type.className = 'severity'
    type.textContent = issueLabel(issue)
    location.textContent = target ? [target, line].filter(Boolean).join(':') : ''
    location.hidden = !target
    heading.className = 'issue-heading'
    heading.append(type, location)
    detail.className = 'issue-message'
    detail.textContent = message
    content.className = 'issue-content'
    if (clickable) {
      content.type = 'button'
      content.title = /\.bib$/i.test(target) ? `Open ${target} (line ${line})` : `Go to ${target}, line ${line}`
      content.addEventListener('click', () => void openDiagnostic(target, line))
    }
    content.append(heading, detail)
    row.append(content)
    return row
  })
  $('issues').replaceChildren(...rows)
  $('issues').hidden = !rows.length
  $('log-summary').hidden = rows.length > 0
  $('log-summary').textContent = state.stopped ? 'Build stopped.' : 'No diagnostics for this build.'
  $('raw-log').hidden = !state.logTail
  renderRawLog($('output'), state.logTail || '')
  if (failed) toggleLog(true)
}

function showBuildStatus(state, durationMs) {
  if (durationMs !== undefined) {
    const elapsed = Number.isFinite(durationMs) ? (durationMs / 1000).toFixed(2) : ''
    compileTime.hidden = !elapsed
    compileTime.textContent = elapsed ? `${elapsed} s` : ''
    compileTime.dateTime = elapsed ? `PT${elapsed}S` : ''
  }
  const label = { idle: 'Ready to compile', building: 'Compiling', ready: 'Compiled', failed: 'Build failed', stopped: 'Build stopped' }[state]
  const message = compileTime.hidden ? label : `${label}. Last compile took ${compileTime.textContent}`
  buildIndicator.dataset.state = state
  buildTooltip.textContent = label
  if (status.textContent !== message) status.textContent = message
}

function renderBuild(state) {
  compile.disabled = !entry || state.status === 'building'
  buildControls.render(state.status)
  showBuildStatus(state.stopped && state.status === 'failed' ? 'stopped' : state.status, state.durationMs)
  if (buildNumber !== state.buildNumber) {
    // The first state seen, build 0 included, only says where this session stands.
    const built = buildNumber !== null && state.buildNumber
    buildNumber = state.buildNumber
    if (built && state.completedStatus === 'ready') void showInPdf(true)
    if (buildNumber) renderLog(state)
  }
  // Lint can finish after its build: render it whenever it changes.
  renderLint(state.lint, { open: (file, line) => void openDiagnostic(file, line), fix: () => void sendDiagnosis(null, 'lint.fix'), scope: entry?.key })
  updateDiagnosisButton()
}

function updateDiagnosisButton() {
  const unavailable = diagnosisBusy || compile.disabled
  diagnose.disabled = unavailable
  $('lint-fix').disabled = unavailable
  $('start-diagnosis').disabled = unavailable
}

function showDiagnosisPicker(agents, previous) {
  if (!agents.length) throw new Error('No agents are configured in Orca.')
  const preferred = agents.find(({ id }) => id === previous) ?? agents.find((agent) => agent.preferred) ?? agents[0]
  const options = agents.map(({ id, name }) => {
    const option = document.createElement('label')
    option.className = 'agent-option'
    const avatar = document.createElement('span')
    avatar.className = 'agent-avatar'
    avatar.setAttribute('aria-hidden', 'true')
    const icon = document.createElement('span')
    if (id === 'claude' || id === 'claude-agent-teams') {
      icon.className = 'agent-logo agent-logo-claude'
    } else if (id === 'codex') {
      icon.className = 'agent-logo agent-logo-codex'
    } else {
      icon.className = 'agent-icon'
    }
    avatar.append(icon)
    const text = document.createElement('span')
    text.textContent = name
    const radio = document.createElement('input')
    radio.type = 'radio'
    radio.name = 'agent'
    radio.value = id
    radio.checked = preferred.id === id
    option.append(avatar, text, radio)
    return option
  })
  diagnosisOptions.replaceChildren(...options)
  const fixing = diagnosisRequest === 'lint.fix'
  $('diagnosis-title').textContent = fixing ? 'Fix lint with an agent' : 'Diagnose with an agent'
  $('start-diagnosis').textContent = fixing ? 'Start fixing' : 'Start diagnosis'
  diagnosisPickerStatus.textContent = ''
  if (!$('log').hidden && !diagnosisPicker.open) {
    diagnosisPicker.showModal()
    diagnosisOptions.querySelector(':checked')?.focus()
  }
}

async function sendDiagnosis(agent = null, request = diagnosisRequest) {
  if (!entry || !buildNumber || diagnosisBusy || compile.disabled) return
  diagnosisRequest = request
  diagnosisBusy = true
  const message = diagnosisPicker.open ? diagnosisPickerStatus : diagnosisStatus
  message.textContent = agent ? 'Starting diagnosis…' : 'Checking for an existing diagnosis…'
  updateDiagnosisButton()
  try {
    const result = await orca.plugin.request(request, {
      key: entry.key, buildNumber, agent
    }, { timeoutMs: 120_000 })
    if (result.outcome === 'pick') {
      showDiagnosisPicker(result.agents, result.preferred)
      diagnosisStatus.textContent = ''
      return
    }
    if (diagnosisPicker.open) diagnosisPicker.close()
    const tab = result.named ? '“' + result.title + '”' : 'the ' + result.agentName + ' tab'
    diagnosisStatus.textContent = {
      started: 'Started in ' + tab + '.',
      sent: result.focused ? '' : 'Sent this build to ' + tab + '. Select that tab in Orca.',
      opened: result.focused ? '' : 'Select ' + tab + ' in Orca.',
      busy: 'The agent is busy or waiting for input in ' + tab + '.'
    }[result.outcome]
  } catch (error) {
    message.textContent = error.message
  } finally {
    diagnosisBusy = false
    updateDiagnosisButton()
  }
}

diagnose.addEventListener('click', () => void sendDiagnosis(null, 'review.diagnose'))
diagnosisForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const selected = new FormData(diagnosisForm).get('agent')
  if (selected) void sendDiagnosis(selected)
})
$('cancel-diagnosis').addEventListener('click', () => diagnosisPicker.close())
diagnosisPicker.addEventListener('close', () => diagnose.focus())

const focusTracker = createFocusTracker((name, input) => orca.plugin.request(name, input), () => entry?.key)

async function showInPdf(auto = false) {
  const button = $('show-in-pdf')
  if (!entry || !sourceFile || !sourceView) {
    if (!auto) feedback.textContent = 'Workshop cannot tell which file of the document this is.'
    return
  }
  try {
    const result = await forwardSync((name, input) => orca.plugin.request(name, input), {
      key: entry.key, file: sourceFile, line: cursorLine(sourceView), auto, tab: focusTracker.tab
    })
    if (result.skipped) return
    const message = describeForward(result)
    feedback.textContent = message
    button.dataset.page = String(result.page)
    button.title = `Show in PDF (page ${result.page})`
    if (message) setTimeout(() => { if (feedback.textContent === message) feedback.textContent = '' }, 4000)
  } catch (error) {
    if (!auto) feedback.textContent = error.message
  }
}

$('show-in-pdf').addEventListener('click', () => void showInPdf())

async function prepareReview() {
  entry = await orca.plugin.request('review.prepare', { workspaceId, checkout, root })
  buildNumber = null
  diagnose.hidden = true
  if (diagnosisPicker.open) diagnosisPicker.close()
  compile.disabled = false
  openBrowser.disabled = opening
  $('show-in-pdf').disabled = !sourceFile
  if (document.hasFocus()) focusTracker.report()
}

async function updateBuild(force = false) {
  if (closed || !entry) return
  if (requestInFlight) {
    compileQueued ||= force
    return
  }
  requestInFlight = true
  clearTimeout(pollTimer)
  try {
    const request = () => orca.plugin.request('review.buildState', {
      key: entry.key, compile: force, sourceFile: sourceFile ?? null,
      presence: { focused: document.hasFocus(), visible: document.visibilityState === 'visible' }
    })
    let state = await request()
    if (!state) {
      await prepareReview()
      state = await request()
    }
    if (state?.jump && !closed) jumpToLine(state.jump)
    if (state && !closed && !compileQueued) renderBuild(state)
  } catch (error) {
    feedback.textContent = error.message
    compile.disabled = false
  } finally {
    requestInFlight = false
    if (compileQueued) {
      compileQueued = false
      void updateBuild(true)
    } else if (!closed) {
      pollTimer = setTimeout(updateBuild, 1000)
    }
  }
}

compile.addEventListener('click', () => {
  compile.disabled = true
  feedback.textContent = ''
  showBuildStatus('building')
  buildControls.render('building')
  updateDiagnosisButton()
  void updateBuild(true)
})

openBrowser.addEventListener('click', async () => {
  if (!entry || opening) return
  opening = true
  openBrowser.disabled = true
  try {
    // Prepare the URL ahead of this click so Orca gets the external-open request in its gesture.
    const result = await orca.shell.openExternal(entry.url)
    feedback.textContent = result.opened ? '' : 'Browser opening was cancelled.'
  } catch (error) {
    feedback.textContent = error.message
  } finally {
    opening = false
    openBrowser.disabled = !entry
  }
})

async function chooseRoot(value) {
  root = value
  clearTimeout(discoveryTimer)
  try {
    await prepareReview()
  } catch (error) {
    root = null
    throw error
  }
  $('root-picker').hidden = true
  void updateBuild()
}

$('root-picker').addEventListener('submit', async (event) => {
  event.preventDefault()
  const submit = event.currentTarget.querySelector('button')
  submit.disabled = true
  try {
    await chooseRoot($('root').value)
    feedback.textContent = ''
  } catch (error) {
    feedback.textContent = error.message
  } finally {
    submit.disabled = false
  }
})

window.addEventListener('pagehide', () => {
  closed = true
  clearTimeout(pollTimer)
  clearTimeout(discoveryTimer)
}, { once: true })

const navigation = {
  context: () => entry ? { key: entry.key, sourceFile } : null,
  jump: jumpToLine,
  feedback: (message) => { feedback.textContent = message },
  buildNumber: () => buildNumber
}

async function startEditor() {
  const doc = await orca.document.session({ debounceMs: 100 })
  const themeSlot = new Compartment()
  function theme() {
    const dark = document.documentElement.classList.contains('dark')
    return [
      EditorView.theme({
        '&': { color: 'var(--orca-foreground)', backgroundColor: 'var(--orca-background)' },
        '.cm-gutters': { color: 'var(--orca-muted-foreground)', backgroundColor: 'var(--orca-background)' },
        '.cm-content': { caretColor: 'var(--orca-foreground)' }
      }, { dark }),
      syntaxHighlighting(dark ? oneDarkHighlightStyle : defaultHighlightStyle)
    ]
  }
  const separatorOf = (text) => text.includes('\r\n') ? '\r\n' : '\n'
  const separatorSlot = new Compartment()
  let separator = separatorOf(doc.value)
  let replacing = false
  const view = new EditorView({
    parent: $('editor'),
    state: EditorState.create({
      doc: doc.value,
      extensions: [
        synctexKeymap(() => void showInPdf()), basicSetup, StreamLanguage.define(stex), indentUnit.of('  '), EditorView.lineWrapping,
        separatorSlot.of(EditorState.lineSeparator.of(separator)), themeSlot.of(theme()),
        EditorState.readOnly.of(doc.readOnly), EditorView.editable.of(!doc.readOnly),
        EditorView.contentAttributes.of({ 'aria-label': 'LaTeX source' }),
        latexCompletion({
          request: (version) => entry && orca.plugin.request('complete.index', indexRequest(entry.key, version)),
          scope: () => entry?.key,
          enabled: () => orca.settings.get('completeEnabled'),
          onSettings: (listener) => orca.settings.onDidChange(listener)
        }),
        hoverFeatures({ key: () => entry?.key, file: () => sourceFile }),
        EditorView.contentAttributes.of({ 'aria-label': 'LaTeX source' }), navigationExtensions(navigation),
        latexEditing({ context: () => ({ root, sourceFile }), notify: (message) => { feedback.textContent = message } }),
        EditorView.updateListener.of(({ docChanged, state }) => {
          if (docChanged && !replacing) doc.change(state.sliceDoc())
        })
      ]
    })
  })
  sourceView = view
  startNavigation(view, navigation)
  mountMathSymbols({ button: $('math-symbols'), before: document.querySelector('.editor-row'), getView: () => sourceView })
  orca.on('theme', () => view.dispatch({ effects: themeSlot.reconfigure(theme()) }))
  doc.onReplace((text) => {
    // An accepted proposal can change only line endings. Adopt them, or the next keystroke
    // would write the old endings back over the reviewed file.
    const nextSeparator = separatorOf(text)
    if (nextSeparator !== separator) {
      separator = nextSeparator
      replacing = true
      try {
        view.dispatch({ effects: separatorSlot.reconfigure(EditorState.lineSeparator.of(separator)) })
      } finally {
        replacing = false
      }
    }
    const current = view.state.doc.toString()
    const next = text.replace(/\r\n?/g, '\n')
    if (current === next) return
    const changes = replacementChanges(current, next)
      .map(({ from, to, insert }) => ({ from, to, insert: insert.replaceAll('\n', separator) }))
    replacing = true
    try {
      view.dispatch({ changes })
    } finally {
      replacing = false
    }
  })
  window.addEventListener('pagehide', () => {
    doc.dispose()
    view.destroy()
  }, { once: true })
  return doc
}

async function startToolbar(doc) {
  if (closed || root) return
  const text = doc.value.replace(/\r\n?/g, '\n').replace(/^\uFEFF/, '')
  const prefix = text.slice(0, 8192)
  let project
  for (let attempt = 0; !project; attempt += 1) {
    try {
      project = await orca.plugin.request('review.context', {
        workspaceId: workspaceId ?? null, prefix, complete: prefix.length === text.length
      })
    } catch (error) {
      if (attempt === 3) throw error
      // An editor can mount before Orca finishes focusing the workspace it reopened.
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
  }
  // Without a match or a document this may be another window's workspace: ask afresh next time.
  workspaceId = project.matched || project.roots.length ? project.id : undefined
  checkout = project.checkout
  sourceFile = project.sourceFile
  if (closed || root) return
  if (project.jump) jumpToLine(project.jump)
  if (project.root) {
    await chooseRoot(project.root)
    feedback.textContent = ''
    return
  }
  if (!project.roots.length) {
    feedback.textContent = 'No LaTeX main document was found in this worktree.'
    $('root-picker').hidden = true
  } else {
    feedback.textContent = ''
    const options = JSON.stringify(project.roots)
    if (options !== rootOptions) {
      rootOptions = options
      $('root').replaceChildren(new Option('Select a document', ''), ...project.roots.map((value) => new Option(value, value)))
    }
    $('root-picker').hidden = false
  }
  discoveryTimer = setTimeout(() => void startToolbar(doc).catch(showToolbarError), 2000)
}

function showToolbarError(error) {
  feedback.textContent = error.message
}

void startEditor().then(startToolbar).catch(showToolbarError)
