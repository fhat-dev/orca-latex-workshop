// Section 9 extras: word count and package documentation. main.mjs calls registerExtras once and
// tells it which document the LaTeX Review editor is showing.
import { ActiveDocument } from './active-document.mjs'
import { indexSession } from '../index/session-index.mjs'
import { openDocumentation } from './texdoc.mjs'
import { WordCounter, wordCountSummary } from './wordcount.mjs'

export function registerExtras(orca, { sessions, getSettings }) {
  const active = new ActiveDocument()
  const counter = new WordCounter({ host: orca.host, active, getSettings, log: (message) => orca.log(message) }).start()
  /** The document of the editor that asked, which need not be the one focused last. */
  async function documentOf({ key, sourceFile } = {}) {
    const entry = await sessions.get(key)
    if (!entry) throw new Error('The review session expired. Compile again to start a new one.')
    entry.session.touch()
    return { key, session: entry.session, sourceFile: typeof sourceFile === 'string' ? sourceFile : null }
  }
  const disposables = [
    orca.commands.register('wordCount.show', () => counter.command()),
    orca.panels.handle('extras.wordCount', async (input) => {
      const document = await documentOf(input ?? {})
      if (counter.running) await counter.running.catch(() => {})
      return wordCountSummary(await counter.refresh(document))
    }),
    orca.panels.handle('extras.packages', async (input) => {
      const { session } = await documentOf(input ?? {})
      const { packages } = await indexSession(session)
      const unique = new Map()
      for (const entry of packages) if (!unique.has(entry.name)) unique.set(entry.name, entry)
      return { packages: [...unique.values()] }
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
