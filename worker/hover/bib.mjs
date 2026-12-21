// BibTeX parser for hover previews. The minimal project index uses it; Section 5's index has its own.
import { skipGroup } from '../../editor/features/latex-scan.js'

function lineCounter(text) {
  let line = 1
  let at = 0
  return (index) => {
    for (; at < index; at += 1) if (text.charCodeAt(at) === 10) line += 1
    return line
  }
}

// BibTeX entries: [{ key, type, fields, line }]. @string macros and # concatenation are expanded;
// @comment and @preamble are skipped. Field names are lower case.
export function parseBib(text) {
  const lineAt = lineCounter(text)
  const strings = new Map(Object.entries({
    jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June',
    jul: 'July', aug: 'August', sep: 'September', oct: 'October', nov: 'November', dec: 'December'
  }))
  const entries = []
  const pattern = /@\s*([A-Za-z]+)\s*([{(])/g
  for (let match; (match = pattern.exec(text));) {
    const type = match[1].toLowerCase()
    const open = match.index + match[0].length - 1
    const end = skipGroup(text, open, match[2], match[2] === '{' ? '}' : ')')
    if (end < 0) break
    pattern.lastIndex = end
    if (type === 'comment' || type === 'preamble') continue
    const body = text.slice(open + 1, end - 1)
    let at = 0
    let key = null
    if (type !== 'string') {
      const comma = body.indexOf(',')
      key = (comma < 0 ? body : body.slice(0, comma)).trim()
      at = comma < 0 ? body.length : comma + 1
      if (!key) continue
    }
    const fields = {}
    while (at < body.length) {
      const name = /^[\s,]*([^\s=,{}"#]+)\s*=\s*/.exec(body.slice(at))
      if (!name) break
      at += name[0].length
      let value = ''
      for (;;) {
        at = body.slice(at).search(/\S|$/) + at
        const char = body[at]
        if (char === '{') {
          const close = skipGroup(body, at)
          if (close < 0) return entries
          value += body.slice(at + 1, close - 1)
          at = close
        } else if (char === '"') {
          let close = at + 1
          let depth = 0
          for (; close < body.length; close += 1) {
            if (body[close] === '\\') close += 1
            else if (body[close] === '{') depth += 1
            else if (body[close] === '}') depth -= 1
            else if (body[close] === '"' && depth === 0) break
          }
          value += body.slice(at + 1, close)
          at = close + 1
        } else {
          const word = /^[^\s,#}]+/.exec(body.slice(at))?.[0] ?? ''
          value += strings.get(word.toLowerCase()) ?? word
          at += word.length
        }
        const next = /^\s*#\s*/.exec(body.slice(at))
        if (!next) break
        at += next[0].length
      }
      if (type === 'string') strings.set(name[1].toLowerCase(), value)
      else fields[name[1].toLowerCase()] = value
    }
    if (key !== null) entries.push({ key, type, fields, line: lineAt(match.index) })
  }
  return entries
}
