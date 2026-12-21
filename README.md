<p align="center">
  <img src="assets/icon.png" width="112" height="112" alt="">
</p>

<h1 align="center">LaTeX Workshop for Orca</h1>

<p align="center">
  <strong>Comment on your compiled PDF. An Orca agent answers every comment and proposes edits you can compare, check and accept.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-5045b6" alt="MIT licence"></a>
  <img src="https://img.shields.io/badge/Orca-%E2%89%A5%201.4.259-5045b6" alt="Orca 1.4.259 or newer">
</p>

<p align="center">
  <img src="assets/cover.png" alt="Compile LaTeX in Orca, review with AI: an agent's reply to a comment on the PDF, above its edit marked up by latexdiff." width="880">
</p>

## Why

Reviewing a paper happens on the PDF, but fixes happen in the `.tex` source. LaTeX Workshop connects the two inside [Orca](https://www.onorca.dev): mark up the PDF as you would on paper, hand the comments to an agent, and get back replies and source edits tied to each comment. Every proposal runs in its own Orca worktree, so nothing touches your files until you accept a build that compiles.

## Features

<img src="assets/screenshots/01-comment.png" alt="Comment on the PDF itself: a sentence selected in the compiled PDF, with a new comment about it in the review sidebar.">

<img src="assets/screenshots/02-replies.png" alt="Every comment gets an answer: a review thread with the agent's reply and an expanded source diff of the edit it made.">

<img src="assets/screenshots/03-side-by-side.png" alt="Compare the PDFs side by side: the original and proposed PDFs, with the changed sentence highlighted red and green.">

<img src="assets/screenshots/04-inline-diff.png" alt="Or read one marked-up PDF: a PDF marked up by latexdiff, with the removed claim struck through in red and the new text underlined in blue.">

<img src="assets/screenshots/05-accept.png" alt="Check each change, then accept: change 2 of 2 in the proposed PDF, beside the comment, the agent's reply and the source diff, with an Accept all changes button.">

**Also included**

- Live preview that rebuilds when you save, keeping your page and scroll position
- Build log with clickable diagnostics, and one-click diagnosis of build errors by an agent
- Follow-up replies to the agent in the same thread
- Comments keep their page, quote and source line, found with SyncTeX
- pdfLaTeX, XeLaTeX and LuaLaTeX, with or without `latexmk`, and shell escape always off

## Quick start

**You need:** Orca 1.4.259 or newer, Git, and a TeX distribution with pdfLaTeX, XeLaTeX or LuaLaTeX (`latexmk` is used when available). For the inline diff, also `latexdiff` and the `ulem` package. Reviews are tested on macOS; Windows and Linux are untested.

1. Install **LaTeX Workshop** from Orca's plugin catalog and approve it. It ships everything it needs, so there is nothing to build.
2. Open a `.tex` file in a local Git worktree. The **LaTeX Review** editor finds the main document, asking only when the root is ambiguous.
3. Click **Open in browser**. The review opens in your default browser and the first build starts. Orca may ask before opening the loopback address.
4. Select text in the PDF and choose **Add comment**, or choose **Mark area** and drag a rectangle.
5. Send your comments to an agent, then review its replies, compare the PDFs and accept the edits you want.

Try [examples/embedpdf-review.tex](examples/embedpdf-review.tex) for a multiline selection, a diagram and an equation to mark, and a page-break toggle for testing SyncTeX after a rebuild.

## Settings

Under **Orca Settings → Plugins → LaTeX Workshop**:

| Setting | Default | What it does |
| --- | --- | --- |
| TeX engine | Auto | Auto follows a `% !TEX program` comment, picks XeLaTeX for Unicode font packages, and uses pdfLaTeX otherwise |
| Build automatically | On | Builds when the preview first opens and rebuilds when project files change on disk |
| Automatic build delay | 300 ms | How long to wait after the last saved change |
| Use latexmk when available | On | Lets `latexmk` run bibliography tools and repeat TeX runs |
| Extra TeX bin folder | (none) | Searched before `PATH` and the standard install locations |
| Lint with ChkTeX | Off | Checks the saved document and its inputs with ChkTeX after each build |
| ChkTeX options | (none) | Extra ChkTeX options, such as `-n22 -n30`; output and file options are ignored |
| Lint with LaCheck | Off | Also checks the saved document and its inputs with LaCheck after each build |
| Check citations | Off | Lists unused bibliography entries and undefined citations with checkcites after each successful build |
| Report duplicate labels | Off | Shows every place a `\label` name is defined more than once |
| Format .tex files on save | (none) | Fixes applied when you save a `.tex` file in Orca's editor: `quotes`, `inline-math`, `display-math`, `tex-fmt` |
| Format .bib files on save | Off | Tidies a `.bib` file when you save it in Orca's editor |
| .bib sort order | (none) | Sorts entries on save, such as `year-desc, key`; empty keeps the order |
| .bib first fields | (none) | Fields to put first in each entry, such as `author, title, year` |
| .bib format options | (none) | `indent=2` or `tab`, `align=true`, `case=lower`, `upper` or `keep`, `trailingComma=true`, `surround=braces`, `quotes` or `keep`, `duplicates=comment` |

With automatic builds off, use **Compile** in the editor or **Rebuild** in the browser. Proposal builds use the same engine, `latexmk` preference and tool search path.

## Guide

<details>
<summary><strong>Editing and building</strong></summary>

- **Compile** builds from saved files. Click the status light to open or close the build log. The tab's **Source** toggle opens Orca's built-in editor.
- Save TeX files and their inputs in Orca to rebuild the PDF. The browser keeps its page and scroll position when a fresh PDF arrives. If a build fails, the last successful PDF stays visible.
- In the build log, click a diagnostic with a TeX file and line to jump there.
- When the log has an error or warning, click the agent icon to reuse the diagnosis tab for that document. If none exists, choose an agent configured in Orca to start **LaTeX diagnosis · &lt;file&gt;** in the current worktree. Later builds can be sent to the same tab with their diagnostics and log excerpt.
- To jump to an existing chat tab, Workshop uses Orca Computer Use with Accessibility enabled. If it can't select the tab reliably, the build log shows the tab's title.
- Direct builds create output directories for nested chapters. Keep document inputs inside the worktree and use relative paths for reproducible snapshots.

</details>

<details>
<summary><strong>Lint and format</strong></summary>

- Turn on **Lint with ChkTeX** to check the document after each build. ChkTeX reads the saved main document and the files it inputs, and its warnings appear under **Lint** in the build log, with file, line and column. Click one to jump there. A `.chktexrc` beside the main document is read too.
- Turn on **Lint with LaCheck** for a second checker. It overlaps with ChkTeX but also reports unmatched `\begin` and `\end`.
- Turn on **Check citations** to run `checkcites` after each successful build. The Lint group lists citations missing from the bibliography, at the first place they are cited, and bibliography entries that are never cited, at their line in the `.bib` file.
- Turn on **Report duplicate labels** to see each place a `\label` name is defined more than once, across the main document and the files it inputs. TeX only says that some labels are multiply defined. Commented-out labels and labels in `verbatim`-like environments are ignored.
- Lint warnings are included when you send a build to the diagnosis agent. If a lint tool is not installed or fails, the Lint group says so and the build is unaffected.
- Click the agent icon in the Lint heading to have an agent fix the warnings. It uses the same tab as build diagnosis, or asks you to choose an agent the first time. Unlike a diagnosis, the agent edits the source files in the current worktree: it fixes the clear cases, skips false positives and lists what it changed.
- **Format .tex files on save** lists fixes to apply when you save a `.tex` file in Orca's editor (**Source**): `quotes` turns `"text"` into ``` ``text'' ```, `inline-math` turns `$x$` into `\(x\)`, `display-math` turns `$$x$$` into `\[x\]`, and `tex-fmt` runs [tex-fmt](https://github.com/WGUNDERWOOD/tex-fmt) when it is installed, with its settings from a `tex-fmt.toml` in your project. Comments, verbatim text, `\verb`, URLs, labels and file names are left alone, and a paragraph whose quotes or dollar signs do not pair up is not changed. Quotes are left alone when babel makes `"` a shorthand, as in German.
- Turn on **Format .bib files on save** to tidy bibliography files when you save them in Orca's editor: one field per line, a two-space indent, lowercase entry types and field names, and values in braces. Comments, `@string`, `@preamble` and `@comment` are kept. The other `.bib` settings add sorting, a field order, aligned `=` signs, quotes instead of braces and `@comment` around repeated keys. A file that cannot be parsed is saved unchanged, and the reason is in the plugin log.

</details>

<details>
<summary><strong>Commenting on the PDF</strong></summary>

- Keep the LaTeX Review editor open while you review the PDF.
- Click **Review** in the panel header to collapse it, and **Review** at the edge of the PDF to reopen it.
- Select text on one page and choose **Add comment** in the PDF or floating toolbar, or choose **Mark area** in the PDF toolbar and drag a rectangle. Saved comments reappear after a page reload.
- Click a comment to jump to its location in the live PDF. If the source line no longer matches, Workshop opens the commented page and labels it **Earlier version**. **View commented version** and **Open source** are in the comment's menu.
- **Resolve** hides a discussion without applying or discarding edits. Choose **Resolved** to show those threads and **Reopen** to bring one back.
- **⋯ → Delete comment** removes a thread and its PDF mark. **Undo** restores it for 30 seconds in the same tab. Deleting leaves saved proposals, agent chat history and source files intact.

</details>

<details>
<summary><strong>Sending comments to an agent</strong></summary>

- **All new comments** sends open comments that have never been sent. **New on page** and **Select manually** narrow the batch or resend an earlier thread.
- Each submission groups the selected comments from one PDF version; the current version takes priority. Large batches are passed to the agent as a JSON file in its draft folder.
- Each review gets one child Orca worktree and one agent tab. The agent edits a snapshot of your saved files there, never your checkout.
- During a review, new comments stay unsent until you choose **Queue** while the agent is working or **Add** after it replies. Queued comments go to the same agent on its next turn.
- If the agent finishes without answering some comments, those threads show **No reply from agent**. Choose **Ask agent to answer** to resend only those.

</details>

<details>
<summary><strong>Replies, comparison and acceptance</strong></summary>

- Once the agent finishes, each thread shows its reply. For linked changes, expand **Inspect edit** to read the source diff inline, or choose **Compare PDFs** to open that edit in a new tab.
- **Compare PDFs** starts side by side. **Inline diff** compiles a marked-up PDF on demand with `latexdiff --flatten`. After installing `latexdiff`, select **Inline diff** again to retry without reloading the plugin. Page jumps are approximate when markup shifts the layout. If compilation fails, side by side stays available.
- **Reply to agent** asks a question or requests a revision in the same thread. Wait for the updated proposal before accepting. For a reply-only batch, **Finish review** closes it and keeps the replies.
- **Review all changes** opens the whole batch. Use **Previous** and **Next** to move through files and changes. Linked comments and replies appear above the source diff, and both PDFs highlight matching SyncTeX locations.
- **Accept all changes** applies the entire batch, including changes you haven't opened. Save your edits in Orca first. Acceptance waits for follow-ups, then compiles the patch against a temporary copy of your current saved files. If that build fails or the files change meanwhile, nothing is applied. The reviewed bytes, including line endings, are preserved regardless of Git's automatic conversions.
- The batch menu has **Discuss in Orca** and **Discard review**. Closing a review cleans up its worktree in the background. A worktree with other changes is kept under **Saved review worktrees**, and you can start a new review immediately.

</details>

<details>
<summary><strong>Storage and cleanup</strong></summary>

- Review snapshots, comments, build output and proposals are stored under `~/.local/share/orca-latex-workshop`.
- After a successful build, Workshop keeps the three newest preview revisions, the latest successful PDF, and any older revision still referenced by a comment, a saved proposal or an open preview. Other snapshots and their build output are pruned. Proposal history stays available.
- After 90 seconds without editor or browser activity, Workshop releases idle document sessions and stops watching their files. Reopening the same browser link while the plugin runs restores the review. After a plugin reload, use **Open in browser** again for a fresh link.

</details>

## What the plugin does on your machine

LaTeX Workshop is a full-access (`trusted-worker`) plugin: its worker runs as you, outside Orca's permission checks. Orca's permission list covers only what it does through Orca's plugin API: reading its settings, listing workspaces and opening files. Everything else is listed here:

- **TeX and Git.** It runs your TeX tools (`latexmk`, the engine you chose, `bibtex` or `biber`, and `latexdiff` for an inline diff) on snapshots of saved files, with shell escape disabled. When you turn lint on, it runs `chktex` and `lacheck` on your saved files and `checkcites` on the build output; they only read files. With `tex-fmt` in **Format .tex files on save**, it passes the text you save through `tex-fmt --stdin`. It runs `git` to snapshot the worktree, build proposal patches and apply accepted edits.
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

## Credits and licence

MIT licensed; see [LICENSE](LICENSE).

The worker's compiler, TeX tool detection, diagnostics, SyncTeX parser and CodeMirror bundle derive from [orca-latex-preview at a83c156](https://github.com/shakedm100/orca-latex-preview/tree/a83c1565913d735cff2e1312ebdbfdb6b4d98ca2) by Shaked M. The editor uses [CodeMirror](https://codemirror.net) ([notices](editor/vendor/NOTICE.txt)). The PDF viewer is [EmbedPDF](https://www.npmjs.com/package/@embedpdf/viewer), copied unmodified under Apache-2.0 without the chunks the review page never loads (its built-in fonts, stamp sheets, inline engine and PDF-form script sandbox) ([notice](browser/vendor/embedpdf/NOTICE.txt)).

LaTeX Workshop for Orca is an independent project. It is not affiliated with the LaTeX Workshop extension for Visual Studio Code, or with Orca or Stably.
