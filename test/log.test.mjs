import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { buildSnapshot } from '../worker/build.mjs'
import { Session } from '../worker/session.mjs'
import { issueFilter } from '../worker/log/filter.mjs'
import { buildNotification, notifyBuild } from '../worker/log/notify.mjs'
import { parseLog } from '../worker/logparse.mjs'
import { bibIssues, findEntryLine, parseBiberLog, parseBibtexLog } from '../worker/log/biblog.mjs'
import { detectTools } from '../worker/tools.mjs'
import { classifyLogLines, issueLabel, openableLocation, renderLog } from '../editor/features/log-view.js'

// Captured from BibTeX 0.99e (TeX Live 2026).
const BIBTEX_BLG = `This is BibTeX, Version 0.99e (TeX Live 2026)
Capacity: max_strings=200000, hash_size=200000, hash_prime=170003
The top-level auxiliary file: main.aux
The style file: plain.bst
Database file #1: refs.bib
I was expecting a \`,' or a \`}'---line 13 of file refs.bib
 :   
 :   title = {Missing comma},
(Error may have been on previous line)
I'm skipping whatever remains of this entry
Warning--I didn't find a database entry for "missing"
Warning--empty journal in good
Warning--empty journal in nojournal
Warning--string name "jan" is undefined
--line 4 of file refs.bib
You've used 3 entries,
(There was 1 error message)
`

// Captured from Biber 2.21; the syntax error names Biber's temporary copy of refs.bib.
const BIBER_BLG = `[0] Config.pm:328> INFO - This is Biber 2.21
[0] Config.pm:331> INFO - Logfile is './main.blg'
[144] Biber.pm:4678> INFO - Looking for bibtex file 'refs.bib' for section 0
[148] bibtex.pm:1519> INFO - Found BibTeX data source 'refs.bib'
[168] Utils.pm:479> ERROR - BibTeX subsystem: /var/folders/tp/T/biber_tmp_LKOE/8fe4c985_36533.utf8, line 13, syntax error: found "title", expected end of entry ("}" or ")") (skipping to next "@")
[170] Biber.pm:132> WARN - I didn't find a database entry for 'missing' (section 0)
[171] Biber.pm:140> WARN - Duplicate entry key 'good' in file 'refs.bib', skipping ...
[172] Biber.pm:150> WARN - Datamodel: article entry 'nojournal' (refs.bib): Missing mandatory field 'journaltitle'
[168] Biber.pm:137> INFO - ERRORS: 1
`

const BIB = `@article{good,
  author = {A. Author},
  title = {Title},
  month = jan,
  year = 2020
}
@Article{ nojournal ,
  author = {B. Author},
  title = {No journal},
  year = 2021
}
`

test('BibTeX log: errors and warnings with their files, lines and entry keys', () => {
  const { issues, files } = parseBibtexLog(BIBTEX_BLG)
  assert.deepEqual(files, ['refs.bib'])
  assert.deepEqual(issues, [
    { severity: 'error', file: 'refs.bib', line: 13, message: "I was expecting a `,' or a `}'", source: 'bibtex' },
    { severity: 'warning', file: null, line: null, message: 'I didn\'t find a database entry for "missing"', source: 'bibtex' },
    { severity: 'warning', file: null, line: null, message: 'empty journal', key: 'good', source: 'bibtex' },
    { severity: 'warning', file: null, line: null, message: 'empty journal', key: 'nojournal', source: 'bibtex' },
    { severity: 'warning', file: 'refs.bib', line: 4, message: 'string name "jan" is undefined', source: 'bibtex' }
  ])
  const macro = parseBibtexLog('Illegal end of database file\n---line 9 of file refs.bib\n').issues
  assert.deepEqual(macro.map(({ message, line }) => [message, line]), [['Illegal end of database file', 9]])
  const aux = parseBibtexLog('I found no \\citation commands---while reading file main.aux\n').issues
  // Nothing is cited yet, which must not fail the build.
  assert.equal(aux[0].severity, 'warning')
  assert.match(aux[0].message, /no \\citation commands \(while reading main\.aux\)/)
})

test('Biber log: subsystem errors use the current data source, keys are kept', () => {
  const { issues, files } = parseBiberLog(BIBER_BLG)
  assert.deepEqual(files, ['refs.bib'])
  assert.equal(issues.length, 4)
  assert.deepEqual(issues[0], {
    severity: 'error', file: 'refs.bib', line: 13, source: 'biber',
    message: 'syntax error: found "title", expected end of entry ("}" or ")") (skipping to next "@")'
  })
  assert.equal(issues[1].file, null)
  assert.match(issues[1].message, /didn't find a database entry for 'missing'/)
  assert.equal(issues[2].key, 'good')
  assert.equal(issues[2].file, 'refs.bib')
  assert.equal(issues[3].key, 'nojournal')
})

test('entry lines are found by key', () => {
  assert.equal(findEntryLine(BIB, 'good'), 1)
  assert.equal(findEntryLine(BIB, 'nojournal'), 7)
  assert.equal(findEntryLine(BIB, 'no'), null)
  assert.equal(findEntryLine('@misc{a.b+c,\n}', 'a.b+c'), 1)
})

test('bibIssues reads the .blg, resolves .bib files and locates keyed warnings', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-biblog-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = path.join(directory, 'source')
  const out = path.join(directory, 'out')
  await mkdir(source)
  await mkdir(out)
  await writeFile(path.join(source, 'refs.bib'), BIB)
  assert.deepEqual(await bibIssues({ outDir: out, base: 'main', dirs: [source] }), [])

  await writeFile(path.join(out, 'main.blg'), BIBTEX_BLG)
  const bib = path.join(source, 'refs.bib')
  const issues = await bibIssues({ outDir: out, base: 'main', dirs: [source] })
  assert.deepEqual(issues.map(({ severity, file, line }) => [severity, file, line]), [
    ['error', bib, 13], ['warning', null, null], ['warning', bib, 1], ['warning', bib, 7], ['warning', bib, 4]
  ])
  assert.ok(issues.every((issue) => issue.source === 'bibtex' && !('key' in issue)))

  // A .bib outside the searched folders (found by kpsewhich) gets no location.
  await writeFile(path.join(out, 'main.blg'), 'Database file #1: tree.bib\nI was expecting a `,\' or a `}\'---line 3 of file tree.bib\n')
  assert.deepEqual((await bibIssues({ outDir: out, base: 'main', dirs: [source] })).map(({ file, line }) => [file, line]), [[null, null]])
  await writeFile(path.join(out, 'main.blg'), BIBTEX_BLG)

  // keep() hides warnings only.
  const errorsOnly = await bibIssues({ outDir: out, base: 'main', dirs: [source], keep: () => false })
  assert.deepEqual(errorsOnly.map(({ severity }) => severity), ['error'])

  await writeFile(path.join(out, 'main.blg'), BIBER_BLG)
  const biber = await bibIssues({ outDir: out, base: 'main', dirs: [source] })
  assert.deepEqual(biber.map(({ severity, file, line }) => [severity, file, line]), [
    ['error', bib, 13], ['warning', null, null], ['warning', bib, 1], ['warning', bib, 7]
  ])
})

test('the editor labels bibliography diagnostics and opens .bib locations', () => {
  assert.equal(issueLabel({ severity: 'error' }), 'Error')
  assert.equal(issueLabel({ severity: 'warning', source: 'biber' }), 'Biber warning')
  assert.equal(issueLabel({ severity: 'error', source: 'bibtex' }), 'BibTeX error')
  assert.equal(openableLocation('refs.bib', 3), true)
  assert.equal(openableLocation('chapters/a.tex', 3), true)
  assert.equal(openableLocation('/tmp/refs.bib', 3), false)
  assert.equal(openableLocation('../refs.bib', 3), false)
  assert.equal(openableLocation('refs.bib', null), false)
  assert.equal(openableLocation('notes.txt', 1), false)
})

test('a direct build lists BibTeX problems from the .blg', async (t) => {
  const { tools } = await detectTools()
  if (!tools.pdflatex || !tools.bibtex) return t.skip('pdfLaTeX and BibTeX required')
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-biblog-build-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = path.join(directory, 'source')
  await mkdir(source)
  await writeFile(path.join(source, 'refs.bib'), BIB)
  await writeFile(path.join(source, 'main.tex'), String.raw`\documentclass{article}
\begin{document}
\cite{good} \cite{nojournal} \cite{missing}
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`)
  for (const useLatexmk of tools.latexmk ? [false, true] : [false]) {
    const result = await buildSnapshot(path.join(directory, 'builds'), source, 'main.tex', undefined,
      { engine: 'pdflatex', useLatexmk })
    const bib = result.issues.filter((issue) => issue.source === 'bibtex')
    assert.ok(bib.some(({ file, line, message }) => file === 'refs.bib' && line === 7 && /empty journal/.test(message)),
      JSON.stringify(result.issues))
    assert.ok(bib.some(({ message }) => /database entry for "missing"/.test(message)), `latexmk: ${useLatexmk}`)
  }
})

test('log filter: badbox modes, per-tool patterns, errors always kept', () => {
  const over = { severity: 'badbox', message: 'Overfull \\hbox (3.0pt too wide)' }
  const under = { severity: 'badbox', message: 'Underfull \\hbox (badness 10000)' }
  const font = { severity: 'warning', message: 'Font shape `OT1/cmr/m/n' }
  const bib = { severity: 'warning', message: 'empty journal', source: 'bibtex' }
  const error = { severity: 'error', message: 'Font shape undefined' }
  const kept = (settings, issues) => issues.filter(issueFilter(settings).keep)
  const all = [over, under, font, bib, error]
  assert.deepEqual(kept({}, all), all)
  assert.deepEqual(kept({ logBadboxes: 'overfull' }, all), [over, font, bib, error])
  assert.deepEqual(kept({ logBadboxes: 'underfull' }, all), [under, font, bib, error])
  assert.deepEqual(kept({ logBadboxes: 'none' }, all), [font, bib, error])
  assert.deepEqual(kept({ logLatexExclude: 'Font|Overfull' }, all), [under, bib, error])
  assert.deepEqual(kept({ logBibtexExclude: '^empty' }, all), [over, under, font, error])
  assert.deepEqual(kept({ logBiberExclude: '^empty' }, all), all)
  const broken = issueFilter({ logLatexExclude: '(' , logBiberExclude: ' ' })
  assert.equal(broken.problems.length, 1)
  assert.match(broken.problems[0].message, /LaTeX is not a valid regular expression/)
  assert.ok(all.every(broken.keep))
})

test('hidden badboxes do not use up the diagnostic limit', () => {
  const log = [
    ...Array.from({ length: 250 }, (_, i) => `Underfull \\hbox (badness 10000) in paragraph at lines ${i + 1}--${i + 2}`),
    'LaTeX Warning: Reference `x' + "'" + ' on page 1 undefined on input line 300.'
  ].join('\n')
  assert.equal(parseLog(log).filter(({ severity }) => severity === 'warning').length, 0)
  const { keep } = issueFilter({ logBadboxes: 'none' })
  const issues = parseLog(log, { keep })
  assert.deepEqual(issues.map(({ severity }) => severity), ['warning'])
})

test('errors are listed however many warnings come first', async (t) => {
  const box = (_, i) => `Overfull \\hbox (${i + 1}.0pt too wide) in paragraph at lines ${i + 1}--${i + 2}`
  const errors = Array.from({ length: 250 }, (_, i) => `./main.tex:${i + 1}: Undefined control sequence.`)
  const issues = parseLog([...Array.from({ length: 260 }, box), ...errors].join('\n'))
  assert.equal(issues.filter(({ severity }) => severity === 'error').length, 250)
  assert.equal(issues.filter(({ severity }) => severity === 'badbox').length, 200)

  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-biblog-cap-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const lines = [
    '[0] Config.pm:328> INFO - This is Biber 2.21',
    ...Array.from({ length: 60 }, (_, i) => `[1] Biber.pm:1> WARN - Warning ${i}`),
    ...Array.from({ length: 60 }, (_, i) => `[1] Biber.pm:1> ERROR - Error ${i}`)
  ]
  await writeFile(path.join(directory, 'main.blg'), lines.join('\n'))
  const bib = await bibIssues({ outDir: directory, base: 'main', dirs: [] })
  assert.equal(bib.filter(({ severity }) => severity === 'error').length, 60)
  assert.equal(bib.filter(({ severity }) => severity === 'warning').length, 50)
})

test('a build follows the log settings and reports a broken pattern', async (t) => {
  const { tools } = await detectTools()
  if (!tools.pdflatex) return t.skip('pdfLaTeX required')
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-logfilter-build-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = path.join(directory, 'source')
  await mkdir(source)
  await writeFile(path.join(source, 'main.tex'), String.raw`\documentclass{article}
\begin{document}
\hbox to 10pt{Much too wide for ten points}
See \ref{nowhere}.
\end{document}
`)
  const build = (settings) => buildSnapshot(path.join(directory, 'builds'), source, 'main.tex', undefined,
    { engine: 'pdflatex', useLatexmk: false, ...settings })
  const plain = await build({})
  assert.ok(plain.issues.some(({ severity }) => severity === 'badbox'), JSON.stringify(plain.issues))
  assert.ok(plain.issues.some(({ message }) => /nowhere/.test(message)))
  const filtered = await build({ logBadboxes: 'none', logLatexExclude: 'nowhere', logBibtexExclude: '[' })
  assert.ok(filtered.revision, filtered.error)
  assert.ok(!filtered.issues.some(({ severity, message }) => severity === 'badbox' || /nowhere/.test(message)))
  assert.match(filtered.issues[0].message, /BibTeX is not a valid regular expression/)
})

test('raw TeX log lines are classified for highlighting', () => {
  // Excerpt from a pdfTeX 2026 log built with -file-line-error.
  const log = [
    '(./main.tex',
    'LaTeX2e <2025-11-01>',
    './main.tex:4: Undefined control sequence.',
    'l.4 \\foo',
    '        bar',
    'The control sequence at the end of the top line',
    '',
    'Package hyperref Warning: Token not allowed in a PDF string (Unicode):',
    '(hyperref)                removing `math shift\' on input line 7.',
    '',
    'Overfull \\hbox (3.0pt too wide) in paragraph at lines 9--10',
    '! Missing $ inserted.',
    'Package natbib Info: something',
    'LaTeX Warning: There were undefined references.',
    'Output written on main.pdf (1 page, 1234 bytes).',
    'No pages of output.'
  ].join('\n')
  assert.deepEqual(classifyLogLines(log).kinds, [
    'plain', 'plain', 'error', 'context', 'context', 'plain', 'plain',
    'warning', 'warning', 'plain', 'badbox', 'error', 'info', 'warning', 'info', 'error'
  ])
  assert.deepEqual(classifyLogLines('').kinds, ['plain'])
})

test('the raw log keeps its exact text and groups highlighted lines', (t) => {
  const fake = {
    createTextNode: (text) => ({ kind: 'text', textContent: text }),
    createElement: () => ({ kind: 'span', className: '', textContent: '' })
  }
  globalThis.document = fake
  t.after(() => { delete globalThis.document })
  let children = []
  const element = { replaceChildren: (...nodes) => { children = nodes } }
  const text = 'a\n! Bad <b>\nl.3 x\n  y\nb\n'
  renderLog(element, text)
  assert.equal(children.map(({ textContent }) => textContent).join(''), text)
  assert.deepEqual(children.map(({ className }) => className ?? null),
    [null, 'log-error', 'log-context', null])
})

test('build notifications: off by default, errors or warnings, with the first message', () => {
  const warning = { severity: 'warning', file: 'main.tex', line: 4, message: 'Reference `x\' undefined' }
  const error = { severity: 'error', file: 'chapters/a.tex', line: 12, message: 'Undefined control sequence.' }
  const failed = { completedStatus: 'failed', issues: [error, { ...error, line: 13 }, warning], error: 'x' }
  const warned = { completedStatus: 'ready', issues: [warning], error: null }
  assert.equal(buildNotification(failed, 'paper/main.tex', undefined), null)
  assert.equal(buildNotification(failed, 'paper/main.tex', 'off'), null)
  assert.deepEqual(buildNotification(failed, 'paper/main.tex', 'errors'), {
    title: 'LaTeX build failed · main.tex',
    body: 'chapters/a.tex:12: Undefined control sequence. (and 1 more)',
    key: 'LaTeX build failed · main.tex\nchapters/a.tex:12: Undefined control sequence. (and 1 more)'
  })
  assert.equal(buildNotification(warned, 'main.tex', 'errors'), null)
  const stopped = { completedStatus: 'failed', stopped: true, issues: [], error: 'Build stopped.' }
  assert.equal(buildNotification(stopped, 'main.tex', 'errors'), null)
  assert.equal(buildNotification(stopped, 'main.tex', 'warnings'), null)
  assert.equal(buildNotification(warned, 'main.tex', 'warnings').title, 'LaTeX build: 1 warning · main.tex')
  const bare = buildNotification({ completedStatus: 'failed', issues: [], error: 'pdflatex is not installed.' }, 'main.tex', 'errors')
  assert.equal(bare.body, 'pdflatex is not installed.')
  const long = buildNotification({ completedStatus: 'failed', issues: [{ ...error, file: null, message: 'x'.repeat(500) }] }, 'main.tex', 'errors')
  assert.equal(long.body.length, 200)
})

test('build notifications are not repeated until a clean build', async () => {
  const shown = []
  const orca = { host: { call: async (method, params) => { shown.push([method, params.title]) } } }
  const session = {
    root: 'main.tex', settings: { logNotify: 'errors' }, signal: new AbortController().signal,
    state: { completedStatus: 'failed', issues: [{ severity: 'error', file: null, line: null, message: 'Boom' }] },
    buildState() { return this.state }
  }
  await notifyBuild(orca, session)
  await notifyBuild(orca, session)
  assert.equal(shown.length, 1)
  assert.deepEqual(shown[0], ['notifications.show', 'LaTeX build failed · main.tex'])
  const failing = session.state
  session.state = { completedStatus: 'ready', issues: [] }
  await notifyBuild(orca, session)
  session.state = failing
  await notifyBuild(orca, session)
  assert.equal(shown.length, 2)
  // A host failure is logged, not thrown.
  const logged = []
  session.state = { completedStatus: 'failed', issues: [], error: 'Other' }
  await notifyBuild({ host: { call: async () => { throw new Error('denied') } }, log: (m) => logged.push(m) }, session)
  assert.match(logged[0], /denied/)
})

test('a session reports each finished build to onBuilt', async (t) => {
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-onbuilt-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const source = path.join(directory, 'source')
  await mkdir(source)
  await writeFile(path.join(source, 'main.tex'), '\\documentclass{article}\\begin{document}\\undefinedmacro\\end{document}\n')
  const session = new Session({ workspace: { path: source }, root: 'main.tex', directory: path.join(directory, 'data'),
    settings: { autoCompile: false, texBinDir: path.join(directory, 'no-tex') } })
  await session.open({ build: false })
  t.after(() => session.close())
  const seen = []
  session.onBuilt = () => seen.push(session.buildState())
  session.pending = { automatic: false, due: Date.now() }
  await session.build()
  assert.equal(seen.length, 1)
  assert.equal(seen[0].completedStatus, 'failed')
  assert.equal(seen[0].buildNumber, 1)
})
