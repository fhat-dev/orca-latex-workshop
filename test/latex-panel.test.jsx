// Run with `orca plugin test .` (Orca's test kit drives the components panel). `node --test`
// skips .jsx files; the panel's pure helpers are covered in extras.test.mjs.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from '../panels/latex.jsx'

const toolbar = {
  document: { key: 'k1', root: 'main.tex', sourceFile: 'chapters/intro.tex', workspace: 'paper' },
  build: { status: 'ready', completedStatus: 'ready', buildNumber: 3, durationMs: 1250, error: null, errors: 1, warnings: 0, badboxes: 0 },
  issues: [{ severity: 'error', file: 'chapters/intro.tex', line: 12, message: 'Undefined control sequence.' }],
  wordCount: null,
  actions: [
    { id: 'build', label: 'Build', icon: 'play', request: 'review.buildState', input: { compile: true, key: 'k1', sourceFile: 'chapters/intro.tex' } },
    { id: 'word-count', label: 'Count words', icon: 'file-text', request: 'extras.wordCount', input: { key: 'k1', sourceFile: 'chapters/intro.tex' } },
    { id: 'clean', label: 'Clean', icon: 'delete', request: 'build.clean', input: { key: 'k1', sourceFile: 'chapters/intro.tex' } }
  ]
}

test('shows an empty state without a document', async () => {
  const view = await mount(panel, { host: mockHost({ requests: { 'extras.toolbar': { document: null, build: null, issues: [], wordCount: null, actions: [] } } }) })
  assert.ok(view.find({ text: /No LaTeX document open/ }) || view.find({ label: 'No LaTeX document open' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('runs toolbar actions, counts words and opens diagnostics', async () => {
  const seen = []
  let counted = false
  const host = mockHost({
    requests: {
      'extras.toolbar': () => ({
        ...toolbar,
        wordCount: counted ? { total: 1500, text: 1400, headers: 60, captions: 40, headerCount: 3, floats: 1, inlineMath: 2, displayMath: 0, errors: [], scope: 'project', file: 'main.tex' } : null
      }),
      'review.buildState': (input) => { seen.push(['build', input]); return null },
      'extras.wordCount': (input) => { seen.push(['count', input]); counted = true; return null },
      'build.clean': () => ({ message: 'Removed 2 auxiliary files.' }),
      'review.openSource': (input) => { seen.push(['open', input]); return { opened: true } },
      'extras.packages': () => ({ key: 'k1', packages: [{ name: 'amsmath', options: '', file: 'main.tex', line: 2 }] }),
      'extras.texdoc': (input) => { seen.push(['texdoc', input]); return { opened: true, message: 'Opened User guide for amsmath.' } }
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: 'Compiled with warnings' }))
  assert.ok(view.find({ text: /Build 3 · 1\.25 s · 1 error/ }))
  await view.press({ role: 'button', text: 'Build' })
  assert.deepEqual(seen.at(-1), ['build', { compile: true, key: 'k1', sourceFile: 'chapters/intro.tex' }])
  await view.press({ role: 'button', text: 'Count words' })
  assert.equal(seen.at(-1)[0], 'count')
  assert.ok(view.find({ text: 'main.tex and its inputs' }))
  await view.press({ role: 'button', text: 'Clean' })
  assert.ok(view.find({ text: 'Removed 2 auxiliary files.' }))
  await view.press({ label: 'Undefined control sequence.' })
  assert.deepEqual(seen.at(-1), ['open', { key: 'k1', file: 'chapters/intro.tex', line: 12 }])
  await view.toggle({ label: 'Package documentation' })
  await view.press({ label: 'amsmath' })
  assert.deepEqual(seen.at(-1), ['texdoc', { name: 'amsmath' }])
  assert.ok(view.find({ text: 'Opened User guide for amsmath.' }))
  await view.type({ label: 'Package' }, 'tikz', { submit: true })
  assert.deepEqual(seen.at(-1), ['texdoc', { name: 'tikz' }])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(host.refusals, [])
  await view.unmount()
})
