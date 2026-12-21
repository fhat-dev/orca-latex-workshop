import assert from 'node:assert/strict'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { buildSnapshot } from '../worker/build.mjs'
import { bibIssues, findEntryLine, parseBiberLog, parseBibtexLog } from '../worker/log/biblog.mjs'
import { detectTools } from '../worker/tools.mjs'
import { issueLabel, openableLocation } from '../editor/features/log-view.js'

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
  assert.equal(aux[0].severity, 'error')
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
