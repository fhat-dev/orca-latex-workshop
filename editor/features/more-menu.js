// The "More" menu in the LaTeX Review editor's toolbar: the build log, word count, cleaning
// auxiliary files and package documentation, for the document open in this editor.

const number = (value) => Number(value).toLocaleString('en-US')

/** A word count as rows to list, or a message when there is none. */
export function wordCountView(count) {
  if (count.missing) return { message: 'texcount was not found. Install it with your TeX distribution (TeX Live: tlmgr install texcount) or set Extra TeX bin folder.' }
  if (count.error) return { message: count.error }
  return {
    title: count.scope === 'project' ? `${count.file} and its inputs` : count.file,
    items: [
      ['Words', number(count.total)],
      ['Text', number(count.text)],
      ['Headers', number(count.headers)],
      ['Captions and other', number(count.captions)],
      ['Sections', number(count.headerCount)],
      ['Floats', number(count.floats)],
      ['Formulas', `${number(count.inlineMath)} inline, ${number(count.displayMath)} displayed`]
    ],
    notes: (count.errors ?? []).map((note) => 'texcount: ' + note)
  }
}

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (className) node.className = className
  return node
}

/**
 * @param {object} options
 * @param {HTMLElement} options.root  the element holding the menu's button and its popover
 * @param {() => { key: string, sourceFile?: string } | null} options.context  the open document
 * @param {() => void} options.showLog  opens the build log
 */
export function setupMoreMenu({ root, context, showLog }) {
  const part = (name) => root.querySelector(`[data-more="${name}"]`)
  const [button, menu, packages, form, name] = ['button', 'menu', 'packages', 'docs-form', 'docs-name'].map(part)
  const docsToggle = part('docs')
  // Bumped each time the menu opens, so a slow answer from before never shows up in it.
  let opened = 0

  async function request(method, input, options) {
    const document = context()
    if (!document) throw new Error('Choose the main document first.')
    return orca.plugin.request(method, { key: document.key, sourceFile: document.sourceFile ?? null, ...input }, options)
  }

  /** Runs `task` for `control`, showing `pending` and then any error in `output`. */
  async function run(control, output, pending, task) {
    // Not `disabled`, which would drop the focus and with it the Escape key.
    if (control.getAttribute('aria-disabled') === 'true') return
    const visit = opened
    control.setAttribute('aria-disabled', 'true')
    output.textContent = pending
    try {
      const result = await task()
      if (visit === opened) output.replaceChildren(...[result].flat())
    } catch (error) {
      if (visit === opened) output.textContent = error.message
    } finally {
      control.removeAttribute('aria-disabled')
    }
  }

  function countResult(count) {
    const view = wordCountView(count)
    if (view.message) return view.message
    const list = element('dl')
    for (const [label, value] of view.items) list.append(element('dt', label), element('dd', value))
    return [element('p', view.title), list, ...view.notes.map((note) => element('p', note))]
  }

  const openDocs = (control, value) => run(control, part('docs-status'), `Looking for ${value}…`,
    async () => (await request('extras.texdoc', { name: value }, { timeoutMs: 45_000 })).message)

  async function loadPackages() {
    const visit = opened
    packages.replaceChildren(element('li', 'Reading packages…'))
    let rows
    try {
      const result = await request('extras.packages')
      rows = result.packages.map((entry) => {
        const row = element('li')
        const open = element('button')
        open.type = 'button'
        open.title = `Open the documentation of ${entry.name}`
        open.append(element('span', entry.name), element('small', `${entry.file}:${entry.line}`))
        open.addEventListener('click', () => void openDocs(open, entry.name))
        row.append(open)
        return row
      })
      if (!rows.length) rows = [element('li', 'This document loads no packages.')]
    } catch (error) {
      rows = [element('li', error.message)]
    }
    if (visit === opened) packages.replaceChildren(...rows)
  }

  function showDocs(open) {
    part('docs-panel').hidden = !open
    docsToggle.setAttribute('aria-expanded', String(open))
  }

  function show(open) {
    if (open === !menu.hidden) return
    menu.hidden = !open
    button.setAttribute('aria-expanded', String(open))
    if (!open) return
    opened += 1
    for (const output of ['count-status', 'clean-status', 'docs-status']) part(output).replaceChildren()
    showDocs(false)
    part('log').focus()
  }

  button.addEventListener('click', () => show(menu.hidden))
  part('log').addEventListener('click', () => {
    show(false)
    showLog()
  })
  part('count').addEventListener('click', () => void run(part('count'), part('count-status'), 'Counting…',
    async () => countResult(await request('extras.wordCount', {}, { timeoutMs: 120_000 }))))
  part('clean').addEventListener('click', () => void run(part('clean'), part('clean-status'), 'Cleaning…',
    async () => (await request('build.clean')).message))
  docsToggle.addEventListener('click', () => {
    const open = part('docs-panel').hidden
    showDocs(open)
    if (!open) return
    name.focus()
    void loadPackages()
  })
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    const value = name.value.trim()
    if (value) void openDocs(part('docs-open'), value)
  })
  root.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || menu.hidden || event.isComposing) return
    event.preventDefault()
    show(false)
    button.focus()
  })
  const closeOutside = (event) => { if (!root.contains(event.target)) show(false) }
  document.addEventListener('pointerdown', closeOutside)
  document.addEventListener('focusin', closeOutside)
  return { show }
}
