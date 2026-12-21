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

test('format on save only touches .bib files when turned on', async () => {
  const text = '@misc{a,title={T}}'
  assert.equal(await formatOnSave({ path: 'refs.bib', text }, {}), null)
  assert.equal(await formatOnSave({ path: 'main.tex', text }, { bibFormatOnSave: true }), null)
  assert.equal(await formatOnSave({ path: 'refs.bib', text }, { bibFormatOnSave: true }), '@misc{a,\n  title = {T}\n}\n')
  assert.equal(await formatOnSave({ path: 'refs.bib', text: '@misc{a,\n  title = {T}\n}\n' }, { bibFormatOnSave: true }), null)
  const logs = []
  assert.equal(await formatOnSave({ path: 'refs.BIB', text: '@misc{a, title={' }, { bibFormatOnSave: true }, (line) => logs.push(line)), null)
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

test('tex fixes: quotes and math outside protected text', async () => {
  const { fixTex, texFixes } = await import('../worker/format/tex-fixes.mjs')
  const all = texFixes('quotes, inline-math display-math')
  const cases = [
    ['He said "hello" and $x+1$ then $$y$$.', "He said ``hello'' and \\(x+1\\) then \\[y\\]."],
    ['Cost \\$5 and $a$ % "comment" $b\n\nNext "para".', "Cost \\$5 and \\(a\\) % \"comment\" $b\n\nNext ``para''."],
    ['\\verb|"x" $y$| and "ok".', "\\verb|\"x\" $y$| and ``ok''."],
    ['\\begin{verbatim}\n"a" $b$\n\\end{verbatim}\nThen $c$.', '\\begin{verbatim}\n"a" $b$\n\\end{verbatim}\nThen \\(c\\).'],
    ['Odd $a$ $b.\n\nFine $c$.', 'Odd $a$ $b.\n\nFine \\(c\\).'],
    ['\\href{http://x/"a"}{"text"} \\label{a"b}', "\\href{http://x/\"a\"}{``text''} \\label{a\"b}"],
    ['Gr"o"se', 'Gr"o"se'],
    ['$a$$b$', '$a$$b$'],
    ['$x = "y"$ and "z"', "\\(x = \"y\"\\) and ``z''"]
  ]
  for (const [input, output] of cases) assert.equal(fixTex(input, all), output, input)
  assert.equal(fixTex('"a" $b$ $$c$$', texFixes('inline-math')), '"a" \\(b\\) $$c$$')
  assert.equal(fixTex('"a" $b$ $$c$$', texFixes('display-math')), '"a" $b$ \\[c\\]')
  assert.equal(fixTex('"a" $b$', texFixes('')), '"a" $b$')
  // babel shorthands make " active: leave quotes alone.
  const german = '\\usepackage[ngerman]{babel}\n"Gut" $x$'
  assert.equal(fixTex(german, all), '\\usepackage[ngerman]{babel}\n"Gut" \\(x\\)')
})

test('tex format on save: fixes, then tex-fmt, and failures keep the text', async () => {
  const logs = []
  const log = (line) => logs.push(line)
  const settings = { formatTexOnSave: 'quotes, tex-fmt' }
  let seenFolder
  const texFmt = async (text, folder) => { seenFolder = folder; return text.toUpperCase() }
  assert.equal(await formatOnSave({ path: '/w/a.tex', text: '"a"\r\n' }, settings, log, { texFmt }), "``A''\r\n")
  assert.equal(seenFolder, '/w')
  await formatOnSave({ path: 'a.tex', text: 'x' }, settings, log, { texFmt, folder: '/tree/paper' })
  assert.equal(seenFolder, '/tree/paper')
  assert.equal(await formatOnSave({ path: '/w/a.tex', text: '"a"' }, {}, log, { texFmt }), null)
  const failing = async () => { throw new Error('boom') }
  assert.equal(await formatOnSave({ path: '/w/a.tex', text: '"a"' }, settings, log, { texFmt: failing }), "``a''")
  assert.match(logs.at(-1), /Did not run tex-fmt on \/w\/a\.tex: boom/)
  assert.equal(await formatOnSave({ path: '/w/a.sty', text: '"a"' }, settings, log, { texFmt }), null)
})

test('runTexFmt pipes the text through tex-fmt --stdin in the file\'s folder', { skip: process.platform === 'win32' }, async (t) => {
  const { chmod, mkdtemp, realpath, rm, writeFile } = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const { runTexFmt } = await import('../worker/format/hooks.mjs')
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-texfmt-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const tool = path.join(directory, 'tex-fmt')
  await writeFile(tool, `#!${process.execPath}\nif (process.argv[2] !== '--stdin') process.exit(3)\nlet s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(s.trim()+'\\n% '+process.cwd()+'\\n'))\n`)
  await chmod(tool, 0o755)
  assert.equal(await runTexFmt('x  ', directory, {}, { path: tool }), `x\n% ${directory}\n`)
  await assert.rejects(runTexFmt('x', directory, {}, { path: null }), /tex-fmt is not installed/)
  await writeFile(tool, `#!${process.execPath}\nprocess.stderr.write('bad input\\n');process.exit(1)\n`)
  await assert.rejects(runTexFmt('x', directory, {}, { path: tool }), /tex-fmt failed: bad input/)
})

test('large non-ASCII tex-fmt output comes back whole, and cut-off output fails', { skip: process.platform === 'win32', timeout: 20_000 }, async (t) => {
  const { chmod, mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const { runTexFmt } = await import('../worker/format/hooks.mjs')
  const { runTool } = await import('../worker/lint/tools.mjs')
  const directory = await mkdtemp(path.join(os.tmpdir(), 'orca-latex-texfmt-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const tool = path.join(directory, 'tex-fmt')
  // Pass-through: multi-byte characters get split across pipe chunks.
  await writeFile(tool, `#!${process.execPath}\nprocess.stdin.pipe(process.stdout)\n`)
  await chmod(tool, 0o755)
  const text = '✓'.repeat(200_000) + '\n' + 'é'.repeat(3_000_000)
  const output = await runTexFmt(text, directory, {}, { path: tool })
  assert.equal(output.length, text.length)
  assert.equal(output, text)
  // Output past the limit is reported, never returned as if complete.
  const cut = await runTool(tool, [], { input: 'abcdef', outputLimit: 3 })
  assert.equal(cut.truncated, true)
  assert.equal(cut.stdout, 'abc')
  await writeFile(tool, `#!${process.execPath}\nprocess.stdout.write('x'.repeat(${12 * 1024 * 1024}))\n`)
  await assert.rejects(runTexFmt('short', directory, {}, { path: tool }), /more than the plugin reads/)
})

test('the save hook finds the folder of a worktree-relative path', async () => {
  const path = await import('node:path')
  const { fileFolder } = await import('../worker/format/hooks.mjs')
  const root = path.resolve('/w/tree')
  const orca = { host: { async call(method) { assert.equal(method, 'workspace.list'); return { workspaces: [{ id: 'ws', path: root, hostId: 'local' }] } } } }
  assert.equal(await fileFolder(orca, { workspaceId: 'ws', path: 'paper/main.tex' }), path.join(root, 'paper'))
  assert.equal(await fileFolder(orca, { workspaceId: 'ws', path: path.join(root, 'a.tex') }), root)
  assert.equal(await fileFolder(orca, { workspaceId: 'other', path: 'main.tex' }), undefined)
  assert.equal(await fileFolder(orca, { workspaceId: 'ws', path: '../escape.tex' }), undefined)
  assert.equal(await fileFolder(orca, { workspaceId: null, path: 'main.tex' }), undefined)
})

test('parenthesised @string and @preamble keep parentheses inside strings and groups', () => {
  const options = bibFormatOptions({})
  const input = '@string(foo = "a)b")\n@preamble( "see (a) here" )\n@string(bar = {x)y})\n@misc(k, title = "t(1)")\n'
  assert.equal(formatBibtex(input, options),
    '@string(foo = "a)b")\n\n@preamble( "see (a) here" )\n\n@string(bar = {x)y})\n\n@misc{k,\n  title = {t(1)}\n}\n')
  assert.throws(() => formatBibtex('@string(foo = "a"', options), /Unbalanced parentheses/)
})

test('an entry commented out with % stays commented out', () => {
  const input = '% @article{old, title={Old}}\n%   author = {X}}\n@misc{new, title={New}}\n'
  assert.equal(formatBibtex(input, bibFormatOptions({})),
    '% @article{old, title={Old}}\n%   author = {X}}\n\n@misc{new,\n  title = {New}\n}\n')
})

test('tex fixes leave code environments alone, including ones the file defines', async () => {
  const { fixTex, texFixes, definedCodeEnvironments } = await import('../worker/format/tex-fixes.mjs')
  const all = texFixes('quotes, inline-math, display-math')
  const code = [
    '\\begin{luacode*}\ntex.print("hello")\n\\end{luacode*}',
    '\\begin{pycode}\nprint("hi $x$")\n\\end{pycode}',
    '\\begin{tcblisting}{}\n"a" $b$\n\\end{tcblisting}'
  ]
  for (const body of code) assert.equal(fixTex(`${body}\nThen "q" $c$.`, all), `${body}\nThen \`\`q'' \\(c\\).`, body)
  const defined = [
    '\\lstnewenvironment{python}{}{}',
    '\\newminted{ruby}{}',
    '\\newminted[sh]{bash}{}',
    '\\NewDocumentEnvironment{raw}{+b}{}{}',
    '\\DefineVerbatimEnvironment{Code}{Verbatim}{}'
  ].join('\n')
  assert.deepEqual([...definedCodeEnvironments(defined)].sort(), ['Code', 'python', 'raw', 'rubycode', 'sh'])
  for (const env of ['python', 'rubycode', 'sh', 'raw', 'Code']) {
    const body = `\\begin{${env}}\nprint("x $y$")\n\\end{${env}}`
    assert.equal(fixTex(`${defined}\n${body}`, all), `${defined}\n${body}`, env)
  }
  // A b-less document environment is ordinary text.
  assert.equal(fixTex('\\NewDocumentEnvironment{note}{m}{}{}\n\\begin{note}{x} "a" \\end{note}', all), "\\NewDocumentEnvironment{note}{m}{}{}\n\\begin{note}{x} ``a'' \\end{note}")
})

test('tex fixes split CRLF text into paragraphs', async () => {
  const { fixTex, texFixes } = await import('../worker/format/tex-fixes.mjs')
  assert.equal(fixTex('a $x$ b\r\n\r\nc $y\r\n', texFixes('inline-math')), 'a \\(x\\) b\r\n\r\nc $y\r\n')
  assert.equal(fixTex('a $x$ b\r\n \r\nc $y\r\n', texFixes('inline-math')), 'a \\(x\\) b\r\n \r\nc $y\r\n')
})

test('code environment detection is fast on long whitespace runs', async () => {
  const { definedCodeEnvironments } = await import('../worker/format/tex-fixes.mjs')
  const started = Date.now()
  definedCodeEnvironments('\\newminted' + ' '.repeat(80_000) + 'x')
  assert.ok(Date.now() - started < 500)
})
