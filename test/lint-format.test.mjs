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

@MISC{zeta2020,
    TITLE = "Dup",
}

@comment{ignored @book{x}}

@BOOK{alpha,
    YEAR  = "1999",
    TITLE = "Alpha",
}

@MISC{empty}
`)
})

test('duplicates=comment hides repeated entries from BibTeX and keeps keys that differ in case', () => {
  const options = bibFormatOptions({ bibFormatOptions: 'duplicates=comment' })
  assert.equal(formatBibtex('@misc{A, title={1}}\n@misc{a, title={2}}\n@misc{A, title={3}}\n', options),
    '@misc{A,\n  title = {1}\n}\n\n@misc{a,\n  title = {2}\n}\n\n@comment{misc{A,\n  title = {3}\n}}\n')
  // BibTeX would still read the @ in the address.
  assert.doesNotMatch(formatBibtex('@misc{A}\n@misc{A, note={x@y.org}}\n', options), /@comment/)
  // The entry in use stays the first one, even when a repeated one would sort before it.
  assert.equal(formatBibtex('@misc{A, year=2}\n@misc{A, year=1}\n', { ...options, sortBy: ['year'] }),
    '@misc{A,\n  year = 2\n}\n\n@comment{misc{A,\n  year = 1\n}}\n')
})

test('bib sorting keeps crossref parents after their children', () => {
  const input = '@inproceedings{z, crossref={P}, year=2009}\n@inproceedings{y, crossref={p}, year=2008}\n@proceedings{p, year=2011}\n@misc{q, year=2010}\n'
  const keys = (sortBy) => {
    const options = bibFormatOptions({ bibFormatSortBy: sortBy })
    const once = formatBibtex(input, options)
    assert.equal(formatBibtex(once, options), once)
    return [...once.matchAll(/@\w+\{(\w)/g)].map((match) => match[1]).join('')
  }
  assert.equal(keys('year-desc'), 'qzyp')
  assert.equal(keys('key'), 'qyzp')
  // A cycle loses nothing.
  assert.equal(formatBibtex('@misc{a, crossref=b}\n@misc{b, crossref=a}\n', bibFormatOptions({ bibFormatSortBy: 'key' })).match(/@misc/g).length, 2)
})

test('bib sorting keeps comments with their entries and the file header at the top', () => {
  const options = bibFormatOptions({ bibFormatSortBy: 'key' })
  const input = '% Encoding: UTF-8\n\n% about b\n@misc{b} % note on b\n@misc{a}\n'
  const output = '% Encoding: UTF-8\n\n@misc{a}\n\n% about b\n@misc{b} % note on b\n'
  assert.equal(formatBibtex(input, options), output)
  assert.equal(formatBibtex(output, options), output)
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
    ['$a$$b$', '\\(a\\)\\(b\\)'],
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
  const projectText = async () => ''
  let seenFolder
  const texFmt = async (text, folder) => { seenFolder = folder; return text.toUpperCase() }
  assert.equal(await formatOnSave({ path: '/w/a.tex', text: '"a"\r\n' }, settings, log, { texFmt, projectText }), "``A''\r\n")
  assert.equal(seenFolder, '/w')
  await formatOnSave({ path: 'a.tex', text: 'x' }, settings, log, { texFmt, projectText, folder: '/tree/paper' })
  assert.equal(seenFolder, '/tree/paper')
  assert.equal(await formatOnSave({ path: '/w/a.tex', text: '"a"' }, {}, log, { texFmt, projectText }), null)
  const failing = async () => { throw new Error('boom') }
  assert.equal(await formatOnSave({ path: '/w/a.tex', text: '"a"' }, settings, log, { texFmt: failing, projectText }), "``a''")
  assert.match(logs.at(-1), /Did not run tex-fmt on \/w\/a\.tex: boom/)
  assert.equal(await formatOnSave({ path: '/w/a.sty', text: '"a"' }, settings, log, { texFmt, projectText }), null)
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
  assert.equal(await runTexFmt('x  ', directory, {}, { path: tool }, { timeoutMs: 60_000 }), `x\n% ${directory}\n`)
  await assert.rejects(runTexFmt('x', directory, {}, { path: null }), /tex-fmt is not installed/)
  await writeFile(tool, `#!${process.execPath}\nprocess.stderr.write('bad input\\n');process.exit(1)\n`)
  await assert.rejects(runTexFmt('x', directory, {}, { path: tool }, { timeoutMs: 60_000 }), /tex-fmt failed: bad input/)
})

test('large non-ASCII tex-fmt output comes back whole, and cut-off output fails', { skip: process.platform === 'win32', timeout: 120_000 }, async (t) => {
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
  const output = await runTexFmt(text, directory, {}, { path: tool }, { timeoutMs: 60_000 })
  assert.equal(output.length, text.length)
  assert.equal(output, text)
  // Output past the limit is reported, never returned as if complete.
  const cut = await runTool(tool, [], { input: 'abcdef', outputLimit: 3 })
  assert.equal(cut.truncated, true)
  assert.equal(cut.stdout, 'abc')
  await writeFile(tool, `#!${process.execPath}\nprocess.stdout.write('x'.repeat(${12 * 1024 * 1024}))\n`)
  await assert.rejects(runTexFmt('short', directory, {}, { path: tool }, { timeoutMs: 60_000 }), /more than the plugin reads/)
})

test('the save hook finds the folder of a worktree-relative path', async () => {
  const path = await import('node:path')
  const { fileLocation } = await import('../worker/format/hooks.mjs')
  const root = path.resolve('/w/tree')
  const orca = { host: { async call(method) { assert.equal(method, 'workspace.list'); return { workspaces: [{ id: 'ws', path: root, hostId: 'local' }] } } } }
  assert.deepEqual(await fileLocation(orca, { workspaceId: 'ws', path: 'paper/main.tex' }), { folder: path.join(root, 'paper'), worktree: root })
  assert.deepEqual(await fileLocation(orca, { workspaceId: 'ws', path: path.join(root, 'a.tex') }), { folder: root, worktree: root })
  assert.deepEqual(await fileLocation(orca, { workspaceId: 'other', path: 'main.tex' }), {})
  assert.deepEqual(await fileLocation(orca, { workspaceId: 'ws', path: '../escape.tex' }), {})
  assert.deepEqual(await fileLocation(orca, { workspaceId: null, path: 'main.tex' }), {})
  assert.deepEqual(await fileLocation(orca, { workspaceId: null, path: path.join(root, 'a.tex') }), { folder: root })
})

test('the save hook finds a worktree by the repo::path id Orca sends with a save', async () => {
  const path = await import('node:path')
  const { fileLocation } = await import('../worker/format/hooks.mjs')
  const root = path.resolve('/w/tree')
  const row = { id: 'identity:wt2:local:1', projectId: 'repo', path: root, hostId: 'local' }
  const orca = { host: { async call() { return { workspaces: [{ ...row, id: 'identity:wt2:local:2', path: path.resolve('/w/other') }, row] } } } }
  assert.deepEqual(await fileLocation(orca, { workspaceId: `repo::${root}`, path: 'paper/main.tex' }), { folder: path.join(root, 'paper'), worktree: root })
  assert.deepEqual(await fileLocation(orca, { workspaceId: `other::${root}`, path: 'main.tex' }), {})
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
    '% @article{old, title={Old}}\n%   author = {X}}\n@misc{new,\n  title = {New}\n}\n')
})

test('tex fixes leave code, options, pictures and unknown commands alone', async () => {
  const { fixTex, texFixes } = await import('../worker/format/tex-fixes.mjs')
  const all = texFixes('quotes, inline-math, display-math')
  const same = [
    '\\begin{luacode*}\ntex.print("hello")\n\\end{luacode*}',
    '\\begin{SaveVerbatim}{x}\necho $a$ "b" }\n\\end{SaveVerbatim}',
    '\\begin{tcblisting}{}\n"a" $b$\n\\end{tcblisting}',
    '\\begin{python}\nprint("x $y$")\n\\end{python}',
    '\\begin{tikzcd} A \\arrow[r, "f"] & $B$ \\end{tikzcd}',
    '\\begin{tikzpicture}\\draw ($(a)!0.5!(b)$) edge ["x"] (b);\\end{tikzpicture}',
    '\\tikz \\draw ($(a)!0.5!(b)$) -- (b);',
    '\\tikz[x=1cm]{\\node {"a" $b$};}',
    '\\begin{tabular}{>{$}c<{$}} x^2 & "a" $b$ \\end{tabular}',
    '\\directlua{tex.print("x")}',
    '\\pgfmathparse{ifthenelse(1, "a", "b")}',
    '\\write18{cp "a b" "c"}',
    '\\lstdefinelanguage{x}{string=[s]{"}{"}}',
    '\\mint{bash}|echo $x $y "z"|',
    '\\unknown[title="x"]{"a" $b$}{"c"}',
    '\\def\\x#1{"a" $b$}',
    '\\newcommand\\x[1]{"a" $b$}',
    '{\\ttfamily "a"}',
    '\\section{The $x$ axis}',
    '\\char"41'
  ]
  for (const text of same) assert.equal(fixTex(`${text}\n\nThen "q" $c$.`, all), `${text}\n\nThen \`\`q'' \\(c\\).`, text)
  // A picture's code in its own file, unbalanced groups and short verbs: nothing is safe to edit.
  for (const text of ['\\draw ($(a)$) -- (b);\n\n$x$', '"a" $b$ }', '{"a" $b$', '\\MakeShortVerb{\\|}\n|"a"|\n\n$x$']) {
    assert.equal(fixTex(text, all), text)
  }
})

test('math fixes respect nesting and equation numbers', async () => {
  const { fixTex, texFixes } = await import('../worker/format/tex-fixes.mjs')
  const all = texFixes('inline-math, display-math')
  for (const text of ['$a \\text{ if $b$ } c$', '$$a=b \\eqno(1)$$', '$$a=b \\leqno(1)$$', '\\emph{$$x$$}', '{$a} b$']) {
    assert.equal(fixTex(text, all), text)
  }
  assert.equal(fixTex('$\\frac{a}{b}$ {\\small $c$}', all), '\\(\\frac{a}{b}\\) {\\small \\(c\\)}')
  assert.equal(fixTex('$x$', all, '\\newcommand{\\be}{$$}'), '$x$')
})

test('quotes are fixed in prose commands and environments', async () => {
  const { fixTex, texFixes } = await import('../worker/format/tex-fixes.mjs')
  const quotes = texFixes('quotes')
  assert.equal(fixTex('\\section{On "x"}\n\\begin{itemize}\n\\item "a" and \\emph{b "c"}\\footnote{"d"}\n\\end{itemize}', quotes),
    "\\section{On ``x''}\n\\begin{itemize}\n\\item ``a'' and \\emph{b ``c''}\\footnote{``d''}\n\\end{itemize}")
  assert.equal(fixTex('\\begin{claim} "a" \\end{claim}', quotes, '\\newtheorem{claim}{Claim}'), "\\begin{claim} ``a'' \\end{claim}")
  // The project gives these names another meaning.
  assert.equal(fixTex('\\begin{quote} "a" \\end{quote}', quotes, '\\lstnewenvironment{quote}{}{}'), '\\begin{quote} "a" \\end{quote}')
  assert.equal(fixTex('\\emph{"a"}', quotes, '\\renewcommand{\\emph}[1]{\\code{#1}}'), '\\emph{"a"}')
  assert.equal(fixTex('{\\code "a"}', quotes, '\\newcommand{\\code}{\\ttfamily}'), '{\\code "a"}')
  for (const project of [
    '\\usepackage[ngerman]{babel}', '\\usepackage[english,italian]{babel}', '\\documentclass[german]{article}\\usepackage{babel}',
    '\\usepackage{polyglossia}\\setmainlanguage{dutch}', '\\usepackage{csquotes}\\MakeOuterQuote{"}', '\\usepackage{ngerman}'
  ]) assert.equal(fixTex('Say "a".', quotes, project), 'Say "a".', project)
  assert.equal(fixTex('Say "a".', quotes, '\\usepackage[main=british]{babel} % ngerman'), "Say ``a''.")
  // Shorthands show German even when nothing says so.
  assert.equal(fixTex('"`Hallo"\' und "Gut"', quotes), '"`Hallo"\' und "Gut"')
})

test('a chapter is fixed only as its main document allows', async (t) => {
  const { mkdir, mkdtemp, realpath, rm, writeFile } = await import('node:fs/promises')
  const os = await import('node:os')
  const path = await import('node:path')
  const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), 'orca-latex-fixes-')))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(path.join(directory, 'chapters'))
  const chapter = path.join(directory, 'chapters', 'one.tex')
  const main = (preamble, body = '\\input{chapters/one}') => writeFile(path.join(directory, 'main.tex'),
    `\\documentclass{article}\n${preamble}\n\\begin{document}\n${body}\n\\end{document}\n`)
  const text = 'Say "a".\n'
  await writeFile(chapter, text)
  const logs = []
  const save = () => formatOnSave({ path: 'chapters/one.tex', text }, { formatTexOnSave: 'quotes' }, (line) => logs.push(line),
    { folder: path.dirname(chapter), worktree: directory })
  await main('')
  assert.equal(await save(), "Say ``a''.\n", logs.join('\n'))
  await main('\\usepackage[ngerman]{babel}')
  assert.equal(await save(), null)
  // The language is set by the project's own package.
  await writeFile(path.join(directory, 'thesis.sty'), '\\RequirePackage[dutch]{babel}\n')
  await main('\\usepackage{thesis}')
  assert.equal(await save(), null)
  assert.deepEqual(logs, [])
  await main('', 'Nothing')
  assert.equal(await save(), null)
  assert.match(logs.at(-1), /Did not fix quotes or math in chapters\/one\.tex: no main document/)
  await main('\\input{\\setup}')
  assert.equal(await save(), null)
  assert.match(logs.at(-1), /name is set by a macro/)
})

test('tex fixes split CRLF text into paragraphs', async () => {
  const { fixTex, texFixes } = await import('../worker/format/tex-fixes.mjs')
  assert.equal(fixTex('a $x$ b\r\n\r\nc $y\r\n', texFixes('inline-math')), 'a \\(x\\) b\r\n\r\nc $y\r\n')
  assert.equal(fixTex('a $x$ b\r\n \r\nc $y\r\n', texFixes('inline-math')), 'a \\(x\\) b\r\n \r\nc $y\r\n')
})

test('the formatters stay fast on large files', async () => {
  const { fixTex, texFixes } = await import('../worker/format/tex-fixes.mjs')
  const all = texFixes('quotes, inline-math, display-math')
  const timed = (task) => {
    const started = Date.now()
    task()
    return Date.now() - started
  }
  const prose = 'We study the "model" $f(x)$ from the \\emph{data} with $n$ samples. '
  // Each took 3 to 26 s before, and takes under 0.1 s now.
  assert.ok(timed(() => fixTex(prose.repeat(6000), all)) < 1500)
  assert.ok(timed(() => fixTex((prose + '\n\n').repeat(15_000), all)) < 1500)
  assert.ok(timed(() => formatBibtex('@article{a, title={The {T}itle}, year=2020} '.repeat(12_000), {})) < 1500)
  assert.ok(timed(() => fixTex('\\newminted' + ' '.repeat(80_000) + 'x', all)) < 1500)
})
