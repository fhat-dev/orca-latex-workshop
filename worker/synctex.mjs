// A small SyncTeX reader: maps a source line to boxes on a PDF page and a point on a page back to
// a source line, from the .synctex.gz the engine writes with -synctex=1. Coordinates come back in
// PDF points from the page's top-left corner, the space pdf.js draws in at scale 1.
import { readFile, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'

const SP_PER_BP = 65781.76 // scaled points per PostScript point

/** Windows paths are case-insensitive, and TeX may log `c:` where Orca says `C:`. */
export const samePath = (a, b) =>
  process.platform === 'win32' ? path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase() : path.normalize(a) === path.normalize(b)

// Record kinds: [ vbox, ( hbox, h void hbox, v void vbox, x current point, k kern, g glue, $ math.
const RECORD = /^([[(hvxkg$])(\d+),(\d+)(?:,\d+)?:(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/

/** Parses a synctex file into inputs and per-page records. */
export function parseSynctex(text) {
  const inputs = new Map() // tag -> path as TeX saw it
  let unit = 1
  let xOffset = 0
  let yOffset = 0
  let magnification = 1000
  const pages = new Map() // page -> records
  let page = 0
  let records = null
  let open = [] // the boxes around the current record, innermost last
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('Input:')) {
      const match = /^Input:(\d+):(.*)$/.exec(line)
      if (match) inputs.set(Number(match[1]), match[2])
      continue
    }
    if (line.startsWith('{')) {
      page = Number(line.slice(1))
      records = []
      open = []
      pages.set(page, records)
      continue
    }
    if (line.startsWith('}')) {
      records = null
      continue
    }
    if (!records) {
      if (line.startsWith('Unit:')) unit = Number(line.slice(5)) || 1
      else if (line.startsWith('X Offset:')) xOffset = Number(line.slice(9)) || 0
      else if (line.startsWith('Y Offset:')) yOffset = Number(line.slice(9)) || 0
      else if (line.startsWith('Magnification:')) magnification = Number(line.slice(14)) || 1000
      continue
    }
    if (line === ']' || line === ')') {
      open.pop()
      continue
    }
    const match = RECORD.exec(line)
    if (!match) continue
    const factor = (unit * magnification) / 1000 / SP_PER_BP
    const record = {
      kind: match[1],
      tag: Number(match[2]),
      line: Number(match[3]),
      x: (Number(match[4]) + xOffset) * factor,
      y: (Number(match[5]) + yOffset) * factor,
      w: match[6] !== undefined ? Number(match[6]) * factor : 0,
      h: match[7] !== undefined ? Number(match[7]) * factor : 0,
      d: match[8] !== undefined ? Number(match[8]) * factor : 0,
      parent: open.at(-1) ?? null
    }
    record.turn = record.parent?.turn ?? quarterTurn(record)
    records.push(record)
    if (record.kind === '(' || record.kind === '[') open.push(record)
  }
  return { inputs, pages }
}

/**
 * The reference point of a box that is the inside of `\rotatebox{90}`, which pdflscape uses for
 * its pages too, else null. SyncTeX records the content as if it were not rotated: a box with its
 * width set to zero (XeTeX: unchanged), in one as wide as the content is tall.
 */
function quarterTurn({ kind, x, y, w, h, d, parent }) {
  const near = (a, b) => Math.abs(a - b) < 0.01
  return kind === '(' && parent?.kind === '(' && parent.w > 0 && parent.h > 0 &&
    (w === 0 || near(w, parent.h)) && near(parent.w, h + d) && near(x, parent.x + h) ? { x, y } : null
}

const isShippedLine = (record, page) => record.line === page.line && record.tag === page.tag

/**
 * The records of a page without those that only carry the line TeX was reading when it shipped the
 * page. LuaTeX's font kerns do, and so do the header, the footer and the box around two columns.
 */
function contentRecords(records) {
  const page = records[0]
  if (page?.kind !== '[') return records
  const isVbox = (record) => record.kind === '[' || record.kind === 'v'
  const text = records.filter((record) => {
    if (isVbox(record) || !isShippedLine(record, page)) return true
    for (let box = record.parent; box?.kind === '('; box = box.parent) if (!isShippedLine(box, page)) return false
    return true
  })
  // Vboxes that hold a line of text read earlier; a header or footer is never next to one.
  const vboxOf = (record) => {
    let box = record.kind === '(' ? record : record.parent
    while (box && box.kind !== '[') box = box.parent
    return box
  }
  const earlier = text.filter((record) => !isVbox(record) && !isShippedLine(record, page))
  // In a Beamer frame all text has the line that ends the frame, which is then the best there is.
  if (!earlier.some((record) => record.tag === page.tag)) return text
  const bodies = new Set(earlier.map(vboxOf))
  return text.filter((record) => isVbox(record) || !isShippedLine(record, page) || bodies.has(vboxOf(record)))
}

/** The records of an hbox that say where its text comes from: `x` ones only repeat others. */
const marksOf = (records, box) => records.filter((record) => record.parent === box && !'[vx'.includes(record.kind))

/**
 * Records that carry the line where a paragraph ended, often a blank line or the next `\item`,
 * and not a line printed there: the glue filling the last printed line, and its hbox.
 */
function paragraphEnds(records) {
  const children = new Map()
  for (const record of records) {
    if (!children.has(record.parent)) children.set(record.parent, [])
    children.get(record.parent).push(record)
  }
  const ends = new Set()
  for (const [box, inside] of children) {
    if (box?.kind !== '(') continue
    const marks = marksOf(inside, box)
    const isEnd = (record) => record.line === box.line && record.tag === box.tag
    const text = marks.findLastIndex((record) => !isEnd(record))
    if (text < 0 || marks.slice(0, text).some(isEnd)) continue
    for (const record of [box, ...inside]) if (isEnd(record)) ends.add(record)
  }
  return ends
}

/** A point of the page in the coordinates SyncTeX recorded for a box: only turned ones differ. */
const turned = ({ turn }, x, y) => turn ? { x: turn.x + turn.y - y, y: turn.y + x - turn.x } : { x, y }

/** The page rectangle of a rectangle in the coordinates of a turned box. */
const unturned = (turn, { x, y, w, h }) => turn
  ? { x: turn.x + y - turn.y, y: turn.y + turn.x - x - w, w: h, h: w } : { x, y, w, h }

/** The hbox of the printed line under a point: the smallest one around it, else the nearest one. */
function lineAt(records, x, y) {
  const vboxes = new Map() // hbox -> the vboxes inside it, such as minipages
  for (const record of records) {
    if (record.kind !== '[') continue
    for (let box = record.parent; box; box = box.parent) {
      if (box.kind === '(') vboxes.set(box, [...vboxes.get(box) ?? [], record])
    }
  }
  let best = null
  for (const box of records) {
    if ((box.kind !== '(' && box.kind !== 'h') || box.w <= 0 || box.h + box.d <= 0) continue
    const point = turned(box, x, y)
    // The text of a line that also holds minipages is on its baseline, beside them.
    if (vboxes.get(box)?.some((inner) => point.x >= inner.x && point.x <= inner.x + inner.w)) continue
    if (vboxes.has(box) && Math.abs(point.y - box.y) > 14) continue
    const gap = Math.hypot(Math.max(box.x - point.x, 0, point.x - box.x - box.w),
      Math.max(box.y - box.h - point.y, 0, point.y - box.y - box.d))
    const area = box.w * (box.h + box.d)
    if (!best || gap < best.gap || (gap === best.gap && area <= best.area)) best = { box, gap, area }
  }
  return best?.box ?? null
}

/** The record that names the source line of the text at `x` in a printed line. */
function recordAt(records, box, x) {
  const marks = marksOf(records, box).sort((a, b) => a.x - b.x)
  const before = marks.findLast((record) => record.x < x)
  const after = marks.find((record) => record.x >= x)
  // A space is recorded at its right end with the line of the word before it, so the record after
  // the point is the exact one. Only the glue that fills up a paragraph's last line is not: it
  // carries the line where the paragraph ended, as its hbox does.
  if (after && (after.line !== box.line || after.tag !== box.tag)) return after
  return before ?? after ?? box
}

/**
 * Loads (and caches by mtime) the synctex of a build, with input paths mapped back to the
 * project: TeX read unsaved buffers from `overlayDir`, which stand for the same paths under
 * `rootDir`.
 */
export function createSynctex({ synctexPath, rootDir, overlayDir }) {
  let cached = null

  const toProject = (input) => {
    let file = path.isAbsolute(input) ? input : path.resolve(rootDir, input)
    file = path.normalize(file)
    if (overlayDir && file.startsWith(overlayDir + path.sep)) file = path.join(rootDir, path.relative(overlayDir, file))
    if (!path.extname(file)) file += '.tex'
    return file
  }

  async function load() {
    const info = await stat(synctexPath).catch(() => null)
    if (!info) return null
    if (cached && cached.mtime === info.mtimeMs) return cached.data
    const data = parseSynctex(gunzipSync(await readFile(synctexPath)).toString('utf8'))
    data.content = new Map([...data.pages].map(([page, records]) => [page, contentRecords(records)]))
    data.ends = new Map([...data.content].map(([page, records]) => [page, paragraphEnds(records)]))
    data.files = new Map([...data.inputs].map(([tag, input]) => [tag, toProject(input)]))
    cached = { mtime: info.mtimeMs, data }
    return data
  }

  /** Groups records into visual lines: shared baseline, with the height of their boxes. */
  function visualLines(records) {
    const lines = []
    for (const record of records) {
      if (record.kind === '[' || record.kind === 'v') continue
      let line = lines.find((candidate) => candidate.turn === record.turn && Math.abs(candidate.y - record.y) < 0.5)
      if (!line) {
        line = { turn: record.turn, y: record.y, x0: Infinity, x1: -Infinity, h: 0, d: 0 }
        lines.push(line)
      }
      line.x0 = Math.min(line.x0, record.x)
      line.x1 = Math.max(line.x1, record.x + (record.w || 0))
      if (record.kind === '(' || record.kind === 'h') {
        line.h = Math.max(line.h, record.h)
        line.d = Math.max(line.d, record.d)
      }
    }
    for (const line of lines) {
      if (!line.h) line.h = 8
      if (!line.d) line.d = 2.5
    }
    return lines
  }

  async function locate(file, distanceFromLine, includeOnPage = (line, best) => line === best.line) {
    const data = await load()
    if (!data) return null
    const target = path.normalize(file)
    let tags = new Set([...data.files].filter(([, input]) => samePath(input, target)).map(([tag]) => tag))
    if (tags.size === 0) {
      // TeX may have read the file through a link.
      const real = await realpath(target).catch(() => target)
      const inputs = await Promise.all([...data.files].map(async ([tag, input]) => [tag, await realpath(input).catch(() => input)]))
      tags = new Set(inputs.filter(([, input]) => samePath(input, real)).map(([tag]) => tag))
    }
    if (tags.size === 0) return null
    let best = null
    for (const [page, records] of data.content) {
      for (const record of records) {
        if (!tags.has(record.tag) || record.kind === '[' || record.kind === 'v') continue
        const distance = distanceFromLine(record.line)
        if (distance === Infinity) continue
        const end = data.ends.get(page).has(record)
        if (!best || distance < best.distance || (distance === best.distance && best.end && !end)) {
          best = { distance, page, line: record.line, end }
        }
      }
    }
    if (!best) return null
    const boxesOn = (page) => visualLines(data.content.get(page).filter((record) => tags.has(record.tag) &&
      includeOnPage(record.line, best) && (best.end || !data.ends.get(page).has(record))))
      .sort((a, b) => a.y - b.y)
      .map((strip) => unturned(strip.turn, {
        x: strip.x0,
        y: strip.y - strip.h,
        w: Math.max(12, strip.x1 - strip.x0),
        h: strip.h + strip.d
      }))
    // Everything the line made, also on later pages: a block can run over a page break.
    const areas = [...data.content.keys()].filter((page) => page >= best.page).flatMap((page) => {
      const boxes = boxesOn(page)
      return boxes.length ? [{
        page, top: Math.min(...boxes.map(({ y }) => y)), bottom: Math.max(...boxes.map(({ y, h }) => y + h))
      }] : []
    })
    return { page: best.page, line: best.line, boxes: boxesOn(best.page).slice(0, 12), areas }
  }

  return {
    /**
     * Where `line` of `file` landed: the page and a strip per visual line it made there. `areas`
     * has the height it takes on that page and on later ones.
     */
    forward(file, line) {
      // Prefer the nearest line at or after the cursor, then the nearest before it.
      return locate(file, (candidate) => candidate >= line ? candidate - line : (line - candidate) * 1000)
    },

    /** Changed source lines on the first page matched by source order. */
    forwardChanged(file, lines) {
      const changed = new Set(lines)
      return locate(file, (line) => changed.has(line) ? line : Infinity, (line) => changed.has(line))
    },

    /** The source line under a point of a page (1-based page, PDF points from the top-left). */
    async inverse(page, x, y) {
      const data = await load()
      const records = data?.content.get(page) ?? []
      const box = lineAt(records, x, y)
      if (!box) return null
      const hit = recordAt(records, box, turned(box, x, y).x)
      return { file: data.files.get(hit.tag) ?? null, line: hit.line }
    }
  }
}
