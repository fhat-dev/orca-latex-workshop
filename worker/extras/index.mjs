// Section 9 extras: word count, the LaTeX panel and package documentation. main.mjs calls
// registerExtras once and tells it which document the LaTeX Review editor is showing.
import { ActiveDocument } from './active-document.mjs'
import { WordCounter } from './wordcount.mjs'

export function registerExtras(orca, { getSettings }) {
  const active = new ActiveDocument()
  const counter = new WordCounter({ host: orca.host, active, getSettings, log: (message) => orca.log(message) }).start()
  const disposables = [
    orca.commands.register('wordCount.show', () => counter.command())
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
