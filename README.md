# LaTeX Workshop for Orca

Write LaTeX in Orca and review the compiled PDF in your default browser. Each review belongs to one local Git worktree and one TeX root.

## Use it locally

Install Git and a TeX distribution with pdfLaTeX, XeLaTeX, or LuaLaTeX. The plugin uses `latexmk` when it is available. Orca 1.4.259 or newer is required.

```sh
orca plugin validate . --json
orca plugin dev load . --json
```

Review the permissions Orca prints and use its approval command to enable the plugin. Open a `.tex` file in a local Git worktree. The **LaTeX Review** editor view finds the main document and asks you to choose only when the root is ambiguous. **Compile** builds from saved files. Click the status light to open or close the build log. **Open in browser** opens the review directly and starts the first build if needed. Orca may ask to open the loopback address. The tab’s **Source** toggle opens Orca’s built-in editor.

- Save TeX files and their inputs in Orca to rebuild the PDF. The browser keeps its page and scroll position when a fresh PDF arrives. Build failures show diagnostics alongside the last successful PDF. Click a diagnostic with a TeX file and line to jump there in the editor.
- When the build log has an error or warning, click the agent icon to reuse the diagnosis tab for that document. If the tab is unavailable, choose an agent configured in Orca to start **LaTeX diagnosis · <file>** in the current worktree. Later builds can be sent to the same tab, and Workshop passes diagnostics and the log excerpt from its cache.
- To jump to an existing Chat UI tab, Workshop uses Orca Computer Use with Accessibility enabled. If the tab cannot be selected reliably, the build log shows its title.
- Select text or mark an area on a PDF page, then enter a comment. Comments retain the PDF revision and the file and line when SyncTeX can resolve them.
- Select comments from one revision and send them in one batch to an installed Orca agent. The review runs in a child worktree without switching focus. Follow-up comments reuse the same agent session. Choose **Discuss in Orca** to open it.
- After the agent finishes, choose **Build proposal** to see its replies and, if it changed files, the diff and proposed PDF. Save your editor buffers before accepting so the plugin can check the affected files against the reviewed snapshot.
- **Accept** or **Discard** keeps the review artifacts and removes the child worktree when its agent is done and its files match the reviewed draft. If the child contains newer work, the proposal reports why it was retained and lets you retry cleanup.

The browser connects to a private loopback URL. Review snapshots, comments, build output, and proposals are stored under `~/.local/share/orca-latex-workshop`. Use **Open in browser** again after a plugin reload to get a fresh browser link. For reproducible snapshots, keep document inputs inside the worktree and use relative paths. The preview reads saved files from disk.

Under **Orca Settings → Plugins → LaTeX Workshop**, choose the TeX engine, toggle automatic builds, set the delay after a saved change, choose whether to use `latexmk`, or add a TeX bin folder. Defaults are Auto, automatic builds on, a 300 ms delay, `latexmk` on when available, and no extra folder. With automatic builds off, use **Compile** in the editor or **Rebuild** in the browser. Proposal builds use the same TeX engine, `latexmk` preference, and tool search path.

## Development

```sh
node --test
orca plugin check . --json
```

### EmbedPDF review prototype

Run `npm ci` on the prototype branch, reload the development plugin, and open a LaTeX document in Orca. Keep the LaTeX Review editor open and click **Open in browser** to open the EmbedPDF viewer. The viewer and its WASM worker are served from the plugin's loopback server.

Try [examples/embedpdf-review.tex](examples/embedpdf-review.tex) for a multiline text selection, a diagram and equation to mark, and a page-break toggle for testing SyncTeX after a rebuild.

- Toggle the sidebar with **Comments** in the PDF toolbar. Select text on one page and choose **Add comment** in the PDF or floating toolbar, or choose **Mark area** in the PDF toolbar and drag a rectangle. The sidebar opens for the draft. Saved comments reappear after a page reload.
- Use **Original PDF** to see the annotation on its original build. **Latest location** follows the matching source line after a rebuild. **Open source** jumps to that line in the Orca editor. When a changed source line has no unique match, the prototype keeps the original available and reports that it cannot jump reliably.
- Choose **Compare PDFs** on a built proposal to see the frozen original and proposed PDFs side by side. Choose a file and change to see its source diff and highlight the matching lines in each PDF with SyncTeX. Each pane can also scroll and zoom independently. **Accept proposal** applies the patch for the revision you are viewing.
- Use the comments sidebar to send batches, read agent replies, view the diff and proposed PDF, or accept or discard a proposal. **Back to LaTeX Review** returns to the original PDF.js interface.

The worker’s compiler, TeX tool detection, diagnostics, SyncTeX parser, browser viewer, and CodeMirror bundle derive from [orca-latex-preview at a83c156](https://github.com/shakedm100/orca-latex-preview/tree/a83c1565913d735cff2e1312ebdbfdb6b4d98ca2). See the upstream [MIT notice](LICENSE), [CodeMirror notices](editor/vendor/NOTICE.txt), and [PDF.js license](browser/vendor/pdfjs/LICENSE).
