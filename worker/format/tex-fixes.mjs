// Opt-in fixes applied to .tex text on save, outside comments, verbatim text and command
// arguments that hold names or paths:
//   quotes:        "text"   → ``text''
//   inline-math:   $x$      → \(x\)
//   display-math:  $$x$$    → \[x\]
// A paragraph whose quotes or dollar signs do not pair up cleanly is left as it is.

// Environments whose body is verbatim text or code in another language.
const VERBATIM_ENVS = /^(?:verbatim|Verbatim|BVerbatim|LVerbatim|lstlisting|minted|comment|filecontents|alltt|luacode|pycode|pyblock|pyverbatim|pyconsole|pysub|sagesilent|sageblock|sagecommandline|sageexample|tcblisting|tcboutputlisting|asy|asydef|gnuplot|mplibcode|dot2tex|Rcode|juliacode|sverbatim|spverbatim|lstlistingblock)\*?$/

/**
 * Code environments the document defines itself: \lstnewenvironment, \newminted,
 * \DefineVerbatimEnvironment, \newtcblisting and \NewDocumentEnvironment with a b argument.
 * Only definitions in the saved file are seen.
 */
export function definedCodeEnvironments(text) {
  const names = new Set()
  const add = (name) => name?.trim() && names.add(name.trim())
  for (const match of text.matchAll(/\\(?:lstnewenvironment|DefineVerbatimEnvironment|newtcblisting|renewtcblisting|NewTCBListing|RenewTCBListing|DeclareTCBListing|newverbatim)\*?\s*(?:\[[^\]]*\]\s*)?\{([^}]+)\}/g)) add(match[1])
  for (const match of text.matchAll(/\\newminted\s*(?:\[([^\]]*)\])?\s*\{([^}]+)\}/g)) {
    if (match[1]) add(match[1])
    else add(`${match[2].trim()}code`)
  }
  for (const match of text.matchAll(/\\(?:New|Renew|Provide|Declare)DocumentEnvironment\s*\{([^}]+)\}\s*\{([^}]*)\}/g)) {
    if (/(?:^|[\s+!])b/.test(match[2])) add(match[1])
  }
  return names
}
const VERB_COMMANDS = new Set(['verb', 'lstinline', 'mintinline', 'Verb'])
// Commands whose arguments are names, keys or paths, never prose.
const NAME_COMMANDS = new Set([
  'url', 'href', 'path', 'input', 'include', 'includeonly', 'includegraphics', 'subfile', 'import', 'subimport',
  'label', 'ref', 'eqref', 'pageref', 'cref', 'Cref', 'autoref', 'nameref', 'vref',
  'cite', 'citep', 'citet', 'nocite', 'parencite', 'textcite', 'autocite', 'footcite',
  'usepackage', 'RequirePackage', 'documentclass', 'begin', 'end', 'bibliography', 'bibliographystyle',
  'addbibresource', 'newcommand', 'renewcommand', 'providecommand', 'newenvironment', 'renewenvironment',
  'def', 'let', 'DeclareMathOperator', 'hyphenation', 'lstset', 'setmintedinline', 'usetikzlibrary'
])
// Packages that make " an active character (babel shorthands).
const ACTIVE_QUOTES = /\\(?:usepackage|documentclass)\s*\[[^\]]*\b(?:n?german|austrian|naustrian|swissgerman|nswissgerman|dutch|afrikaans|czech|slovak|danish|finnish|icelandic|norsk|nynorsk|swedish|estonian|russian|ukrainian|bulgarian|serbian|slovene|catalan|spanish|portuges|portuguese|brazil|basque|galician|polish|georgian)\b/

/** For each character, true when no fix may touch it. */
export function protectedMask(text) {
  const mask = new Uint8Array(text.length)
  const defined = definedCodeEnvironments(text)
  const isCode = (name) => VERBATIM_ENVS.test(name) || defined.has(name) || defined.has(name.replace(/\*$/, ''))
  const protect = (from, to) => mask.fill(1, from, Math.min(to, text.length))
  const skipGroup = (at, open, close) => {
    let depth = 0
    for (let i = at; i < text.length; i += 1) {
      if (text[i] === '\\') { i += 1; continue }
      if (text[i] === open) depth += 1
      else if (text[i] === close && --depth === 0) return i + 1
    }
    return text.length
  }
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]
    if (char === '%') {
      const end = text.indexOf('\n', i)
      protect(i, end < 0 ? text.length : end)
      i = end < 0 ? text.length : end
      continue
    }
    if (char !== '\\') continue
    const name = /^[A-Za-z]+\*?/.exec(text.slice(i + 1, i + 40))?.[0]
    if (!name) {
      // \$, \", \% and other control symbols.
      protect(i, i + 2)
      i += 1
      continue
    }
    let end = i + 1 + name.length
    const bare = name.replace(/\*$/, '')
    if (bare === 'begin') {
      const env = /^\s*\{([^}]*)\}/.exec(text.slice(end))
      if (env && isCode(env[1])) {
        const close = text.indexOf(`\\end{${env[1]}}`, end)
        end = close < 0 ? text.length : close + `\\end{${env[1]}}`.length
        protect(i, end)
        i = end - 1
        continue
      }
    }
    if (VERB_COMMANDS.has(bare)) {
      let at = end
      while (text[at] === '[' || (bare === 'mintinline' && text[at] === '{')) at = skipGroup(at, text[at], text[at] === '[' ? ']' : '}')
      const delimiter = text[at]
      if (delimiter === '{') end = skipGroup(at, '{', '}')
      else if (delimiter) {
        const close = text.indexOf(delimiter, at + 1)
        end = close < 0 ? text.length : close + 1
      }
      protect(i, end)
      i = end - 1
      continue
    }
    if (NAME_COMMANDS.has(bare)) {
      // Optional arguments, then the first mandatory one (\href's URL, \newcommand's name).
      let at = end
      for (;;) {
        while (/[ \t]/.test(text[at] ?? '')) at += 1
        if (text[at] !== '[') break
        at = skipGroup(at, '[', ']')
      }
      if (text[at] === '{') at = skipGroup(at, '{', '}')
      end = at
    }
    protect(i, end)
    i = end - 1
  }
  return mask
}

/** Paragraph ranges [from, to): text between blank lines. */
function paragraphs(text) {
  const ranges = []
  const pattern = /\r?\n[ \t]*\r?\n/g
  let from = 0
  for (const match of text.matchAll(pattern)) {
    ranges.push([from, match.index])
    from = match.index + match[0].length
  }
  ranges.push([from, text.length])
  return ranges
}

function mathEdits(text, mask, from, to, { inline, display }) {
  const tokens = []
  for (let i = from; i < to; i += 1) {
    if (text[i] !== '$' || mask[i]) continue
    if (text[i + 1] === '$' && !mask[i + 1] && i + 1 < to) {
      tokens.push({ kind: 'D', at: i })
      i += 1
    } else tokens.push({ kind: 'S', at: i })
  }
  const spans = []
  let open = null
  for (const token of tokens) {
    if (!open) open = token
    else if (open.kind === token.kind) {
      spans.push({ kind: token.kind, from: open.at, to: token.at })
      open = null
    } else return [] // $…$$ or $$…$: leave the paragraph alone
  }
  if (open) return []
  const edits = []
  for (const span of spans) {
    if (span.kind === 'S' && inline) edits.push({ at: span.from, length: 1, text: '\\(' }, { at: span.to, length: 1, text: '\\)' })
    if (span.kind === 'D' && display) edits.push({ at: span.from, length: 2, text: '\\[' }, { at: span.to, length: 2, text: '\\]' })
  }
  return { edits, spans }
}

function quoteEdits(text, mask, from, to, spans) {
  const inMath = (i) => spans.some((span) => i > span.from && i < span.to)
  const quotes = []
  for (let i = from; i < to; i += 1) if (text[i] === '"' && !mask[i] && !inMath(i)) quotes.push(i)
  if (quotes.length % 2) return []
  const edits = []
  for (let k = 0; k < quotes.length; k += 2) {
    const open = quotes[k]
    const close = quotes[k + 1]
    const before = open === 0 ? '' : text[open - 1]
    const after = text[close + 1] ?? ''
    if (!/^$|[\s([{~]/.test(before) || /\s/.test(text[open + 1] ?? ' ') ||
        /\s/.test(text[close - 1]) || !/^$|[\s.,;:!?)\]}'\-~]/.test(after)) return []
    edits.push({ at: open, length: 1, text: '``' }, { at: close, length: 1, text: "''" })
  }
  return edits
}

/** Applies the fixes named in `fixes` (a Set of 'quotes', 'inline-math', 'display-math'). */
export function fixTex(text, fixes) {
  const inline = fixes.has('inline-math')
  const display = fixes.has('display-math')
  const quotes = fixes.has('quotes') && !ACTIVE_QUOTES.test(text)
  if (!inline && !display && !quotes) return text
  const mask = protectedMask(text)
  const edits = []
  for (const [from, to] of paragraphs(text)) {
    const math = mathEdits(text, mask, from, to, { inline, display })
    const spans = Array.isArray(math) ? null : math.spans
    if (spans) edits.push(...math.edits)
    // Without a clean reading of the math, quotes inside it cannot be told apart.
    if (quotes && spans) edits.push(...quoteEdits(text, mask, from, to, spans))
  }
  if (!edits.length) return text
  edits.sort((a, b) => b.at - a.at)
  let result = text
  for (const edit of edits) result = result.slice(0, edit.at) + edit.text + result.slice(edit.at + edit.length)
  return result
}

/** Reads the fix names from the `formatTexOnSave` setting. */
export function texFixes(setting = '') {
  return new Set(String(setting).split(/[,\s]+/).map((item) => item.trim().toLowerCase()).filter(Boolean))
}
