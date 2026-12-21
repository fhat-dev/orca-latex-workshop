// Section 9 extras: word count, the LaTeX panel and package documentation. main.mjs calls
// registerExtras once and tells it which document the LaTeX Review editor is showing.
import { ActiveDocument } from './active-document.mjs'
import { indexProject } from '../project-index.mjs'
import { panelState, wordCountSummary } from './panel-state.mjs'
import { openDocumentation } from './texdoc.mjs'
import { WordCounter } from './wordcount.mjs'

export function registerExtras(orca, { getSettings }) {
  const active = new ActiveDocument()
  const counter = new WordCounter({ host: orca.host, active, getSettings, log: (message) => orca.log(message) }).start()
  const disposables = [
    orca.commands.register('wordCount.show', () => counter.command()),
    orca.panels.handle('extras.toolbar', () => panelState(active.current(), counter.last)),
    orca.panels.handle('extras.wordCount', async () => {
      const document = active.current()
      if (!document) throw new Error('Open a .tex file in the LaTeX Review editor first.')
      if (counter.running) await counter.running.catch(() => {})
      return wordCountSummary(await counter.refresh(document))
    }),
    orca.panels.handle('extras.packages', async (_input, { signal }) => {
      const document = active.current()
      if (!document) return { key: null, packages: [] }
      const { session } = document
      const { packages } = await indexProject({ root: session.workspace.path, rootFile: session.root, signal })
      const unique = new Map()
      for (const entry of packages) if (!unique.has(entry.name)) unique.set(entry.name, entry)
      return { key: document.key, packages: [...unique.values()] }
    }),
    orca.panels.handle('extras.texdoc', (input, { signal }) =>
      openDocumentation(input?.name, { texBinDir: getSettings()?.texBinDir ?? '', signal }))
  ]
  return {
    active,
    counter,
    noteActivity(key, session, sourceFile, presence) {
      active.note(key, session, sourceFile, presence)
    },
    dispose() {
      counter.dispose()
      for (const disposable of disposables) disposable.dispose()
    }
  }
}
