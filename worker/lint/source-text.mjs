// Helpers for reading TeX source: comment and verbatim stripping, offsets to lines.
// Used by the lint checks; kept here so they do not depend on the project index's internals.

const VERBATIM = /^(?:verbatim\*?|Verbatim\*?|BVerbatim|LVerbatim|lstlisting|minted|comment|filecontents\*?)$/

/** Removes comments and verbatim-like environments, keeping every line (and line numbers). */
export function stripTex(text) {
  const lines = text.split(/\r?\n/)
  let verbatim = null
  return lines.map((line) => {
    if (verbatim) {
      const end = line.indexOf(`\\end{${verbatim}}`)
      if (end < 0) return ''
      verbatim = null
      line = line.slice(end)
    }
    let out = ''
    for (let i = 0; i < line.length; i += 1) {
      const char = line[i]
      if (char === '\\') {
        out += line.slice(i, i + 2)
        i += 1
      } else if (char === '%') {
        break
      } else {
        out += char
      }
    }
    const begin = /\\begin\{([^}]+)\}/g
    for (const match of out.matchAll(begin)) {
      if (!VERBATIM.test(match[1])) continue
      const rest = out.slice(match.index + match[0].length)
      if (!rest.includes(`\\end{${match[1]}}`)) {
        verbatim = match[1]
        return out.slice(0, match.index + match[0].length)
      }
    }
    return out
  }).join('\n')
}

/** Maps a character offset in `text` to its 1-based line. */
export function lineLocator(text) {
  const starts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1)
  return (offset) => {
    let low = 0
    let high = starts.length - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (starts[middle] <= offset) low = middle
      else high = middle - 1
    }
    return low + 1
  }
}
