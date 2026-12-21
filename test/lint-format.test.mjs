import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bibFormatOptions, BibParseError, formatBibtex, parseBibtex } from '../worker/format/bibtex.mjs'
import { formatOnSave, registerFormatHooks } from '../worker/format/hooks.mjs'

const SAMPLE = `% My references, mail me at a@b.org
@String{jan = "January"}
@Article{Zeta2020,
    Title = "A {"}quoted{"} title",
  author={Doe, J. and {Smith}, K.},  year = 2020, month = jan # " 1st",
}

@comment{ignored @book{x}}
@book(alpha, title = {Alpha}, year = {1999},)
@misc{zeta2020, title={Dup}}
@misc{empty}
`

test('bib parser keeps text, raw blocks and entries', () => {
  const items = parseBibtex(SAMPLE)
  assert.deepEqual(items.map((item) => item.kind), ['text', 'raw', 'text', 'entry', 'text', 'raw', 'text', 'entry', 'text', 'entry', 'text', 'entry', 'text'])
  const article = items[3]
  assert.equal(article.key, 'Zeta2020')
  assert.deepEqual(article.fields.map((field) => field.name), ['Title', 'author', 'year', 'month'])
  assert.deepEqual(article.fields[3].parts, [{ kind: 'macro', text: 'jan' }, { kind: 'quotes', text: ' 1st' }])
  assert.deepEqual(article.fields[0].parts, [{ kind: 'quotes', text: 'A {"}quoted{"} title' }])
  assert.equal(items[7].key, 'alpha')
})

test('default bib format: one field per line, lowercase, braces', () => {
  assert.equal(formatBibtex(SAMPLE, bibFormatOptions({})), `% My references, mail me at a@b.org

@String{jan = "January"}

@article{Zeta2020,
  title = {A {"}quoted{"} title},
  author = {Doe, J. and {Smith}, K.},
  year = 2020,
  month = jan # { 1st}
}

@comment{ignored @book{x}}

@book{alpha,
  title = {Alpha},
  year = {1999}
}

@misc{zeta2020,
  title = {Dup}
}

@misc{empty}
`)
})

test('formatting is stable', () => {
  const options = bibFormatOptions({ bibFormatSortBy: 'year-desc,key', bibFormatOptions: 'align=true' })
  const once = formatBibtex(SAMPLE, options)
  assert.equal(formatBibtex(once, options), once)
})

test('bib sort, first fields, alignment, case, quotes and duplicates', () => {
  const options = bibFormatOptions({
    bibFormatSortBy: 'year-desc, key',
    bibFormatFirstFields: 'year title',
    bibFormatOptions: 'align=true, trailingComma=true, indent=4, duplicates=comment, surround=quotes, case=upper, bogus=1'
  })
  assert.equal(options.indent, '    ')
  const result = formatBibtex(SAMPLE, options)
  assert.equal(result, `% My references, mail me at a@b.org

@String{jan = "January"}

@ARTICLE{Zeta2020,
    YEAR   = 2020,
    TITLE  = "A {"}quoted{"} title",
    AUTHOR = "Doe, J. and {Smith}, K.",
    MONTH  = jan # " 1st",
}

@comment{ignored @book{x}}

@BOOK{alpha,
    YEAR  = "1999",
    TITLE = "Alpha",
}

@MISC{empty}

@comment{@MISC{zeta2020,
    TITLE = "Dup",
}}
`)
})

test('a value with a top-level quote stays in braces when quotes are asked for', () => {
  const result = formatBibtex('@misc{a, title = {say "hi"}}', bibFormatOptions({ bibFormatOptions: 'surround=quotes' }))
  assert.match(result, /title = \{say "hi"\}/)
})

test('bib format keeps CRLF line endings and a byte order mark', () => {
  const result = formatBibtex('\uFEFF@misc{a,title={T}}\r\n', bibFormatOptions({}))
  assert.equal(result, '\uFEFF@misc{a,\r\n  title = {T}\r\n}\r\n')
})

test('unparseable bib text throws a located error', () => {
  assert.throws(() => formatBibtex('@misc{a,\n title = {open\n', {}), (error) => error instanceof BibParseError && /line 2/.test(error.message))
  assert.throws(() => formatBibtex('@misc{a, title {x}}', {}), /Expected "="/)
})

test('format on save only touches .bib files when turned on', () => {
  const text = '@misc{a,title={T}}'
  assert.equal(formatOnSave({ path: 'refs.bib', text }, {}), null)
  assert.equal(formatOnSave({ path: 'main.tex', text }, { bibFormatOnSave: true }), null)
  assert.equal(formatOnSave({ path: 'refs.bib', text }, { bibFormatOnSave: true }), '@misc{a,\n  title = {T}\n}\n')
  assert.equal(formatOnSave({ path: 'refs.bib', text: '@misc{a,\n  title = {T}\n}\n' }, { bibFormatOnSave: true }), null)
  const logs = []
  assert.equal(formatOnSave({ path: 'refs.BIB', text: '@misc{a, title={' }, { bibFormatOnSave: true }, (line) => logs.push(line)), null)
  assert.match(logs[0], /Did not format refs\.BIB: Unbalanced braces/)
})

test('the save hook passes or rewrites the event', async () => {
  let handler
  const orca = { hooks: { on: (name, fn) => { assert.equal(name, 'editor.save.before'); handler = fn; return { dispose() {} } } }, log() {} }
  let settings = { bibFormatOnSave: true }
  registerFormatHooks(orca, () => settings)
  const next = (event) => ({ continued: event })
  const event = { workspaceId: 'w', path: '/w/refs.bib', text: '@misc{a,title={T}}' }
  assert.deepEqual(await handler(event, next), { continued: { ...event, text: '@misc{a,\n  title = {T}\n}\n' } })
  settings = {}
  assert.deepEqual(await handler(event, next), { continued: undefined })
})
