// LaTeX structure scanning for the LaTeX Review editor: fold ranges, enclosing ranges for
// expand selection, and the command token under the cursor for go to definition.
// Pure functions without CodeMirror, so tests can run them in Node.

export const SECTION_LEVELS = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5, subparagraph: 6 }
const VERBATIM = new Set(['verbatim', 'verbatim*', 'Verbatim', 'Verbatim*', 'lstlisting', 'minted', 'comment'])
const HEADING = /^\s*\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\s*[[{]/
const BEGIN_END = /\\(begin|end)\s*\{([^{}]+)\}/g
const REGION_START = /^\s*%\s*#?region\b/
const REGION_END = /^\s*%\s*#?endregion\b/

/** Offset where the comment on `line` starts (an unescaped %), or the line length. */
export function commentStart(line) {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') i++
    else if (line[i] === '%') return i
  }
  return line.length
}

// \verb|…| and \url{…}-style arguments are literal text: blank them, keeping their length.
function blankLiteral(code) {
  return code
    .replace(/(\\verb\*?)([^A-Za-z\s*])(.*?)\2/g, (whole, command, delimiter, body) => command + delimiter + ' '.repeat(body.length) + delimiter)
    .replace(/(\\(?:url|path|nolinkurl|href)\s*\{)([^{}]*)\}/g, (whole, start, body) => start + ' '.repeat(body.length) + '}')
}

/** Each line with its comment removed, and verbatim bodies and literal arguments blanked. */
function codeLines(lines) {
  let verbatim = null
  return lines.map((line) => {
    if (verbatim) {
      const end = line.indexOf(`\\end{${verbatim}}`)
      if (end < 0) return ''
      verbatim = null
      return ' '.repeat(end) + line.slice(end, commentStart(line))
    }
    const code = blankLiteral(line.slice(0, commentStart(line)))
    for (const match of code.matchAll(/\\begin\s*\{([^{}]+)\}/g)) {
      if (VERBATIM.has(match[1]) && !code.includes(`\\end{${match[1]}}`, match.index)) {
        verbatim = match[1]
        return code.slice(0, match.index + match[0].length)
      }
    }
    return code
  })
}

/**
 * Fold ranges by line: Map of 1-based start line → 1-based last line to hide (inclusive).
 * Sections fold to the line before the next heading of the same or a higher level (or
 * \end{document}); environments and %region blocks fold up to the line before their end.
 */
export function foldRanges(text) {
  const lines = text.split(/\r\n?|\n/)
  const code = codeLines(lines)
  const ranges = new Map()
  const add = (start, end) => {
    while (end > start && !lines[end - 1].trim()) end--
    if (end > start && end > (ranges.get(start) ?? 0)) ranges.set(start, end)
  }
  const headings = []
  const environments = []
  const regions = []
  let documentEnd = lines.length
  code.forEach((line, index) => {
    const number = index + 1
    const heading = HEADING.exec(line)
    if (heading) {
      const level = SECTION_LEVELS[heading[1]]
      while (headings.length && headings.at(-1).level >= level) add(headings.pop().line, number - 1)
      headings.push({ level, line: number })
    }
    for (const match of line.matchAll(BEGIN_END)) {
      const name = match[2].trim()
      if (match[1] === 'begin') {
        environments.push({ name, line: number })
      } else {
        const at = environments.findLastIndex((item) => item.name === name)
        if (at < 0) continue
        const [open] = environments.splice(at)
        add(open.line, number - 1)
        // A heading inside the environment ends with it.
        while (headings.length && headings.at(-1).line > open.line) add(headings.pop().line, number - 1)
        if (name === 'document') {
          documentEnd = number - 1
          while (headings.length) add(headings.pop().line, documentEnd)
        }
      }
    }
    if (REGION_START.test(lines[index])) regions.push(number)
    else if (REGION_END.test(lines[index]) && regions.length) add(regions.pop(), number - 1)
  })
  while (headings.length) add(headings.pop().line, documentEnd)
  return ranges
}

/**
 * Every structural range in `text`, as [from, to] offsets: words and command names, brace and
 * bracket groups (inside and with delimiters), inline and display math (inside and whole),
 * environments (body and whole), sections, and the whole text.
 */
export function structureRanges(text) {
  const ranges = [[0, text.length]]
  const lines = text.split('\n')
  // Same length as `text`, so offsets match: comments and verbatim bodies become spaces.
  const code = codeLines(lines).map((line, index) => line.padEnd(lines[index].length)).join('\n')
  const groups = []
  const environments = []
  let math = null
  // Where the last command name or argument ended: a '[' right after it opens an optional
  // argument; any other '[' (such as in $[0,1)$) is plain text.
  let argEnd = -1
  const headings = []
  const push = (from, to) => { if (to > from) ranges.push([from, to]) }
  for (let i = 0; i < code.length; i++) {
    const char = code[i]
    if (char === '\\') {
      const name = /^\\([A-Za-z@]+\*?|.)/.exec(code.slice(i, i + 64))
      if (!name) continue
      const token = name[1]
      if (token === '(' || token === '[') {
        math = { close: token === '(' ? ')' : ']', from: i }
      } else if ((token === ')' || token === ']') && math?.close === token) {
        push(math.from + 2, i)
        push(math.from, i + 2)
        math = null
      } else if (token === 'begin' || token === 'end') {
        const env = /^\s*\{([^{}]+)\}/.exec(code.slice(i + 1 + token.length, i + 200))
        if (env) {
          const after = i + 1 + token.length + env[0].length
          if (token === 'begin') environments.push({ name: env[1].trim(), from: i, body: after })
          else {
            const at = environments.findLastIndex((item) => item.name === env[1].trim())
            if (at >= 0) {
              const [open] = environments.splice(at)
              for (const heading of headings) if (heading.from > open.from) heading.to ??= i
              let bodyFrom = open.body
              let bodyTo = i
              while (bodyFrom < bodyTo && /\s/.test(text[bodyFrom])) bodyFrom++
              while (bodyTo > bodyFrom && /\s/.test(text[bodyTo - 1])) bodyTo--
              push(bodyFrom, bodyTo)
              push(open.from, after)
            }
          }
        }
      } else if (token in SECTION_LEVELS || token.replace(/\*$/, '') in SECTION_LEVELS) {
        headings.push({ level: SECTION_LEVELS[token.replace(/\*$/, '')], from: i })
      }
      if (/^[A-Za-z@]/.test(token)) push(i, i + 1 + token.replace(/\*$/, '').length)
      if (/^[A-Za-z@\\]/.test(token)) argEnd = i + name[0].length
      i += name[0].length - 1
    } else if (char === '{') {
      groups.push({ char, from: i })
    } else if (char === '[') {
      let before = i - 1
      while (before >= 0 && (code[before] === ' ' || code[before] === '\t')) before--
      if (before + 1 === argEnd) groups.push({ char, from: i })
    } else if (char === '}' || char === ']') {
      // A '}' closes its '{' and drops unclosed '[' inside it; a ']' closes only a '[' on top.
      const at = char === '}' ? groups.findLastIndex((item) => item.char === '{') : groups.at(-1)?.char === '[' ? groups.length - 1 : -1
      if (at < 0) continue
      const [group] = groups.splice(at)
      push(group.from + 1, i)
      push(group.from, i + 1)
      argEnd = i + 1
    } else if (char === '\n' && /^[ \t]*(?:\n|$)/.test(code.slice(i + 1, i + 200))) {
      // Math cannot cross a paragraph break: forget an unbalanced $ there.
      math = null
    } else if (char === '$') {
      const display = code[i + 1] === '$'
      const width = display ? 2 : 1
      if (math?.close === (display ? '$$' : '$')) {
        push(math.from + width, i)
        push(math.from, i + width)
        math = null
      } else if (!math) {
        math = { close: display ? '$$' : '$', from: i }
      }
      i += width - 1
    } else if (/[A-Za-z0-9]/.test(char) && (i === 0 || !/[A-Za-z0-9\\]/.test(code[i - 1]))) {
      let end = i
      while (end < code.length && /[A-Za-z0-9'-]/.test(code[end])) end++
      push(i, end)
    }
  }
  // Sections run to the next heading of the same or a higher level, or \end{document}.
  const documentEnd = code.search(/\\end\s*\{document\}/)
  headings.forEach((heading, index) => {
    const next = headings.slice(index + 1).find((item) => item.level <= heading.level)
    let to = next ? next.from : documentEnd >= 0 && documentEnd > heading.from ? documentEnd : text.length
    if (heading.to !== undefined) to = Math.min(to, heading.to)
    while (to > heading.from && /\s/.test(text[to - 1])) to--
    push(heading.from, to)
  })
  return ranges
}

/** The smallest structural range that strictly contains [from, to], or null. */
export function expandRange(text, from, to) {
  let best = null
  for (const [start, end] of structureRanges(text)) {
    if (start <= from && end >= to && (start < from || end > to)) {
      if (!best || end - start < best[1] - best[0]) best = [start, end]
    }
  }
  return best
}

const REF = /^(?:[cC]ref|[cC]pageref|labelcref|labelcpageref|ref|eqref|pageref|autoref|[Aa]utoref|nameref|[vV]ref|[vV]pageref|fullref|[cC](?:page)?refrange|v(?:page)?refrange)$/
const CITE = /cite|^bibentry$/i
// Commands named like citations whose arguments are styles, code or text.
const NOT_CITE = /style$|^citetext$|^(?:declare|atevery|atnext|new|renew|provide)/i
const INPUT = /^(?:input|include|subfile|InputIfFileExists|includeonly)$/
const IMPORT = /^(?:sub)?(?:import|inputfrom|includefrom)$/

/**
 * The navigable token at `offset` in `text`: `{ kind, name, dir?, command }`, where kind is
 * 'ref', 'cite', 'input', 'graphics' or 'macro'. Arguments must be on one line.
 */
export function tokenAt(text, offset) {
  const lineFrom = text.lastIndexOf('\n', offset - 1) + 1
  let lineTo = text.indexOf('\n', offset)
  if (lineTo < 0) lineTo = text.length
  const line = text.slice(lineFrom, lineTo)
  const column = offset - lineFrom
  if (column > commentStart(line)) return null
  let linkLabel = null
  for (const match of line.matchAll(/\\([A-Za-z@]+)\*?/g)) {
    const command = match[1]
    const nameFrom = match.index
    const nameTo = match.index + match[0].length
    const args = []
    let cursor = nameTo
    for (;;) {
      while (line[cursor] === ' ') cursor++
      const open = line[cursor]
      if (open !== '{' && open !== '[') break
      const close = open === '{' ? '}' : ']'
      let depth = 0
      let end = -1
      for (let i = cursor; i < line.length; i++) {
        if (line[i] === '\\') { i++; continue }
        if (line[i] === open) depth++
        else if (line[i] === close && --depth === 0) { end = i; break }
      }
      if (end < 0) break
      args.push({ optional: open === '[', from: cursor + 1, to: end, value: line.slice(cursor + 1, end) })
      cursor = end + 1
    }
    const required = args.filter((arg) => !arg.optional)
    const onName = column >= nameFrom && column <= nameTo
    const covers = (arg) => arg && column >= arg.from && column <= arg.to
    const inArg = required.find(covers)
    if (command === 'hyperref' && args[0]?.optional && args[0].value.trim()) {
      // \hyperref[label]{text}: every part leads to the label, but a command in the text goes first.
      const link = { kind: 'ref', name: args[0].value.trim(), command }
      if (onName || covers(args[0])) return link
      if (covers(args[1])) linkLabel = link
      continue
    }
    if (!onName && !inArg) continue
    const keyAt = (arg) => {
      if (!arg) return null
      let start = 0
      const parts = arg.value.split(',').map((part) => {
        const item = { value: part.trim(), from: arg.from + start, to: arg.from + start + part.length }
        start += part.length + 1
        return item
      })
      const hit = onName ? parts[0] : parts.find((part) => column >= part.from && column <= part.to)
      return hit?.value || null
    }
    const isRef = REF.test(command)
    if (isRef || (CITE.test(command) && !NOT_CITE.test(command))) {
      const name = keyAt(onName ? required[0] : inArg)
      if (name === '*') return null
      return name ? { kind: isRef ? 'ref' : 'cite', name, command } : null
    }
    if (INPUT.test(command)) {
      const argument = onName ? required[0] : inArg
      const name = command === 'includeonly' ? keyAt(argument) : argument?.value.trim()
      return name ? { kind: 'input', name, command } : null
    }
    if (IMPORT.test(command)) {
      if (required.length < 2) return null
      return { kind: 'input', name: required[1].value.trim(), dir: required[0].value.trim(), command }
    }
    if (command === 'includegraphics') {
      const name = required[0]?.value.trim()
      return name ? { kind: 'graphics', name, command } : null
    }
    if (onName) return { kind: 'macro', name: command, command }
  }
  return linkLabel
}
