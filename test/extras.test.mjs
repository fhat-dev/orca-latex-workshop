import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const pluginRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const readJson = async (file) => JSON.parse(await readFile(path.join(pluginRoot, file), 'utf8'))

function includes(rule, found = new Set()) {
  if (Array.isArray(rule)) {
    for (const item of rule) includes(item, found)
  } else if (rule && typeof rule === 'object') {
    for (const [key, value] of Object.entries(rule)) {
      if (key === 'include' && typeof value === 'string') found.add(value)
      else includes(value, found)
    }
  }
  return found
}

test('every contributed syntax loads a grammar with its scope and a configuration Orca accepts', async () => {
  const { contributes } = await readJson('orca-plugin.json')
  const syntaxes = contributes.syntaxes
  assert.deepEqual(syntaxes.map(({ id }) => id), ['latex', 'tex', 'doctex', 'bibtex', 'bibtex-style'])
  const ours = new Set(syntaxes.map(({ scopeName }) => scopeName))
  const claimed = syntaxes.flatMap(({ extensions }) => extensions)
  assert.equal(new Set(claimed).size, claimed.length, 'two syntaxes claim the same extension')
  assert.ok(!claimed.includes('.log'), 'a .log grammar would recolour every log file')
  const printable = /^[^\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]+$/u
  for (const syntax of syntaxes) {
    const grammar = await readJson(syntax.path)
    assert.equal(grammar.scopeName, syntax.scopeName, syntax.path)
    for (const include of includes(grammar)) {
      if (include.startsWith('#') || include === '$self' || include === '$base') continue
      const scope = include.split('#')[0]
      // Orca leaves scopes from outside the plugin plain; a scope of ours must exist.
      if (/^text\.tex\b|^text\.bibtex\b|^source\.bst\b/.test(scope) && !/markdown_latex_combined/.test(scope)) {
        assert.ok(ours.has(scope), `${syntax.path} includes ${scope}, which no syntax contributes`)
      }
    }
    const config = await readJson(syntax.configuration)
    assert.ok(printable.test(config.comments.lineComment))
    assert.ok(config.brackets.length <= 64, `${syntax.configuration} has more than 64 brackets`)
    for (const pair of config.brackets) {
      assert.equal(pair.length, 2)
      for (const side of pair) assert.ok(side.length >= 1 && side.length <= 128 && printable.test(side))
    }
    for (const key of ['autoClosingPairs', 'surroundingPairs']) {
      for (const pair of config[key] ?? []) {
        assert.deepEqual(Object.keys(pair), ['open', 'close'])
        for (const side of [pair.open, pair.close]) {
          assert.ok(side.length >= 1 && side.length <= 8 && printable.test(side), `${key} ${JSON.stringify(pair)}`)
        }
      }
    }
  }
})
