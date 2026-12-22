// Math symbols palette for the LaTeX Review editor: a strip of symbols under the toolbar that
// inserts the command at the cursor. `¦` marks where the cursor (or the selected text) goes.

import { textOf } from './editing-commands.js'

export const MATH_SYMBOLS = [
  ['Greek', [
    ['α', '\\alpha'], ['β', '\\beta'], ['γ', '\\gamma'], ['δ', '\\delta'], ['ϵ', '\\epsilon'], ['ε', '\\varepsilon'],
    ['ζ', '\\zeta'], ['η', '\\eta'], ['θ', '\\theta'], ['ϑ', '\\vartheta'], ['ι', '\\iota'], ['κ', '\\kappa'],
    ['λ', '\\lambda'], ['μ', '\\mu'], ['ν', '\\nu'], ['ξ', '\\xi'], ['π', '\\pi'], ['ϖ', '\\varpi'], ['ρ', '\\rho'],
    ['ϱ', '\\varrho'], ['σ', '\\sigma'], ['ς', '\\varsigma'], ['τ', '\\tau'], ['υ', '\\upsilon'], ['ϕ', '\\phi'],
    ['φ', '\\varphi'], ['χ', '\\chi'], ['ψ', '\\psi'], ['ω', '\\omega'], ['Γ', '\\Gamma'], ['Δ', '\\Delta'],
    ['Θ', '\\Theta'], ['Λ', '\\Lambda'], ['Ξ', '\\Xi'], ['Π', '\\Pi'], ['Σ', '\\Sigma'], ['Υ', '\\Upsilon'],
    ['Φ', '\\Phi'], ['Ψ', '\\Psi'], ['Ω', '\\Omega']
  ]],
  ['Structures', [
    ['a⁄b', '\\frac{¦}{}'], ['√', '\\sqrt{¦}'], ['ⁿ√', '\\sqrt[]{¦}'], ['xⁿ', '^{¦}'], ['xₙ', '_{¦}'],
    ['(ⁿₖ)', '\\binom{¦}{}'], ['x̄', '\\bar{¦}'], ['x̂', '\\hat{¦}'], ['x̃', '\\tilde{¦}'], ['x⃗', '\\vec{¦}'],
    ['ẋ', '\\dot{¦}'], ['ẍ', '\\ddot{¦}'], ['‾x', '\\overline{¦}'], ['x̲', '\\underline{¦}'], ['x̂y', '\\widehat{¦}'],
    ['⏞', '\\overbrace{¦}'], ['⏟', '\\underbrace{¦}'], ['𝐱', '\\mathbf{¦}'], ['rm', '\\mathrm{¦}'],
    ['𝒳', '\\mathcal{¦}'], ['𝕏', '\\mathbb{¦}'], ['abc', '\\text{¦}']
  ]],
  ['Relations', [
    ['≤', '\\leq'], ['≥', '\\geq'], ['≠', '\\neq'], ['≈', '\\approx'], ['≡', '\\equiv'], ['∼', '\\sim'],
    ['≃', '\\simeq'], ['≅', '\\cong'], ['∝', '\\propto'], ['≪', '\\ll'], ['≫', '\\gg'], ['⊂', '\\subset'],
    ['⊃', '\\supset'], ['⊆', '\\subseteq'], ['⊇', '\\supseteq'], ['∈', '\\in'], ['∉', '\\notin'], ['∋', '\\ni'],
    ['⊥', '\\perp'], ['∥', '\\parallel'], ['∣', '\\mid'], ['≺', '\\prec'], ['≻', '\\succ'], ['⪯', '\\preceq'],
    ['⪰', '\\succeq'], ['⊢', '\\vdash'], ['⊨', '\\models'], ['≐', '\\doteq']
  ]],
  ['Operators', [
    ['±', '\\pm'], ['∓', '\\mp'], ['×', '\\times'], ['÷', '\\div'], ['·', '\\cdot'], ['∘', '\\circ'], ['∗', '\\ast'],
    ['⋆', '\\star'], ['⊕', '\\oplus'], ['⊖', '\\ominus'], ['⊗', '\\otimes'], ['⊙', '\\odot'], ['∩', '\\cap'],
    ['∪', '\\cup'], ['∧', '\\wedge'], ['∨', '\\vee'], ['∖', '\\setminus'], ['†', '\\dagger'], ['‡', '\\ddagger'],
    ['⊓', '\\sqcap'], ['⊔', '\\sqcup'], ['∑', '\\sum'], ['∏', '\\prod'], ['∐', '\\coprod'], ['∫', '\\int'],
    ['∬', '\\iint'], ['∭', '\\iiint'], ['∮', '\\oint'], ['⋂', '\\bigcap'], ['⋃', '\\bigcup'], ['⨁', '\\bigoplus'],
    ['⨂', '\\bigotimes'], ['⋀', '\\bigwedge'], ['⋁', '\\bigvee'], ['lim', '\\lim'], ['sup', '\\sup'],
    ['inf', '\\inf'], ['max', '\\max'], ['min', '\\min'], ['log', '\\log'], ['exp', '\\exp']
  ]],
  ['Arrows', [
    ['→', '\\to'], ['←', '\\leftarrow'], ['↔', '\\leftrightarrow'], ['⇒', '\\Rightarrow'], ['⇐', '\\Leftarrow'],
    ['⇔', '\\Leftrightarrow'], ['↦', '\\mapsto'], ['⟶', '\\longrightarrow'], ['⟹', '\\Longrightarrow'],
    ['⟺', '\\iff'], ['↑', '\\uparrow'], ['↓', '\\downarrow'], ['⇑', '\\Uparrow'], ['⇓', '\\Downarrow'],
    ['↗', '\\nearrow'], ['↘', '\\searrow'], ['↪', '\\hookrightarrow'], ['↠', '\\twoheadrightarrow'],
    ['⇀', '\\rightharpoonup']
  ]],
  ['Delimiters', [
    ['( )', '\\left( ¦ \\right)'], ['[ ]', '\\left[ ¦ \\right]'], ['{ }', '\\left\\{ ¦ \\right\\}'],
    ['⟨ ⟩', '\\langle ¦ \\rangle'], ['⌈ ⌉', '\\lceil ¦ \\rceil'], ['⌊ ⌋', '\\lfloor ¦ \\rfloor'],
    ['| |', '\\lvert ¦ \\rvert'], ['‖ ‖', '\\lVert ¦ \\rVert'], ['{', '\\{'], ['}', '\\}']
  ]],
  ['Misc', [
    ['∀', '\\forall'], ['∃', '\\exists'], ['∄', '\\nexists'], ['¬', '\\neg'], ['∅', '\\emptyset'], ['∞', '\\infty'],
    ['∂', '\\partial'], ['∇', '\\nabla'], ['ℵ', '\\aleph'], ['ℏ', '\\hbar'], ['ℓ', '\\ell'], ['ℜ', '\\Re'],
    ['ℑ', '\\Im'], ['℘', '\\wp'], ['′', '\\prime'], ['…', '\\ldots'], ['⋯', '\\cdots'], ['⋮', '\\vdots'],
    ['⋱', '\\ddots'], ['∠', '\\angle'], ['△', '\\triangle'], ['⊤', '\\top'], ['♯', '\\sharp'], ['♭', '\\flat'],
    ['∴', '\\therefore'], ['∵', '\\because'], ['ℕ', '\\mathbb{N}'], ['ℤ', '\\mathbb{Z}'], ['ℚ', '\\mathbb{Q}'],
    ['ℝ', '\\mathbb{R}'], ['ℂ', '\\mathbb{C}']
  ]]
]

/**
 * The text to insert for a command and where the cursor ends, relative to the insertion start.
 * Selected text goes where the template has `¦`. A command ending in a letter gets a space when
 * a letter follows, so `\alpha` before `x` doesn't become `\alphax`.
 */
export function insertionFor(command, { selected = '', next = '' } = {}) {
  const marker = command.indexOf('¦')
  if (marker === -1) {
    const text = /[A-Za-z]$/.test(command) && /^[A-Za-z]/.test(next) ? command + ' ' : command
    return { text, cursor: text.length }
  }
  // `selected` has one character per line break, as editor offsets do.
  const text = command.slice(0, marker) + selected + command.slice(marker + 1)
  return { text, cursor: marker + selected.length }
}

/** The transaction that inserts `command` at the main selection of `state`. */
export function symbolInsertion(state, command) {
  const { from, to } = state.selection.main
  const { text, cursor } = insertionFor(command, {
    selected: state.doc.sliceString(from, to),
    next: state.sliceDoc(to, to + 1)
  })
  return { changes: { from, to, insert: textOf(state, text) }, selection: { anchor: from + cursor }, scrollIntoView: true }
}

/** Shows the palette under the toolbar when `button` is pressed; `getView()` is the editor. */
export function mountMathSymbols({ button, before, getView }) {
  const panel = document.createElement('section')
  panel.id = 'math-symbols-panel'
  panel.className = 'math-symbols'
  panel.hidden = true
  panel.setAttribute('aria-label', 'Math symbols')
  const filter = document.createElement('input')
  filter.type = 'search'
  filter.placeholder = 'Filter, e.g. alpha or arrow'
  filter.setAttribute('aria-label', 'Filter math symbols')
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'math-symbols-close'
  close.textContent = 'Close'
  const heading = document.createElement('div')
  heading.className = 'math-symbols-heading'
  heading.append(filter, close)
  const groups = MATH_SYMBOLS.map(([name, symbols]) => {
    const group = document.createElement('div')
    group.className = 'math-symbols-group'
    const title = document.createElement('h3')
    title.textContent = name
    const grid = document.createElement('div')
    grid.className = 'math-symbols-grid'
    grid.setAttribute('role', 'group')
    grid.setAttribute('aria-label', name)
    const buttons = symbols.map(([glyph, command]) => {
      const symbol = document.createElement('button')
      symbol.type = 'button'
      symbol.textContent = glyph
      const plain = command.replace('¦', '…')
      symbol.title = plain
      symbol.setAttribute('aria-label', plain)
      symbol.dataset.search = `${name} ${command}`.toLowerCase()
      symbol.addEventListener('click', () => insert(command))
      grid.append(symbol)
      return symbol
    })
    group.append(title, grid)
    return { group, buttons }
  })
  panel.append(heading, ...groups.map(({ group }) => group))
  before.before(panel)

  function insert(command) {
    const view = getView()
    if (!view || view.state.readOnly) return
    view.dispatch(symbolInsertion(view.state, command))
    view.focus()
  }

  function show(open) {
    panel.hidden = !open
    button.setAttribute('aria-expanded', String(open))
    if (open) filter.focus()
  }

  filter.addEventListener('input', () => {
    const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean)
    for (const { group, buttons } of groups) {
      let visible = 0
      for (const symbol of buttons) {
        const match = words.every((word) => symbol.dataset.search.includes(word))
        symbol.hidden = !match
        if (match) visible += 1
      }
      group.hidden = visible === 0
    }
  })
  panel.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !event.isComposing) {
      event.preventDefault()
      show(false)
      button.focus()
    }
  })
  // Inserting a symbol moves the focus to the editor. Escape closes the palette from there too,
  // unless the editor used it, for example to close its completion list.
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || panel.hidden || event.defaultPrevented || event.isComposing || event.target.closest?.('dialog')) return
    event.preventDefault()
    show(false)
  })
  close.addEventListener('click', () => {
    show(false)
    button.focus()
  })
  if (getView()?.state.readOnly) button.disabled = true
  button.setAttribute('aria-expanded', 'false')
  button.setAttribute('aria-controls', panel.id)
  button.addEventListener('click', () => show(panel.hidden))
  return { show }
}
