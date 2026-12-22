// Opt-in fixes applied to .tex text on save:
//   quotes:        "text"   → ``text''
//   inline-math:   $x$      → \(x\)
//   display-math:  $$x$$    → \[x\]
// Only running prose is edited: the document body, known text environments and the arguments of
// known prose commands. Options, other commands' arguments, other environments and comments are
// skipped, a paragraph with anything unclear in it is left as it is, and so is a whole file whose
// groups do not balance or whose project gives characters another meaning.

const words = (text) => new Set(text.split(/\s+/).filter(Boolean))

const PROSE_ENVS = words(`abstract itemize enumerate description quote quotation center flushleft
  flushright figure figure* table table* minipage frame block columns column multicols titlepage
  appendices thebibliography proof theorem lemma corollary proposition definition remark`)
// Environments whose body is verbatim text: the first \end{…} closes them, whatever it follows.
const VERBATIM_ENVS = /^(?:verbatim|[BL]?Verbatim|SaveVerbatim|lstlisting|minted|comment|filecontents|alltt|luacode|tcblisting|s?verbatim|spverbatim)\*?$/

// Commands whose first argument is prose, and those with a name or address before it.
const HEADINGS = words('part chapter section subsection subsubsection paragraph subparagraph')
const PROSE_COMMANDS = words(`emph textbf textit textrm textsf textsl textsc textup textmd textnormal
  underline footnote footnotetext caption ${[...HEADINGS].join(' ')}`)
const SECOND_PROSE = words('href textcolor')
// Commands without arguments (except \item's option), so what follows them is prose.
const NO_ARGUMENTS = words(`item par noindent indent newline centering raggedright raggedleft tiny
  scriptsize footnotesize small normalsize large Large LARGE huge Huge bfseries mdseries itshape
  slshape scshape upshape rmfamily sffamily normalfont em bf it sl sc rm sf LaTeX TeX LaTeXe ldots
  dots textellipsis quad qquad smallskip medskip bigskip hfill newpage clearpage maketitle
  tableofcontents`)
// Fonts where `` and '' print as they are typed.
const MONOSPACE = words('tt ttfamily fontfamily fontspec usefont')
const URL_COMMANDS = words('url href nolinkurl path')
const VERB_COMMANDS = words('verb Verb lstinline mint mintinline')
const DEFINITIONS = words('def gdef edef xdef')
const MACRO_DEFINITIONS = words(`newcommand renewcommand providecommand DeclareRobustCommand
  NewDocumentCommand RenewDocumentCommand ProvideDocumentCommand DeclareDocumentCommand`)
// Picture code outside a picture environment: the file is \input into one.
const PICTURE_COMMANDS = /^(?:draw|node|fill|filldraw|shade|clip|coordinate|matrix|foreach|arrow|ar|addplot|addlegendentry|pgf(?:path|usepath|text)[A-Za-z]*)$/

// Classes and packages that make | or another character a short \verb.
const SHORT_VERB_FILES = words('ltxdoc l3doc ltxguide ltnews doc doctools ltugboat ltugproc shortvrb')
const SHORT_VERB = /\\(?:MakeShortVerb|MakeSpecialShortVerb|DefineShortVerb|lstMakeShortInline|MakeShortInline)\b/
// Any category code change except the usual one for @.
const CATCODE = /\\catcode(?!\s{0,9}(?:`\\?@|64\b))/
// \( or \[ with a meaning of its own, and macros that open or close math, such as \def\be{$$}.
const OWN_MATH = /\\(?:def|let|(?:re|provide)?newcommand\*?|renewcommand\*?|DeclareRobustCommand\*?)\s{0,9}\{?\\[()[\]]|(?:^|[^<>])\{\s{0,9}\$\$?\s{0,9}\}/
const SPLIT_MATH = /\\(?:def|gdef|(?:re)?newcommand\*?|renewcommand\*?)\s{0,9}\{?\\[A-Za-z]+\}?\{([^{}]{0,200})\}/g
const NEW_ENVIRONMENT = /\\(?:lstnewenvironment|DefineVerbatimEnvironment|(?:re)?newtcblisting|(?:New|Renew|Declare|Provide)TCBListing|newverbatim|(?:re)?newenvironment|(?:re)?newtcolorbox|(?:New|Renew|Provide|Declare)DocumentEnvironment|specialcomment|excludecomment|includecomment|NewEnviron|RenewEnviron)\*?\s{0,99}(?:\[[^\]]{0,999}\]\s{0,99})?\{([^{}]{1,99})\}/g
const NEW_THEOREM = /\\(?:newtheorem\*?|declaretheorem\s{0,9}(?:\[[^\]]{0,999}\])?)\s{0,9}\{([^{}]{1,99})\}/g
const DEFINED_COMMAND = /\\(?:[gex]?def|let|(?:re)?newcommand|renewcommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)DocumentCommand)\*?\s{0,9}\{?\s{0,9}\\([A-Za-z]+)/g
const MONOSPACE_COMMAND = /\\(?:newfontfamily|newfontface|(?:[gex]?def|(?:re)?newcommand\*?|renewcommand\*?|DeclareRobustCommand\*?)(?=[^\n]{0,300}(?:\\tt(?:family)?\b|\\fontfamily\b|\\fontspec\b|\\ttdefault\b)))\s{0,9}\{?\s{0,9}\\([A-Za-z]+)/g
const VERB_COMMAND = /\\(?:(?:Rec|C)ustomVerbatimCommand\s{0,9}\{?\\([A-Za-z]+)|newmintinline\s{0,9}(?:\[([A-Za-z]+)\]|\{([A-Za-z]+)\})|(?:New|Renew|Provide|Declare)(?:Document|TotalTCBox|TCBox)[A-Za-z]*\s{0,9}\{?\s{0,9}\\([A-Za-z]+)\s{0,9}\}?\s{0,9}(?:\[[^\]]{0,99}\]\s{0,9})?\{[^{}]{0,99}v)/g
const LOADS = /\\(?:usepackage|RequirePackage|documentclass|LoadClass)(?:WithOptions)?\s{0,99}(?:\[([^\]]{0,4000})\]\s{0,99})?\{([^{}]{0,4000})\}/g

// Languages known to leave " and ` alone in babel and polyglossia. German, Dutch, the Slavic and
// Nordic languages, Spanish, Italian, Latin, Hungarian and others make them shorthands.
const PLAIN_LANGUAGES = words(`english american british usenglish ukenglish canadian australian
  newzealand french francais frenchb acadian canadien`)
const SHORTHAND_LANGUAGES = /\b(?:n?german\w*|n?austrian|n?swissgerman|dutch|afrikaans|czech|slovak|danish|finnish|icelandic|norsk|nynorsk|norwegian|swedish|estonian|russian|ukrainian|bulgarian|serbianc?|macedonian|belarusian|slovene|slovenian|croatian|catalan|spanish|portuges|portuguese|brazil|brazilian|basque|galician|polish|[ul]?sorbian|georgian|italian|latin|hungarian|magyar|esperanto|turkish|greek|welsh|mongolian)\b/i
const LANGUAGE_COMMANDS = /\\(?:setmainlanguage|setdefaultlanguage|setotherlanguages?|selectlanguage|foreignlanguage|babelprovide|begin\s{0,9}\{(?:otherlanguage\*?|hyphenrules)\})\s{0,9}(?:\[[^\]]{0,999}\]\s{0,9})?\{([^{}]{0,999})\}/g
const ACTIVE_QUOTES = /\\(?:MakeOuterQuote|MakeInnerQuote|MakeAutoQuote|MakeForeignQuote|useshorthands|defineshorthand|languageshorthands|newunicodechar\s{0,9}\{"|PassOptionsToPackage\s{0,9}\{[^{}]{0,999}\}\s{0,9}\{babel)|\\familydefault\}?\s{0,9}\{\\ttdefault/

/** `text` without its comments. */
export function stripComments(text) {
  return text.replace(/\\[^]|%.*/g, (match) => match[0] === '%' ? '' : match)
}

/** The class and packages loaded in comment-free `text`: [{ options, names }]. */
export function loadedFiles(text) {
  return [...text.matchAll(LOADS)].map(([, options = '', names]) => ({ options, names: names.split(',').map((name) => name.trim()) }))
}

/** What the project's text says about its commands, environments and characters. */
function readProject(source) {
  const text = stripComments(source)
  const loads = loadedFiles(text)
  const loaded = new Set(loads.flatMap(({ names }) => names))
  const names = (pattern) => new Set([...text.matchAll(pattern)].map((match) => match.slice(1).find(Boolean)?.trim()))
  const plain = (list) => list.split(',').map((item) => item.replace(/^\s*main\s*=/, '').trim())
    .every((item) => !item || item.includes('=') || PLAIN_LANGUAGES.has(item.toLowerCase()))
  const own = names(NEW_ENVIRONMENT)
  const oddMath = [...text.matchAll(SPLIT_MATH)].some(([, body]) => (body.replace(/\\./g, '').match(/\$/g) ?? []).length % 2)
  return {
    unsafe: SHORT_VERB.test(text) || CATCODE.test(text) || [...loaded].some((name) => SHORT_VERB_FILES.has(name)),
    math: !OWN_MATH.test(text) && !oddMath,
    // ulem and soul take \emph's argument apart at its spaces.
    emphMath: !loaded.has('ulem') && !loaded.has('soul'),
    quotes: !ACTIVE_QUOTES.test(text) && !loads.some(({ options, names }) =>
      SHORTHAND_LANGUAGES.test(options) || names.some((name) => /^(?:n?german|babel-.*)$/.test(name)) ||
      (names.includes('babel') && !plain(options))) &&
      [...text.matchAll(LANGUAGE_COMMANDS)].every(([, list]) => plain(list)),
    own,
    theorems: names(NEW_THEOREM),
    redefined: names(DEFINED_COMMAND),
    monospace: names(MONOSPACE_COMMAND),
    verbs: new Set([...text.matchAll(VERB_COMMAND)].map(([, custom, named, language, other]) => custom ?? named ?? other ?? `${language}inline`))
  }
}

/** Where the scan starts: after \begin{document}, or 0 in a file without a \documentclass. */
function bodyStart(text) {
  const token = /\\(?:(documentclass|documentstyle)\b|begin\s{0,9}\{(document|filecontents\*?)\})|\\[^]|%.*/g
  let main = false
  for (let match; (match = token.exec(text));) {
    if (match[1]) main = true
    else if (match[2] === 'document') return token.lastIndex
    else if (match[2]) {
      const close = text.indexOf(`\\end{${match[2]}}`, token.lastIndex)
      if (close < 0) return -1
      token.lastIndex = close
    }
  }
  return main ? -1 : 0
}

/** End (exclusive) of the group opened at `at`, or -1. Comments are skipped unless `raw`. */
function groupEnd(text, at, raw = false) {
  let depth = 0
  for (let i = at; i < text.length; i += 1) {
    const char = text[i]
    if (char === '\\') i += 1
    else if (char === '%' && !raw) {
      i = text.indexOf('\n', i)
      if (i < 0) return -1
    } else if (char === '{') depth += 1
    else if (char === '}' && --depth === 0) return i + 1
  }
  return -1
}

/** End (exclusive) of the […] or (…) opened at `at` within its paragraph, or -1. */
function optionEnd(text, at, close, limit) {
  for (let i = at + 1; i < Math.min(limit, at + 20_000); i += 1) {
    const char = text[i]
    if (char === close) return i + 1
    if (char === '\\') i += 1
    else if (char === '}') return -1
    else if (char === '%' || char === '{') {
      i = (char === '{' ? groupEnd(text, i) : text.indexOf('\n', i) + 1) - 1
      if (i < at) return -1
    }
  }
  return -1
}

/** End (exclusive) of environment `name`, whose \begin ends at `at`. */
function environmentEnd(text, name, at, verbatim) {
  const close = `\\end{${name}}`
  if (verbatim) {
    const end = text.indexOf(close, at)
    return end < 0 ? text.length : end + close.length
  }
  const token = /\\(begin|end)\s{0,9}\{([^{}\n]{0,99})\}|\\[^]|%.*/g
  token.lastIndex = at
  let depth = 1
  for (let match; (match = token.exec(text));) {
    if (match[2] !== name) continue
    depth += match[1] === 'begin' ? 1 : -1
    if (!depth) return token.lastIndex
  }
  return text.length
}

const NOT_DISPLAY = /\\(?:l?eqno|l?eqalignno|displaylines|halign|tag|label|begin\s*\{(?:align|equation|gather|multline|eqnarray|flalign|displaymath|math)\b)/

/** The math span opened by the $ at `from`: { from, to, display }, or null when it is unclear. */
function mathSpan(text, from, limit) {
  const display = text[from + 1] === '$'
  const start = from + (display ? 2 : 1)
  let depth = 0
  for (let i = start; i < limit; i += 1) {
    const char = text[i]
    if (char === '\\') {
      if (/[()[\]]/.test(text[i + 1]) || text.startsWith('verb', i + 1)) return null
      i += 1
    } else if (char === '%') {
      i = text.indexOf('\n', i)
      if (i < 0) return null
    } else if (char === '{') depth += 1
    else if (char === '}') {
      if (--depth < 0) return null
    } else if (char === '$') {
      if (depth || (display && text[i + 1] !== '$')) return null
      return { from, to: i, end: i + (display ? 2 : 1), display, plain: !display || !NOT_DISPLAY.test(text.slice(start, i)) }
    }
  }
  return null
}

/**
 * Finds the quotes and math spans in running prose, by paragraph: [{ quotes, spans, unclear }],
 * where `quotes` maps each group to its quote offsets. Null when the file cannot be followed.
 */
function scanProse(text, project) {
  const start = bodyStart(text)
  if (start < 0) return null
  const breaks = [...text.matchAll(/\n[ \t\r]*(?=\n)/g)].map((match) => match.index)
  breaks.push(text.length)
  const paragraphs = []
  let index = 0
  let paragraph
  const frames = [{ env: null, quotes: true, math: true, display: true }]
  const skipSpace = (at, limit) => {
    while (at < limit && /\s/.test(text[at])) at += 1
    return at
  }
  const isProse = (env) => (PROSE_ENVS.has(env) || project.theorems.has(env)) && !project.own.has(env)

  /** End of a command's `[…]`, `<…>`, `(…)` and, unless `optionsOnly`, `{…}` arguments, or -1. */
  const skipArguments = (at, limit, { optionsOnly = false, raw = false } = {}) => {
    for (;;) {
      const next = skipSpace(at, limit)
      let end = null
      if (text[next] === '[') end = optionEnd(text, next, ']', limit)
      else if (text[next] === '<' && next === at) end = optionEnd(text, next, '>', limit)
      else if (text[next] === '(' && next === at && !optionsOnly) end = optionEnd(text, next, ')', limit)
      else if (text[next] === '{' && !optionsOnly) end = groupEnd(text, next, raw)
      if (end === null) return at
      if (end < 0) return -1
      at = end
      while (breaks[index] < at) index += 1
      limit = breaks[index]
    }
  }

  let i = start
  while (i < text.length) {
    while (breaks[index] < i) index += 1
    paragraph = paragraphs[index] ??= { quotes: new Map(), spans: [], unclear: false }
    const limit = breaks[index]
    const frame = frames.at(-1)
    const char = text[i]
    if (char === '%') {
      const end = text.indexOf('\n', i)
      i = end < 0 ? text.length : end
    } else if (char === '"') {
      if (frame.quotes) {
        if (!paragraph.quotes.has(frame)) paragraph.quotes.set(frame, [])
        paragraph.quotes.get(frame).push(i)
      }
      i += 1
    } else if (char === '$') {
      const span = paragraph.unclear ? null : mathSpan(text, i, limit)
      if (!span) paragraph.unclear = true
      else if (frame.math && (!span.display || frame.display) && span.plain) paragraph.spans.push(span)
      i = span ? span.end : i + 1
    } else if (char === '{') {
      if (i === start || /[\s({~]/.test(text[i - 1])) {
        frames.push({ ...frame, env: undefined })
        i += 1
      } else if ((i = groupEnd(text, i)) < 0) return null
    } else if (char === '}') {
      if (frame.env !== undefined) return null
      frames.pop()
      i += 1
    } else if (/[&#|^_]/.test(char)) {
      // A table row, a macro body or a character with a meaning of its own.
      paragraph.unclear = true
      i += 1
    } else if (char !== '\\') i += 1
    else {
      const name = /[A-Za-z]*/y
      name.lastIndex = i + 1
      const command = name.exec(text)[0]
      let end = i + 1 + command.length
      if (!command) {
        const symbol = text[i + 1]
        if (symbol === '(' || symbol === '[') {
          const close = text.indexOf(symbol === '(' ? '\\)' : '\\]', i + 2)
          if (close < 0) return null
          end = close + 2
        } else if (symbol === '\\') {
          end = skipArguments(i + 2 + (text[i + 2] === '*' ? 1 : 0), limit, { optionsOnly: true })
          if (end < 0) return null
        } else if (/["'`^~=.]/.test(symbol)) {
          // An accent and its argument.
          end = skipSpace(i + 2, limit)
          end = text[end] === '{' ? groupEnd(text, end) : end
          if (end < 0) return null
        } else end = i + 2
        i = end
        continue
      }
      if (text[end] === '*') end += 1
      if (command === 'begin') {
        const env = /\s{0,9}\{([^{}\\#]{1,99})\}/y
        env.lastIndex = end
        const match = env.exec(text)
        if (!match) return null
        const environment = match[1]
        end = env.lastIndex
        if (isProse(environment)) {
          i = skipArguments(end, limit)
          if (i < 0) return null
          frames.push({ ...frame, env: environment })
        } else i = environmentEnd(text, environment, end, VERBATIM_ENVS.test(environment))
      } else if (command === 'end') {
        const env = /\s{0,9}\{([^{}]{1,99})\}/y
        env.lastIndex = end
        const environment = env.exec(text)?.[1]
        if (environment === 'document' && frames.length === 1) break
        if (!environment || frame.env !== environment) return null
        frames.pop()
        i = env.lastIndex
      } else if (command === 'endinput') break
      else if (command === 'makeatletter' || command === 'ExplSyntaxOn' || command === 'iffalse') {
        const close = text.indexOf({ makeatletter: '\\makeatother', ExplSyntaxOn: '\\ExplSyntaxOff', iffalse: '\\fi' }[command], end)
        if (close < 0) return null
        i = close + 3
        while (/[A-Za-z]/.test(text[i] ?? '')) i += 1
      } else if (project.verbs.has(command) || (/^begin/.test(command) && command !== 'begingroup')) return null
      else if (VERB_COMMANDS.has(command)) {
        if (command !== 'verb') end = skipArguments(end, limit, { optionsOnly: true })
        if (end < 0) return null
        if (command.startsWith('mint')) end = groupEnd(text, skipSpace(end, limit))
        if (end < 0) return null
        const close = text[end] === '{' ? groupEnd(text, end, true) : text.indexOf(text[end], end + 1) + 1
        if (close <= 0 || text.slice(end, close).includes('\n')) return null
        i = close
      } else if (DEFINITIONS.has(command)) {
        const body = /(?:[^\\{]+|\\[^])*/y
        body.lastIndex = end
        body.exec(text)
        i = groupEnd(text, body.lastIndex)
        if (i < 0) return null
      } else if (command === 'let' || command === 'futurelet') {
        const line = text.indexOf('\n', end)
        i = line < 0 ? text.length : line
      } else if (MACRO_DEFINITIONS.has(command)) {
        const macro = /\s{0,9}\\(?:[A-Za-z@]+|[^])/y
        macro.lastIndex = end
        i = skipArguments(macro.test(text) ? macro.lastIndex : end, limit)
        if (i < 0) return null
      } else if (command === 'tikz') {
        // \tikz{…}, or \tikz followed by one path up to its semicolon.
        const after = skipArguments(end, limit)
        if (after < 0) return null
        i = after
        if (text[after - 1] === '}') continue
        while (i < limit && text[i] !== ';') i = text[i] === '{' ? groupEnd(text, i) : i + 1
        if (i <= after || i >= limit) return null
      } else if (PICTURE_COMMANDS.test(command) || (command === 'path' && /^\s*[([]/.test(text.slice(end, end + 9)))) return null
      else if ((PROSE_COMMANDS.has(command) || SECOND_PROSE.has(command)) && !project.redefined.has(command)) {
        end = skipArguments(end, limit, { optionsOnly: true })
        if (end < 0) return null
        if (SECOND_PROSE.has(command)) {
          const first = skipSpace(end, limit)
          end = text[first] === '{' ? groupEnd(text, first, URL_COMMANDS.has(command)) : first
          if (end < 0) return null
        }
        i = end
        const open = skipSpace(end, limit)
        if (text[open] !== '{') continue
        i = open + 1
        const math = frame.math && !HEADINGS.has(command) && (command !== 'emph' || project.emphMath)
        frames.push({ ...frame, env: undefined, math, display: false })
      } else if (NO_ARGUMENTS.has(command) && !project.redefined.has(command)) {
        i = command === 'item' ? skipArguments(end, limit, { optionsOnly: true }) : end
        if (i < 0) return null
      } else {
        if (MONOSPACE.has(command) || project.monospace.has(command)) frame.quotes = false
        const after = skipArguments(end, limit, { raw: URL_COMMANDS.has(command) })
        if (after < 0) return null
        // `\write18{…}`, `\toks0={…}`, `\char"41`, `` \char`$ `` and `\foo|…|`.
        const value = /[ \t]*(?:-?\d+)?[ \t]*=?[ \t]*(?:(\{)|"[0-9A-F]+|`\\?[^]|(\|))?/y
        value.lastIndex = after
        const match = value.exec(text)
        i = after
        if (match[1]) i = groupEnd(text, value.lastIndex - 1)
        else if (match[2]) i = text.indexOf('|', value.lastIndex) + 1 || -1
        else if (/["`]/.test(match[0])) i = value.lastIndex
        if (i < 0) return null
        // The command could be defined to read up to a dollar sign.
        if (i === end && text[i] === '$') paragraph.unclear = true
      }
    }
  }
  return frames.length === 1 || i < text.length ? paragraphs.filter(Boolean) : null
}

/** Quote pairs [open, close] of one paragraph, or null when they do not pair up cleanly. */
function quotePairs(text, groups) {
  const pairs = []
  for (const quotes of groups.values()) {
    if (quotes.length % 2) return null
    for (let k = 0; k < quotes.length; k += 2) {
      const [open, close] = [quotes[k], quotes[k + 1]]
      // A quote mark next to `` or '' would join into another ligature.
      if (!/^$|[\s({~]/.test(text[open - 1] ?? '') || /[\s"'`]/.test(text[open + 1]) ||
          /[\s"'`]/.test(text[close - 1]) || !/^$|[\s.,;:!?)}~-]/.test(text[close + 1] ?? '')) return null
      pairs.push([open, close])
    }
  }
  return pairs
}

/**
 * Applies the fixes named in `fixes` (a Set of 'quotes', 'inline-math', 'display-math').
 * `projectText` is the rest of the document's source: its main file, inputs, and local packages.
 */
export function fixTex(text, fixes, projectText = '') {
  const inline = fixes.has('inline-math')
  const display = fixes.has('display-math')
  if (!inline && !display && !fixes.has('quotes')) return text
  const project = readProject(`${projectText}\n${text}`)
  if (project.unsafe) return text
  const paragraphs = scanProse(text, project)
  if (!paragraphs) return text
  // Shorthands such as "`, "' and Gr"o"se: a class or package the project does not hold set them up.
  const shorthand = paragraphs.some(({ quotes }) => [...quotes.values()].flat().some((at) =>
    /["`'=|<>]/.test(text[at + 1] ?? '') || (/\p{L}/u.test(text[at - 1] ?? '') && /\p{L}/u.test(text[at + 1] ?? ''))))
  const edits = []
  for (const { quotes, spans, unclear } of paragraphs) {
    if (unclear) continue
    if (project.math) {
      for (const span of spans) {
        if (span.display ? !display : !inline) continue
        const length = span.display ? 2 : 1
        edits.push({ at: span.from, length, text: span.display ? '\\[' : '\\(' }, { at: span.to, length, text: span.display ? '\\]' : '\\)' })
      }
    }
    if (!fixes.has('quotes') || !project.quotes || shorthand) continue
    for (const [open, close] of quotePairs(text, quotes) ?? []) {
      edits.push({ at: open, length: 1, text: '``' }, { at: close, length: 1, text: "''" })
    }
  }
  edits.sort((a, b) => a.at - b.at)
  let result = ''
  let copied = 0
  for (const edit of edits) {
    result += text.slice(copied, edit.at) + edit.text
    copied = edit.at + edit.length
  }
  return result + text.slice(copied)
}

/** Reads the fix names from the `formatTexOnSave` setting. */
export function texFixes(setting = '') {
  return new Set(String(setting).split(/[,\s]+/).map((item) => item.trim().toLowerCase()).filter(Boolean))
}
