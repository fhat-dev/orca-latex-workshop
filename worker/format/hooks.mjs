// Format on save: Orca's editor.save.before hook rewrites the text of a file being saved from
// an Orca editor tab. Only the formats a person turned on run; anything that fails leaves the
// text as it was.
import { bibFormatOptions, formatBibtex } from './bibtex.mjs'

/** The formatted text for a save of `path`, or null to leave it unchanged. */
export function formatOnSave({ path, text }, settings = {}, log = () => {}) {
  if (typeof path !== 'string' || typeof text !== 'string') return null
  try {
    if (/\.bib$/i.test(path) && settings.bibFormatOnSave === true) {
      const formatted = formatBibtex(text, bibFormatOptions(settings))
      return formatted === text ? null : formatted
    }
  } catch (error) {
    log(`Did not format ${path}: ${error.message}`)
  }
  return null
}

export function registerFormatHooks(orca, getSettings) {
  return orca.hooks.on('editor.save.before', (event, next) => {
    const text = formatOnSave(event, getSettings() ?? {}, (message) => orca.log(message))
    return text === null ? next() : next({ ...event, text })
  })
}
