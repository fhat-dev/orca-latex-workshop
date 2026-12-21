// LaTeX structure scanner for the LaTeX Review editor. Pure text in, plain objects out: no
// CodeMirror, so other editor features and node tests can use it directly.
//
// It is a lexer, not a parser: it skips comments, escaped characters, `\verb` and the bodies of
// verbatim-like environments, then reports environment delimiters, display math, braces, dollar
// signs and command names with their offsets.

export const VERBATIM = new Set([
  'verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'BVerbatim', 'LVerbatim', 'lstlisting',
  'minted', 'comment', 'alltt', 'filecontents', 'filecontents*'
])

export const MATH_ENVIRONMENTS = new Set([
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*', 'flalign', 'flalign*',
  'gather', 'gather*', 'multline', 'multline*', 'eqnarray', 'eqnarray*', 'displaymath', 'math',
  'dmath', 'dmath*'
])

// Commands whose braced argument is text even inside math.
const TEXT_IN_MATH = new Set([
  'text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'textsl', 'textsc', 'textnormal',
  'textup', 'emph', 'mbox', 'hbox', 'intertext', 'shortintertext'
])

export const SECTION_LEVELS = ['part', 'chapter', 'section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph']

const isLetter = (code) => (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 64

/**
 * Tokens of `text` up to offset `limit`. Each token is `{ type, from, to }` plus:
 * - `begin`/`end`: `name`, `nameFrom`, `nameTo` (the name between the braces)
 * - `cmd`: `name` (letters only, `*` not included)
 * - `displayOpen` (`\[`), `displayClose` (`\]`), `inlineOpen` (`\(`), `inlineClose` (`\)`)
 * - `dollar` (`$`), `dollars` (`$$`), `lbrace`, `rbrace`
 */
export function lexLatex(text, limit = text.length) {
  const tokens = []
  const end = Math.min(limit, text.length)
  let i = 0
  while (i < end) {
    const ch = text.charCodeAt(i)
    if (ch === 37) { // %
      const newline = text.indexOf('\n', i)
      i = newline === -1 ? text.length : newline
      continue
    }
    if (ch === 123) { tokens.push({ type: 'lbrace', from: i, to: i + 1 }); i += 1; continue }
    if (ch === 125) { tokens.push({ type: 'rbrace', from: i, to: i + 1 }); i += 1; continue }
    if (ch === 36) { // $
      if (text.charCodeAt(i + 1) === 36) {
        tokens.push({ type: 'dollars', from: i, to: i + 2 })
        i += 2
      } else {
        tokens.push({ type: 'dollar', from: i, to: i + 1 })
        i += 1
      }
      continue
    }
    if (ch !== 92) { i += 1; continue } // not a backslash
    const next = text[i + 1]
    if (next === undefined) break
    const symbol = { '[': 'displayOpen', ']': 'displayClose', '(': 'inlineOpen', ')': 'inlineClose' }[next]
    if (symbol) {
      tokens.push({ type: symbol, from: i, to: i + 2 })
      i += 2
      continue
    }
    if (!isLetter(text.charCodeAt(i + 1))) { i += 2; continue } // \\, \%, \{, \$ ...
    let j = i + 1
    while (j < text.length && isLetter(text.charCodeAt(j))) j += 1
    const name = text.slice(i + 1, j)
    if (name === 'verb') {
      let k = j
      if (text[k] === '*') k += 1
      const delimiter = text[k]
      if (delimiter && !/[\s\w]/.test(delimiter)) {
        const close = text.indexOf(delimiter, k + 1)
        const newline = text.indexOf('\n', k + 1)
        if (close !== -1 && (newline === -1 || close < newline)) {
          i = close + 1
          continue
        }
      }
      i = j
      continue
    }
    if (name === 'begin' || name === 'end') {
      let k = j
      while (text[k] === ' ' || text[k] === '\t') k += 1
      if (text[k] === '{') {
        const close = text.indexOf('}', k + 1)
        const envName = close === -1 ? '' : text.slice(k + 1, close)
        if (close !== -1 && /^[A-Za-z@*]+$/.test(envName)) {
          tokens.push({ type: name, name: envName, from: i, to: close + 1, nameFrom: k + 1, nameTo: close })
          i = close + 1
          if (name === 'begin' && VERBATIM.has(envName)) {
            const closing = text.indexOf(`\\end{${envName}}`, i)
            if (closing === -1) return tokens.filter((token) => token.from < end)
            const nameFrom = closing + 5
            const nameTo = nameFrom + envName.length
            tokens.push({ type: 'end', name: envName, from: closing, to: nameTo + 1, nameFrom, nameTo })
            i = nameTo + 1
          }
          continue
        }
      }
    }
    tokens.push({ type: 'cmd', name, from: i, to: j })
    i = j
  }
  return tokens.filter((token) => token.from < end)
}

/**
 * Environment and `\[ \]` pairs: `{ kind: 'env'|'display', name, open, close }` where `open` and
 * `close` are tokens and `close` is null for an unclosed `\begin`. Sorted by `open.from`. An `\end`
 * without a matching open `\begin` is ignored; one that skips inner unclosed environments closes
 * them as unclosed.
 */
export function pairEnvironments(text) {
  const pairs = []
  const stack = []
  for (const token of lexLatex(text)) {
    if (token.type === 'begin' || token.type === 'displayOpen') {
      const pair = { kind: token.type === 'begin' ? 'env' : 'display', name: token.name ?? null, open: token, close: null }
      pairs.push(pair)
      stack.push(pair)
    } else if (token.type === 'end' || token.type === 'displayClose') {
      const kind = token.type === 'end' ? 'env' : 'display'
      let index = stack.length - 1
      while (index >= 0 && !(stack[index].kind === kind && stack[index].name === (token.name ?? null))) index -= 1
      if (index < 0) continue
      stack[index].close = token
      stack.length = index
    }
  }
  return pairs
}

/** Pairs whose whole extent (from `\begin` to the end of `\end`, or to the end for unclosed ones) contains `pos`, outermost first. */
export function enclosingPairs(pairs, pos, { inclusive = true } = {}) {
  return pairs.filter(({ open, close }) => {
    const to = close ? close.to : Infinity
    return inclusive ? open.from <= pos && pos <= to : open.from < pos && pos < to
  })
}

/** Whether offset `pos` is in math mode. */
export function mathModeAt(text, pos) {
  const stack = [{ math: false }]
  const top = () => stack[stack.length - 1]
  const tokens = lexLatex(text, pos)
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token.to > pos) break
    const current = top()
    switch (token.type) {
      case 'dollar':
      case 'dollars':
      case 'inlineOpen':
      case 'displayOpen': {
        const closer = { dollar: 'dollar', dollars: 'dollars', inlineOpen: 'inlineClose', displayOpen: 'displayClose' }[token.type]
        if (current.closer === token.type && (token.type === 'dollar' || token.type === 'dollars')) stack.pop()
        else if (!current.math) stack.push({ math: true, closer })
        break
      }
      case 'inlineClose':
      case 'displayClose':
        if (current.closer === token.type) stack.pop()
        break
      case 'begin':
        if (MATH_ENVIRONMENTS.has(token.name)) stack.push({ math: true, closer: 'end', name: token.name })
        break
      case 'end':
        if (current.closer === 'end' && current.name === token.name) stack.pop()
        break
      case 'cmd': {
        const following = tokens[index + 1]
        if (current.math && TEXT_IN_MATH.has(token.name) && following?.type === 'lbrace' &&
            /^\s*$/.test(text.slice(token.to, following.from))) {
          stack.push({ math: false, closer: 'rbrace' })
          index += 1
        }
        break
      }
      case 'lbrace':
        stack.push({ math: current.math, closer: 'rbrace' })
        break
      case 'rbrace':
        if (current.closer === 'rbrace') stack.pop()
        break
    }
  }
  return top().math
}

/** Sectioning commands: `{ level, name, star, from, to }`, `level` 0 for `\part` to 6 for `\subparagraph`. */
const DEFINITIONS = new Set(['renewcommand', 'newcommand', 'providecommand', 'let', 'def', 'gdef', 'edef', 'xdef', 'DeclareRobustCommand', 'RenewDocumentCommand', 'NewDocumentCommand', 'ProvideDocumentCommand'])

export function sectionHeadings(text) {
  const tokens = lexLatex(text)
  return tokens.flatMap((token, index) => {
    if (token.type !== 'cmd') return []
    const level = SECTION_LEVELS.indexOf(token.name)
    if (level === -1) return []
    // `\renewcommand{\section}`, `\let\section`, `{\section}`: a definition, not a heading.
    const previous = tokens[index - 1]
    const following = tokens[index + 1]
    if (previous?.type === 'lbrace' && following?.type === 'rbrace' &&
        !text.slice(previous.to, token.from).trim() && !text.slice(token.to, following.from).trim()) return []
    if (previous?.type === 'cmd' && DEFINITIONS.has(previous.name) && !text.slice(previous.to, token.from).trim()) return []
    return [{ level, name: token.name, star: text[token.to] === '*', from: token.from, to: token.to }]
  })
}

/** The `\end{document}` offset, or null. */
export function documentEnd(text) {
  return lexLatex(text).find((token) => token.type === 'end' && token.name === 'document')?.from ?? null
}
