// Tells whether two builds gave the same PDF for a reader. TeX writes the time of the build and an
// ID made from it into every PDF, so the bytes always differ. Those are left out here, after the
// build: with a fixed date in the environment, \today and other dates in the text would change.
import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'

const inflate = (data) => {
  try {
    return inflateSync(data).toString('latin1')
  } catch {
    return data.toString('latin1')
  }
}

/** The document properties of a PDF, as XML: here a time or an ID is never part of the text. */
const withoutTimes = (xml) => xml.replace(/\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-][\d:]+)?/g, '').replace(/uuid:[\da-f-]{32,36}/gi, '')

/**
 * A digest of everything in a PDF except its dates, its ID, the tags of its font subsets, the
 * folder it was built in and the positions and lengths that follow from those.
 * @param {string} build  the name of the build's folder, which TeX can write into the PDF
 */
export function pdfLook(pdf, build) {
  const text = pdf.toString('latin1')
  const hash = createHash('sha256')
  const add = (part) => hash.update(part
    .replace(/D:\d{14}(?:Z|[+-]\d\d'?\d\d'?)?/g, '').replace(/\/ID\s*\[\s*<[\da-f]*>\s*<[\da-f]*>\s*\]/gi, '')
    // XeTeX names the minute of the build in its Creator.
    .replace(/(\/Creator\s*\(\s*XeTeX output )\d{4}\.\d\d\.\d\d:\d{4}/g, '$1')
    .replace(/[A-Z]{6}\+/g, '').replaceAll(build, ''), 'latin1').update('\0')
  const streams = /(?<!end)stream\r?\n/g
  let at = 0
  for (let match; (match = streams.exec(text));) {
    const start = streams.lastIndex
    const end = text.indexOf('endstream', start)
    if (end < 0) break
    const before = text.slice(at, match.index)
    const object = Math.max(before.lastIndexOf(' obj'), 0)
    const dictionary = before.slice(object)
    const type = /\/(?:Type|Subtype)\s*\/(XRef|ObjStm|Metadata|Type1C|CIDFontType0C)\b/.exec(dictionary)?.[1]
    const data = pdf.subarray(start, end)
    add(before.slice(0, object))
    // XeTeX's PDFs repeat the random tag of a font subset inside the font and its character map.
    const plain = type === 'XRef' ? '' : type || !/\/Image\b/.test(dictionary) ? inflate(data) : null
    if (type || plain?.trimStart().startsWith('/CIDInit')) {
      if (type !== 'XRef') add(dictionary.replace(/\/Length \d+/, ''))
      add(type === 'Metadata' ? withoutTimes(plain) : plain)
    } else {
      add(dictionary)
      hash.update(data)
    }
    streams.lastIndex = at = end + 'endstream'.length
  }
  // The table of positions says nothing about the pages.
  add(text.slice(at).replace(/\bxref\s[\s\S]*?(?=trailer|$)/g, '').replace(/startxref\s+\d+/g, ''))
  return hash.digest('hex')
}
