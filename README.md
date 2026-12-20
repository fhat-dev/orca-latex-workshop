# LaTeX Workshop for Orca

Write LaTeX in Orca and review the compiled PDF in your default browser. Each review belongs to one local Git worktree and one TeX root.

## Install

Install Git and a TeX distribution with pdfLaTeX, XeLaTeX, or LuaLaTeX. The plugin uses `latexmk` when it is available. Orca 1.4.259 or newer is required, and reviews run on macOS (Windows and Linux are untested). The plugin ships everything it needs, so there is nothing to build after installing it from Orca's plugin catalog.

Orca asks you to approve the plugin before it runs. Open a `.tex` file in a local Git worktree. The **LaTeX Review** editor view finds the main document and asks you to choose only when the root is ambiguous. **Compile** builds from saved files. Click the status light to open or close the build log. **Open in browser** opens the review directly and starts the first build if needed. Orca may ask to open the loopback address. The tab’s **Source** toggle opens Orca’s built-in editor.

- Save TeX files and their inputs in Orca to rebuild the PDF. The browser keeps its page and scroll position when a fresh PDF arrives. If a build fails, the last successful PDF stays visible. In Orca’s build log, click a diagnostic with a TeX file and line to jump there.
- When the build log has an error or warning, click the agent icon to reuse the diagnosis tab for that document. If the tab is unavailable, choose an agent configured in Orca to start **LaTeX diagnosis · <file>** in the current worktree. Later builds can be sent to the same tab, and Workshop passes diagnostics and the log excerpt from its cache.
- To jump to an existing Chat UI tab, Workshop uses Orca Computer Use with Accessibility enabled. If the tab cannot be selected reliably, the build log shows its title.
The browser connects to a private loopback URL. Review snapshots, comments, build output, and proposals are stored under `~/.local/share/orca-latex-workshop`. Use **Open in browser** again after a plugin reload to get a fresh browser link. For reproducible snapshots, keep document inputs inside the worktree and use relative paths. The preview reads saved files from disk.

After a successful build, Workshop keeps the three newest completed preview revisions, the latest successful PDF, and any older revisions referenced by comments (including resolved comments and pending undo), saved proposals, or active preview tabs. It prunes other completed preview snapshots and their build output. Proposal history stays available. After 90 seconds without editor or browser activity, Workshop releases idle document sessions and stops watching their files. Reopening the same browser link while the plugin is running restores the review.

Under **Orca Settings → Plugins → LaTeX Workshop**, choose the TeX engine, toggle automatic builds, set the delay after a saved change, choose whether to use `latexmk`, or add a TeX bin folder. Defaults are Auto, automatic builds on, a 300 ms delay, `latexmk` on when available, and no extra folder. With automatic builds off, use **Compile** in the editor or **Rebuild** in the browser. Direct builds create output directories for nested chapters. Workshop disables shell escape. Proposal builds use the same TeX engine, `latexmk` preference, and tool search path.

## Review with EmbedPDF

Keep the LaTeX Review editor open while reviewing the PDF. The plugin serves EmbedPDF and its WebAssembly worker locally.

Try [examples/embedpdf-review.tex](examples/embedpdf-review.tex) for a multiline text selection, a diagram and equation to mark, and a page-break toggle for testing SyncTeX after a rebuild.

- Click **Review** in the panel header to collapse it. Click **Review** at the edge of the PDF to reopen it. Select text on one page and choose **Add comment** in the PDF or floating toolbar, or choose **Mark area** in the PDF toolbar and drag a rectangle. The sidebar opens for the draft. Saved comments reappear after a page reload.
- Click a comment to jump to its location in the live PDF. If the source line no longer matches, Workshop opens the commented page and labels it **Earlier version**. **View commented version** and **Open source** are also in the comment's menu.
- **All new comments** sends open comments that have never been sent. Choose **New on page** or **Select manually** to narrow the batch or resend an earlier thread. Each submission groups all selected comments from one PDF version. Large batches are passed to the agent as a JSON file in its draft folder. The current version takes priority. Comments from other versions remain available for a separate review.
- During a review, new comments stay unsent until you choose **Queue** while the agent is working or **Add** after it replies. Queued comments go to the same agent on its next turn. Closing the review before that turn leaves them unsent.
- Once the agent finishes, each thread shows its reply. For linked changes, expand **Inspect edit** to read the source diff inline or choose **Compare PDFs** to open that edit in a new tab.
- **Compare PDFs** starts side by side. Choose **Inline diff** to compile a marked-up PDF on demand with `latexdiff --flatten` (requires `latexdiff` and the TeX packages it uses, including `ulem`). After installing `latexdiff`, select **Inline diff** again to retry detection without reloading the plugin. Page jumps are approximate when markup shifts the layout. Check the source diff for changes to macros, graphics or files outside the main document. If compilation fails, side by side stays available. Accepting always applies the original proposal patch.
- Use **Reply to agent** to ask a question or request a revision in the same thread. The agent continues in the same worktree. Wait for the updated proposal before accepting. For a reply-only batch, use **Finish review** to close it and keep the replies.
- Choose **⋯ → Delete comment** to remove a thread and its PDF mark. **Undo** restores it for 30 seconds in the same tab. Finish any review using that comment first. Deletion leaves saved proposals, agent chat history and source files intact.
- **Resolve** hides a discussion from the open list without applying or discarding any edits. Choose **Resolved** to show those threads and **Reopen** to bring one back.
- **Review all changes** opens the complete batch. Use **Previous** and **Next** to move across files, or jump to a specific file and change. Linked comments and replies appear above the source diff. When a thread revisits the same change, its latest linked reply carries the edit controls. Both PDFs highlight matching SyncTeX locations. If the original location is missing and one thread links to the change, the original PDF highlights the saved **commented area** instead. **Accept all changes** applies the entire batch, including changes you haven’t opened. Acceptance waits for follow-ups to finish and compiles the patch against a temporary copy of your current saved files. If that build fails or the files change during validation, nothing is applied. Workshop preserves the reviewed bytes, including line endings, independently of Git’s automatic conversions. The batch menu includes **Discuss in Orca** and **Discard review**.

- Save your edits in Orca before accepting. Closing a review starts background cleanup. If a worktree has other changes, you can inspect it under **Saved review worktrees** and start a new review immediately.

## What the plugin does on your machine

LaTeX Workshop is a full-access (`trusted-worker`) plugin: its worker runs as you, outside Orca's permission checks. Orca's permission list covers only what it does through Orca's plugin API: reading settings, listing workspaces and opening files. Everything else is listed here:

- **TeX and Git.** It runs your TeX tools (`latexmk`, the engine you chose, `bibtex` or `biber`, and `latexdiff` for an inline diff) on snapshots of saved files, with shell escape disabled. It runs `git` to snapshot the worktree, build proposal patches and apply accepted edits.
- **Orca's `orca` CLI.** For agent reviews it runs `orca` to create one child worktree per review and remove it after cleanup, list installed agents, start an agent tab there, send it comments, wait for replies, rename and focus its tab, and send build diagnostics to a diagnosis tab.
- **Computer Use.** To jump to an existing chat tab, it reads Orca's window and clicks the tab with `orca computer`. This needs Accessibility enabled and does nothing else.
- **Local files.** Review data lives under `~/.local/share/orca-latex-workshop`.
- **Network.** The browser review page is served on a private loopback address (`127.0.0.1`) with a random per-session key. The plugin makes no other network connections and collects no analytics.

## Development

Install Node.js with npm, then load your checkout:

```sh
npm ci
node --test
orca plugin check . --json
orca plugin dev load . --json
```

The CodeMirror bundle in `editor/vendor` and the EmbedPDF files in `browser/vendor/embedpdf` are committed so the plugin runs without `npm`. After changing `editor/vendor/codemirror-entry.mjs` or a pinned version in `package.json`, run `npm run vendor` and commit the result. `npm run vendor -- --check` confirms the committed files match a fresh build.

The worker’s compiler, TeX tool detection, diagnostics, SyncTeX parser, and CodeMirror bundle derive from [orca-latex-preview at a83c156](https://github.com/shakedm100/orca-latex-preview/tree/a83c1565913d735cff2e1312ebdbfdb6b4d98ca2). See the upstream [MIT notice](LICENSE) and [CodeMirror notices](editor/vendor/NOTICE.txt). The PDF viewer uses [EmbedPDF](https://www.npmjs.com/package/@embedpdf/viewer), copied unmodified under Apache-2.0 ([notice](browser/vendor/embedpdf/NOTICE.txt)).
