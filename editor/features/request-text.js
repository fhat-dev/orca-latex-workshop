// Sends the editor's unsaved text along with a plugin request. Orca refuses frame messages over
// about 64 KB, counted on the whole message, so a large file goes without its text and the worker
// reads the saved file instead.
const MAX_BYTES = 60_000

/** `input` with `text`, or with `text: null` when the message would be too large. */
export function withText(input, text) {
  const message = { ...input, text }
  // Quotes, backslashes and line breaks grow in JSON, so measure what is really sent.
  const fits = text.length <= MAX_BYTES && new TextEncoder().encode(JSON.stringify(message)).length <= MAX_BYTES
  return fits ? message : { ...input, text: null }
}
