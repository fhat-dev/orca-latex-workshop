import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import {
  argumentAt, cleanTeX, colorSwatches, definedColors, findMath, maskComments, parseColor, parseMacros, prepareMath, resolveColor
} from '../editor/features/latex-scan.js'
import { hoverTarget } from '../editor/features/hover.js'
import { indexProject } from '../worker/project-index.mjs'
import { citationHover, graphicsHover, labelContext, referenceHover } from '../worker/hover/index.mjs'
import { graphicCandidates } from '../worker/hover/graphics.mjs'

async function project(t, files) {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-hover-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true })
    await writeFile(path.join(root, name), content)
  }
  return root
}

function session(root, rootFile, { settings = {}, latest = null } = {}) {
  return { workspace: { path: root }, root: rootFile, settings, latest, signal: new AbortController().signal, touch() {} }
}

test('comments are masked without moving offsets', () => {
  const text = 'a % note\n50\\% b %c\n\\\\% after a line break'
  const masked = maskComments(text)
  assert.equal(masked.length, text.length)
  assert.equal(masked, 'a       \n50\\% b   \n\\\\                    ')
})

test('math around a position: delimiters, environments, escapes and comments', () => {
  const text = 'Cost \\$5 and $a+b$ then \\(x\\) and\n\\[\n  y \\\\[2pt] z\n\\]\n% $not math$\n$$ d $$\n' +
    '\\begin{align*}\n  e &= f \\label{eq:e}\n\\end{align*}\n\nnext $g'
  const at = (needle, shift = 0) => text.indexOf(needle) + shift
  assert.equal(findMath(text, at('5')), null)
  assert.deepEqual(findMath(text, at('a+b')), { from: at('$a'), to: at('$a') + 5, tex: 'a+b', display: false, environment: undefined })
  assert.equal(findMath(text, at('x\\)')).tex, 'x')
  assert.equal(findMath(text, at('y')).tex, 'y \\\\[2pt] z')
  assert.equal(findMath(text, at('y')).display, true)
  assert.equal(findMath(text, at('not math')), null)
  assert.equal(findMath(text, at(' d ')).tex, 'd')
  const align = findMath(text, at('e &'))
  assert.equal(align.environment, 'align*')
  assert.match(align.tex, /^\\begin\{align\*\}[\s\S]*\\end\{align\*\}$/)
  assert.equal(findMath(text, at('$g', 1)), null, 'an unclosed $ is not math')
})

test('the argument under the pointer and its comma-separated item', () => {
  const line = 'See \\cref{fig:a, fig:b} and \\citep[p.~3]{knuth84}. % \\ref{gone}'
  const item = argumentAt(line, line.indexOf('fig:b') + 2)
  assert.equal(item.command, 'cref')
  assert.deepEqual(item.item, { text: 'fig:b', from: line.indexOf('fig:b'), to: line.indexOf('fig:b') + 5 })
  const onName = argumentAt(line, line.indexOf('cref'))
  assert.equal(onName.item, undefined)
  assert.deepEqual(onName.items.map(({ text }) => text), ['fig:a', 'fig:b'])
  assert.equal(argumentAt(line, line.indexOf('knuth')).command, 'citep')
  assert.equal(argumentAt(line, line.indexOf('gone')), null, 'commented out')
  assert.deepEqual(hoverTarget(line, line.indexOf('fig:a')), { kind: 'ref', from: line.indexOf('fig:a'), to: line.indexOf('fig:a') + 5, values: ['fig:a'] })
  assert.equal(hoverTarget(line, line.indexOf('knuth')).kind, 'cite')
  assert.equal(hoverTarget('\\textbf{x}', 3), null)
  const graphic = '\\includegraphics[width=0.5\\linewidth]{figs/plot}'
  assert.deepEqual(hoverTarget(graphic, 2), { kind: 'graphics', from: 0, to: graphic.length, values: ['figs/plot'] })
})

test('macro definitions are parsed with arguments, defaults and operators', () => {
  const macros = parseMacros('\\newcommand{\\R}{\\mathbb{R}}\n% \\newcommand{\\no}{x}\n\\renewcommand\\vec[1]{\\mathbf{#1}}\n' +
    '\\providecommand{\\pair}[2][0]{(#1,#2)}\n\\DeclareMathOperator*{\\argmax}{arg\\,max}\n\\def\\abs#1{|#1|}\n')
  assert.deepEqual(macros.map(({ name, args, optional, definition, line }) => [name, args, optional, definition, line]), [
    ['\\R', 0, undefined, '\\mathbb{R}', 1],
    ['\\vec', 1, undefined, '\\mathbf{#1}', 3],
    ['\\pair', 2, '0', '(#1,#2)', 4],
    ['\\argmax', 0, undefined, '\\operatorname*{arg\\,max}', 5],
    ['\\abs', 1, undefined, '|#1|', 6]
  ])
})

test('labels become tags only for the label asked about', () => {
  const tex = '\\begin{align}a \\label{one}\\\\ b \\label{two}\\end{align}'
  assert.equal(prepareMath(tex, { label: 'two', number: '3' }), '\\begin{align}a \\\\ b \\tag{3}\\end{align}')
  assert.equal(prepareMath(tex, { label: 'two' }), '\\begin{align}a \\\\ b \\end{align}')
})

test('BibTeX field values become readable text', () => {
  assert.equal(cleanTeX('G{\\"o}del and Erd\\H{o}s---{\\em on} \\textbf{Sets} \\& M\\o ller'), 'Gödel and Erdős—\\em on Sets & Møller')
})

test('the project index follows inputs, reads bib files and numbers labels from the .aux', async (t) => {
  const root = await project(t, {
    'paper/main.tex': '\\documentclass{article}\n\\newcommand{\\R}{\\mathbb{R}}\n\\begin{document}\n\\input{chapters/one}\n' +
      '% \\input{chapters/skipped}\n\\bibliography{refs, missing}\n\\end{document}\n',
    'paper/chapters/one.tex': 'Intro.\n\\begin{equation}\n  E = mc^2 \\label{eq:energy}\n\\end{equation}\n\\subimport{parts/}{two}\n',
    'paper/chapters/parts/two.tex': '\\section{Two}\\label{sec:two}\n',
    'paper/chapters/skipped.tex': '\\label{skipped}\n',
    'paper/refs.bib': '@misc{key, title={T}}\n',
    'paper/out/main.aux': '\\relax\n\\newlabel{eq:energy}{{1}{1}{}{equation.0.1}{}}\n\\@input{one.aux}\n',
    'paper/out/one.aux': '\\newlabel{sec:two}{{\\relax 2}{3}}\n',
    'outside.bib': '@misc{outside, title={No}}\n'
  })
  // Only what hover code reads, so the project index section's version passes too.
  const index = await indexProject({ root, rootFile: 'paper/main.tex', auxFile: path.join(root, 'paper/out/main.aux') })
  const files = (kind) => index.files.filter((file) => file.kind === kind).map((file) => file.path).sort()
  assert.deepEqual(files('tex'), [path.join('paper', 'chapters', 'one.tex'), path.join('paper', 'chapters', 'parts', 'two.tex'), path.join('paper', 'main.tex')])
  assert.deepEqual(files('bib'), [path.join('paper', 'refs.bib')])
  const label = (name) => index.labels.find((item) => item.name === name)
  assert.equal(label('skipped'), undefined, 'commented-out input')
  assert.deepEqual([label('eq:energy').file, label('eq:energy').line, label('eq:energy').number], [path.join('paper', 'chapters', 'one.tex'), 3, '1'])
  assert.match(String(label('sec:two').number), /^(?:\\relax )?2$/)
  assert.deepEqual(index.bib.map(({ key, type, fields, line }) => [key, type, fields.title, line]), [['key', 'misc', 'T', 1]])
})

test('reference hover: number, location, source lines and unsaved labels', async (t) => {
  const root = await project(t, {
    'main.tex': '\\documentclass{article}\n\\begin{document}\nIntro\n\\begin{align}\n  a &= b \\label{eq:a}\\\\\n  c &= d \\label{eq:c}\n\\end{align}\n' +
      'Text.\n\\section{S}\\label{sec:s}\nMore.\n\\end{document}\n',
    'out/main.aux': '\\newlabel{eq:c}{{2}{1}}\n\\newlabel{sec:s}{{\\relax 1}{1}}\n',
    'out/main.pdf': ''
  })
  const live = session(root, 'main.tex', { latest: { pdf: path.join(root, 'out/main.pdf') } })
  const equation = await referenceHover(live, { label: 'eq:c' })
  assert.equal(equation.number, '2')
  assert.equal(equation.file, 'main.tex')
  assert.equal(equation.line, 6)
  assert.deepEqual(equation.lines.map(({ line }) => line), [4, 5, 6, 7])
  assert.equal(equation.math.tex, '\\begin{align}\n  a &= b \\\\\n  c &= d \\tag{2}\n\\end{align}')
  const section = await referenceHover(live, { label: 'sec:s' })
  assert.equal(section.number, '1')
  assert.equal(section.math, null)
  assert.deepEqual(section.lines.map(({ line }) => line), [7, 8, 9, 10, 11])
  assert.deepEqual(await referenceHover(live, { label: 'nope' }), { label: 'nope', found: false })
  const unsaved = await referenceHover(live, { label: 'new', sourceFile: 'main.tex', text: 'x\n\\label{new}\n' })
  assert.equal(unsaved.line, 2)
  const stale = await referenceHover(live, { label: 'eq:a', sourceFile: 'main.tex', text: 'eq:a was deleted\n' })
  assert.equal(stale.found, false, 'a label removed from the unsaved buffer is not found on disk')
  assert.equal(await referenceHover(session(root, 'main.tex', { settings: { hoverReference: false } }), { label: 'eq:c' }), null)
  assert.equal((await referenceHover(session(root, 'main.tex'), { label: 'eq:c' })).number, undefined, 'no build yet')
})

test('label context keeps a window of lines outside math', () => {
  const source = Array.from({ length: 10 }, (_, at) => `line ${at + 1}`).join('\n').replace('line 5', 'x \\label{l}')
  const context = labelContext(source, 5, 'l')
  assert.deepEqual(context.lines.map(({ line }) => line), [3, 4, 5, 6, 7])
  assert.equal(context.math, null)
})

test('citation hover returns fields of known keys and marks unknown ones', async (t) => {
  const root = await project(t, {
    'main.tex': '\\documentclass{article}\n\\addbibresource{refs.bib}\n',
    'refs.bib': '@article{a, author={A. Author and B. Author}, title={Title}, year={2020}, abstract={long}}\n'
  })
  const result = await citationHover(session(root, 'main.tex'), { keys: ['a', 'b'] })
  assert.equal(result.bibFiles, 1)
  assert.deepEqual(result.entries, [
    { key: 'a', found: true, type: 'article', fields: [['author', 'A. Author and B. Author'], ['title', 'Title'], ['year', '2020']], file: 'refs.bib', line: 1 },
    { key: 'b', found: false }
  ])
  assert.equal(await citationHover(session(root, 'main.tex', { settings: { hoverCitation: false } }), { keys: ['a'] }), null)
})

test('graphics hover follows \\graphicspath and extensions, and stays inside the worktree', async (t) => {
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  const root = await project(t, {
    'doc/main.tex': '\\documentclass{article}\n\\graphicspath{{figs/}{../shared/}}\n',
    'doc/figs/plot.png': png,
    'doc/figs/chart.pdf': '%PDF-1.4\n1 0 obj << /Type /Page /MediaBox [0 0 612 792] >>\n',
    'shared/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>'
  })
  const outside = await project(t, { 'secret.png': png })
  await symlink(path.join(outside, 'secret.png'), path.join(root, 'doc/figs/leak.png'))
  assert.deepEqual(graphicCandidates('x.png', { rootDir: 'doc', folders: ['f/'] }), [path.join('doc', 'x.png'), path.join('doc', 'f', 'x.png')])
  const live = session(root, path.join('doc', 'main.tex'))
  const plot = await graphicsHover(live, { path: 'plot' })
  assert.equal(plot.file, 'doc/figs/plot.png')
  assert.equal(plot.url, 'data:image/png;base64,' + png.toString('base64'))
  const chart = await graphicsHover(live, { path: 'chart' })
  assert.equal(chart.url, undefined)
  assert.deepEqual(chart.page, { width: 612, height: 792 })
  assert.equal((await graphicsHover(live, { path: 'logo.svg' })).file, 'shared/logo.svg')
  assert.deepEqual(await graphicsHover(live, { path: '../../etc/passwd' }), { name: '../../etc/passwd', found: false })
  assert.deepEqual(await graphicsHover(live, { path: 'leak' }), { name: 'leak', found: false }, 'a symlink leaving the worktree')
  assert.equal((await graphicsHover(live, { path: 'plot' })).url, plot.url, 'cached')
  const unsaved = await graphicsHover(live, { path: 'plot', sourceFile: path.join('doc', 'main.tex'), text: '\\graphicspath{{none/}}' })
  assert.equal(unsaved.found, false, 'the unsaved \\graphicspath replaces the saved one')
  assert.equal(await graphicsHover(session(root, 'doc/main.tex', { settings: { hoverGraphics: false } }), { path: 'plot' }), null)
})

test('graphics hover uses the index: \\graphicspath from an input, and the extra search folders', async (t) => {
  const root = await project(t, {
    'main.tex': '\\documentclass{article}\n\\input{preamble}\n\\includegraphics{logo}\n',
    'preamble.tex': '\\graphicspath{{figs/}}\n',
    'figs/plot.png': 'x', 'shared/logo.png': 'x'
  })
  const live = session(root, 'main.tex', { settings: { buildSearchPaths: 'shared' } })
  assert.equal((await graphicsHover(live, { path: 'plot', sourceFile: 'main.tex' })).file, 'figs/plot.png')
  assert.equal((await graphicsHover(live, { path: 'logo', sourceFile: 'main.tex' })).file, 'shared/logo.png')
})

test('citation hover honours the bibliography size limit and search folders', async (t) => {
  const root = await project(t, {
    'main.tex': '\\documentclass{article}\n\\bibliography{big,refs}\n',
    'big.bib': '@misc{big1, title={T}}\n' + ' '.repeat(2100 * 1024), 'shared/refs.bib': '@misc{shared1, title={S}}\n'
  })
  const found = async (settings) => (await citationHover(session(root, 'main.tex', { settings }), { keys: ['big1', 'shared1'] })).entries.map((entry) => entry.found)
  assert.deepEqual(await found({}), [false, false])
  assert.deepEqual(await found({ indexBibMaxSizeKb: 4096, buildSearchPaths: 'shared' }), [true, true])
})

test('\\nocite{*} has no hover', () => {
  assert.equal(hoverTarget('\\nocite{*}', 9), null)
  assert.deepEqual(hoverTarget('\\nocite{*,a}', 2).values, ['a'])
})

test('xcolor models, expressions and document colours', () => {
  const round = (color) => color && color.map((value) => Math.round(value * 1000) / 1000)
  assert.deepEqual(parseColor('HTML', '3366cc'), [0.2, 0.4, 0.8])
  assert.deepEqual(parseColor('RGB', '255, 0, 51'), [1, 0, 0.2])
  assert.deepEqual(parseColor('rgb', '1 0.5 0'), [1, 0.5, 0])
  assert.deepEqual(parseColor('gray', '0.25'), [0.25, 0.25, 0.25])
  assert.deepEqual(round(parseColor('cmyk', '0,1,1,0.5')), [0.5, 0, 0])
  assert.equal(parseColor('rgb', '2,0,0'), null)
  assert.equal(parseColor('HTML', 'red'), null)
  assert.equal(parseColor('hsb', '0,1,1'), null)
  assert.deepEqual(resolveColor('red!25'), [1, 0.75, 0.75])
  assert.deepEqual(resolveColor('red!50!blue'), [0.5, 0, 0.5])
  assert.deepEqual(resolveColor('-red'), [0, 1, 1])
  assert.equal(resolveColor('unknown'), null)
  assert.equal(resolveColor('red!x'), null)
  const named = definedColors('\\definecolor{accent}{HTML}{FF0000}\n% \\definecolor{gone}{rgb}{0,0,0}\n\\colorlet{soft}{accent!50}\n' +
    '\\definecolor{both}{rgb/cmyk}{0,0,1/1,1,0,0}')
  assert.deepEqual([...named.keys()], ['accent', 'soft', 'both'])
  assert.deepEqual(named.get('soft'), [1, 0.5, 0.5])
  assert.deepEqual(named.get('both'), [0, 0, 1])
  const line = '\\definecolor{a}{rgb}{0,1,0} \\textcolor{soft}{x} \\color[HTML]{0000FF} \\fcolorbox{red}{blue}{y} \\colorbox{nope}{z}'
  assert.deepEqual(colorSwatches(line, named).map(({ at, color }) => [line[at], line.slice(at + 1, at + 4), color]), [
    ['{', '0,1', [0, 1, 0]],
    ['{', 'sof', [1, 0.5, 0.5]],
    ['{', '000', [0, 0, 1]],
    ['{', 'red', [1, 0, 0]],
    ['{', 'blu', [0, 0, 1]]
  ])
  assert.deepEqual(colorSwatches('% \\color{red}'), [])
})
