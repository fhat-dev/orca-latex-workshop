// Source for editor/vendor/codemirror.mjs. Rebuild with `npm run vendor`.
export {
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  Transaction,
} from '@codemirror/state'
export { Decoration, EditorView, ViewPlugin, WidgetType, hoverTooltip, keymap, lineNumbers } from '@codemirror/view'
export {
  HighlightStyle,
  StreamLanguage,
  defaultHighlightStyle,
  foldService,
  getIndentUnit,
  indentUnit,
  syntaxHighlighting,
} from '@codemirror/language'
export { basicSetup } from 'codemirror'
export { completionStatus, snippetCompletion, startCompletion } from '@codemirror/autocomplete'
export { indentWithTab, insertNewlineAndIndent } from '@codemirror/commands'
export { openSearchPanel } from '@codemirror/search'
export { oneDarkHighlightStyle } from '@codemirror/theme-one-dark'
export { stex } from '@codemirror/legacy-modes/mode/stex'
export { tags } from '@lezer/highlight'
