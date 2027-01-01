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
- LaTeX, BibTeX and package-file highlighting in Orca's own editor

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
| Complete LaTeX in the editor | On | Suggests labels, citations, files, environments and commands in the LaTeX Review editor |
| Citation fields to search | `author year title` | Bibliography fields shown and searched when completing a citation |
| @ shortcuts | Off | Type `@` and a character for a symbol, such as `@a` for `\alpha` |
| Custom @ shortcuts | (none) | A JSON object of extra or replaced shortcuts |
| Largest bibliography file to read | 2048 KB | Larger `.bib` files are left out of completion, hover previews and go to definition |
| External build command | (none) | Runs your own command, such as `make pdf`, instead of `latexmk` or the engine |
| External build output folder | (none) | Where that command writes the PDF, relative to the main document |
| Auxiliary files to clean | LaTeX Workshop's list | File names **Clean aux files** removes, with `*`, `?` and `%DOCFILE%` |
| Clean and retry failed builds | Off | Builds once more without auxiliary files copied from the worktree |
| Build a subfile | On its own | For a `subfiles` document: build it alone, build its main document, or ask |
| Use TeX and BIB option comments | Off | Follows `% !TEX options`, `% !BIB program` and `% !BIB options` |
| Main document filter | (none) | Globs for files that may be main documents; `!` excludes |
| Extra TeX and bibliography folders | (none) | More folders for TeX, BibTeX and Biber to search |
| Files that don't trigger a build | (none) | Globs for files whose changes don't start an automatic build |
| Badboxes in the build log | Overfull and underfull | List both kinds of badbox, one kind, or none |
| Notify about build problems | Off | Shows a desktop notification when a preview build has errors, or errors and warnings |
| Hide LaTeX / BibTeX / Biber log messages matching | (none) | A regular expression per tool; matching warnings and badboxes are left out of the build log. Errors are always listed |
| Lint with ChkTeX | Off | Checks the saved document and its inputs with ChkTeX after each build |
| ChkTeX options | (none) | Extra ChkTeX options, such as `-n22 -n30`; output and file options are ignored |
| Lint with LaCheck | Off | Also checks the saved document and its inputs with LaCheck after each build |
| Check citations | Off | Lists unused bibliography entries and undefined citations with checkcites after each successful build |
| Report duplicate labels | Off | Shows every place a `\label` name is defined more than once |
| Format .tex files on save | (none) | Fixes applied when you save a `.tex` file yourself, in the LaTeX Review editor or Orca's own: `quotes`, `inline-math`, `display-math`, `tex-fmt` |
| Format .bib files on save | Off | Tidies a `.bib` file when you save it in Orca's editor |
| .bib sort order | (none) | Sorts entries on save, such as `year-desc, key`; empty keeps the order |
| .bib first fields | (none) | Fields to put first in each entry, such as `author, title, year` |
| .bib format options | (none) | `indent=2` or `tab`, `align=true`, `case=lower`, `upper` or `keep`, `trailingComma=true`, `surround=braces`, `quotes` or `keep`, `duplicates=comment` |
| Jump from PDF to source | Cmd-click or Ctrl-click | Opens the source line under a click in the browser PDF; can be Double-click or Off |
| Show the cursor in the PDF after each build | Off | Scrolls the browser PDF to the editor's cursor after every successful build |
| Mark the SyncTeX location in the PDF | On | Briefly highlights the lines **Show in PDF** found |
| PDF colors | Original | **Invert in dark mode** follows the browser's appearance; **Always invert** ignores it |
| PDF color filter | (none) | Tunes the inversion, for example `invert=90 brightness=110 sepia=10`; also `grayscale` and `hue` (degrees) |
| PDF zoom, PDF scrolling, PDF spreads | Viewer default | How the browser PDF first opens |
| Open PDF thumbnails | Off | Opens the thumbnails sidebar with the browser PDF |
| External PDF viewer | (none) | A program **Show in PDF** also runs, such as Skim's `displayline` |
| Preview references on hover | On | In the LaTeX Review editor, shows a label's number and source when you rest on `\ref` and similar |
| Preview citations on hover | On | Shows the bibliography entry of a `\cite` key |
| Preview images on hover | On | Shows the image an `\includegraphics` names |
| Show colour swatches | Off | Draws a small square before xcolor colours |
| Show figures and tables in the outline | On | Lists figures and tables under their sections in the outline |
| Fold sections and environments | On | Shows fold arrows for sections, environments and `% region` blocks in LaTeX Review |
| LaTeX editing shortcuts | On | `Cmd+;` (`Ctrl+;`) chords in the LaTeX Review editor; see **Editing shortcuts** below |
| Continue lists on Enter | Off | Enter at the end of an `\item` line starts a new `\item`; on an empty `\item` it ends the list |
| Display math toggle | `equation*` | The environment `Cmd+; M` turns `\[…\]` into: `equation*` (unnumbered) or `equation` (numbered) |
| Word count in status bar | Off | Shows the `texcount` word count of the document open in the LaTeX Review editor |
| Word count scope | Project | Project counts the main document with its `\input` and `\include` files; File counts only the open file |
| Word count interval | 10 s | Counts at most this often |

With automatic builds off, use **Compile** in the editor or **Rebuild** in the browser. Proposal builds use the same engine, `latexmk` preference and tool search path.

## Guide

<details>
<summary><strong>Editing and building</strong></summary>

- **Compile** builds from saved files. Click the status light to open or close the build log. The tab's **Source** toggle opens Orca's built-in editor.
- Save TeX files and their inputs in Orca to rebuild the PDF. The browser keeps its page and scroll position when a fresh PDF arrives. If a build fails, the last successful PDF stays visible. A save that changes nothing doesn't build. After a change outside the worktree, such as an updated TeX package, use **Compile** or **Rebuild**.
- With `latexmk`, an automatic rebuild starts from the auxiliary files of the last good build, so a small edit usually needs one TeX pass instead of several, and the bibliography and index are made again only when they change. Workshop keeps the result only when those files have settled, as they do in a build from scratch. Otherwise, and when anything goes wrong, it builds from scratch. While an error stays, it stops trying after three saves. **Compile**, **Rebuild**, proposal builds and the check before **Accept all changes** always build from scratch. So does every build with an external build command, TeX and BIB option comments, extra search folders or `filecontents` in the project.
- In the build log, click a diagnostic with a TeX file and line to jump there.
- When the log has an error or warning, click the agent icon to reuse the diagnosis tab for that document. If none exists, choose an agent configured in Orca to start **LaTeX diagnosis · &lt;file&gt;** in the current worktree. Later builds can be sent to the same tab with their diagnostics and log excerpt.
- To jump to an existing chat tab, Workshop uses Orca Computer Use with Accessibility enabled. If it can't select the tab reliably, the build log shows the tab's title.
- While a build runs, **Compile** becomes **Stop build**. **LaTeX: Stop build** in Orca's command palette stops every build in the current worktree. Stopping ends the TeX tools the build started and keeps the last PDF.
- With **Use TeX and BIB option comments** on, comments in the first lines of the main document, before any other line, set build options as in VS Code's LaTeX Workshop: `% !TEX options = -halt-on-error -jobname=thesis` passes engine options (through `-latexoption` with `latexmk`), `% !BIB program = biber` picks `bibtex`, `bibtex8`, `bibtexu`, `upbibtex`, `pbibtex` or `biber`, and `% !BIB options = …` adds its options when a `% !BIB program` comment names the program. A `% !BIB` comment builds without `latexmk`. Only known safe engine options are passed: `-halt-on-error`, `-jobname`, `-8bit`, `-etex`, `-src-specials`, `-kpathsea-debug`, `-enc`, `-mltex`, `-output-comment`, `-parse-first-line`, `-nosocket`, `-safer`, `-utc` and `-papersize`, with values made of letters, digits and `.,:+-_`. For the bibliography, only options that can't write files are passed, such as Biber's `--quiet`, `--sortlocale` and `--mincrossrefs`, or BibTeX's `-min-crossrefs` and `-terse` (plus `bibtex8`'s and `upbibtex`'s own). Others, such as `-shell-escape`, XeLaTeX's `-output-driver` or Biber's `--output-file`, are ignored with a warning in the build log.
- **Files that don't trigger a build** skips automatic builds for changes to matching files, such as `data/**, *.csv` when a script writes results there. **Compile** and **Rebuild** still build.
- **Main document filter** keeps files such as standalone figures from being taken for the main document: `!figures/**` excludes a folder, and `thesis.tex` alone allows only files with that name. An explicit `% !TEX root` comment still wins.
- **Extra TeX and bibliography folders** adds shared style or `.bib` folders to the search path, for example `styles, bib//` (`//` searches subfolders). Relative folders are taken from the worktree. Completion, hover previews, the outline and go to definition search them too.
- A file that starts with `\documentclass[../main.tex]{subfiles}` builds on its own by default. Set **Build a subfile** to **Main document** to build the file it names instead, or to **Ask** to choose each time you open it.
- Workshop builds a copy of your saved files and writes nothing into the worktree. Auxiliary files left there by other tools (a terminal `latexmk`, another editor) are copied into every build, and a stale `.aux` can break it. **Clean aux files** in the build log, or **LaTeX: Clean auxiliary files** in the command palette, removes them from the main document's folder and from subfolders with `.tex` files. It never removes a file Git tracks, and doesn't follow links or enter submodules. **Clean and retry failed builds** instead builds once more without those files when a build fails, leaving your worktree as it is.
- **External build command** replaces `latexmk` and the engine with your own program, for example `make pdf` or `./build.sh %DOC%`. It runs from the root of the build snapshot, never through a shell, so quote arguments with spaces. Placeholders follow VS Code's LaTeX Workshop: `%DOC%` (main document without extension), `%DOC_EXT%`, `%DOCFILE%` (file name without extension), `%DOCFILE_EXT%`, `%DIR%`, `%OUTDIR%`, `%TMPDIR%`, `%WORKSPACE_FOLDER%`, `%RELATIVE_DIR%` and `%RELATIVE_DOC%`. Workshop then reads `<document>.pdf`, its `.synctex.gz`, `.log` and `.blg` from `%OUTDIR%`, or else from the document's folder. Set **External build output folder** when the command writes somewhere else, such as `build`. Copies keep modification times, so `make` rebuilds only what is out of date.
- Direct builds create output directories for nested chapters. Keep document inputs inside the worktree and use relative paths for reproducible snapshots.

</details>

<details>
<summary><strong>Completion</strong></summary>

- The LaTeX Review editor suggests completions as you type. Press Enter or Tab to accept one, or Escape to close the list. Turn **Complete LaTeX in the editor** off to type without suggestions.
- Suggestions come from the saved files of the document being built: Workshop follows `\input`, `\include`, `\subfile` and `\import` from the main document and skips comments and verbatim text. Save a file to include its changes.
- `\ref{`, `\eqref{`, `\cref{`, `\autoref{`, `\pageref{` and the other reference commands list the project's labels. After a successful build, each shows its number and page, such as `(2.1)` or `Figure 3`. Labels added to the open file appear before you save, marked **unsaved**.
- `\cite{`, `\citep{`, `\parencite{`, `\textcite{` and the other citation commands list the entries of the document's `.bib` files, found as TeX finds them. Type any words from the key or from the fields in **Citation fields to search**, in any order: `knuth 1984` finds `knuth84`. After a comma, the next key is completed.
- `\input{`, `\include{`, `\subfile{`, `\includegraphics{`, `\includepdf{`, `\bibliography{` and `\addbibresource{` list matching files in the worktree, relative to the main document's folder as TeX expects. Images in a `\graphicspath` folder are also offered without the folder.
- `\begin{` lists environments, including those the project defines with `\newenvironment` or `\newtheorem`, and inserts the matching `\end` with tab stops for typical arguments. Environments from a package, such as `align` from `amsmath`, appear when the document loads it. `\end{` suggests the innermost open environment first.
- A backslash lists common commands, with tab stops for their arguments, and the macros the project defines with `\newcommand`, `\DeclareMathOperator` or `\def`. Commands from a package appear when the document loads it. Choosing `\ref`, `\cite`, `\begin` or `\includegraphics` opens the suggestions for its argument.
- `\gls{`, `\Glspl{`, `\acrshort{`, `\ac{` and the other glossary commands list the entries defined with `\newglossaryentry` or `\newacronym`. `\usepackage{` and `\documentclass{` list common package and class names.
- With **@ shortcuts** on, `@` followed by a character inserts a symbol: Greek letters (`@a` → `\alpha`, `@G` → `\Gamma`), `@/` → `\frac{}{}`, `@8` → `\infty`, `@<` → `\leq`, `@(` → `\left( \right)` and more; type `@` to see the list. **Custom @ shortcuts** adds or replaces entries with a JSON object such as `{"@R": "\\mathbb{R}", "@v": null}`; `${}` marks a tab stop and `null` removes a shortcut. The shortcuts follow the idea of LaTeX Workshop for VS Code's `@` suggestions.

</details>

<details>
<summary><strong>Build log messages</strong></summary>

- BibTeX and Biber problems appear in the build log as **BibTeX** or **Biber** errors and warnings, read from the bibliography log (`.blg`). Workshop finds the `.bib` file and, for entry warnings such as an empty field, the entry's line. Click one to open the `.bib` file in Orca's editor.
- Bibliography diagnostics go to the diagnosis agent with the TeX ones.
- **Raw TeX log (end)** colours errors and the source line TeX stopped at, warnings, and badboxes.
- With **Notify about build problems** on, a preview build with errors (or warnings, if chosen) shows a desktop notification with the first message. A build with the same message as the previous one stays quiet, so saving repeatedly while you fix it does not pile up notifications. Proposal and inline-diff builds never notify.
- To shorten a noisy log, choose which badboxes to list, or hide messages with a regular expression for each tool, such as `Font shape|hyperref: Token not allowed`. Package warnings are matched with their package name in front, as the log shows them. Errors are never hidden, and an invalid expression is ignored with a warning in the log.

</details>

<details>
<summary><strong>Lint and format</strong></summary>

- Turn on **Lint with ChkTeX** to check the document after each build. ChkTeX reads the saved main document and the files it inputs, and its warnings appear under **Lint** in the build log, with file, line and column. Click one to jump there. A `.chktexrc` beside the main document is read too, but ChkTeX does not run if its `CmdLine` sets output or file options.
- Turn on **Lint with LaCheck** for a second checker. It overlaps with ChkTeX but also reports unmatched `\begin` and `\end`.
- Turn on **Check citations** to run `checkcites` after each successful build. The Lint group lists citations missing from the bibliography, at the first place they are cited, and bibliography entries that are never cited, at their line in the `.bib` file.
- Turn on **Report duplicate labels** to see each place a `\label` name is defined more than once, across the main document and the files it inputs. TeX only says that some labels are multiply defined. Commented-out labels and labels in `verbatim`-like environments are ignored.
- Lint warnings are included when you send a build to the diagnosis agent. If a lint tool is not installed or fails, the Lint group says so and the build is unaffected.
- Click the agent icon in the Lint heading to have an agent fix the warnings. It uses the same tab as build diagnosis, or asks you to choose an agent the first time. Unlike a diagnosis, the agent edits the source files in the current worktree: it fixes the clear cases, skips false positives and lists what it changed.
- **Format .tex files on save** lists fixes to apply when you save a `.tex` file yourself, in the LaTeX Review editor or in Orca's own (**Source**); autosave does not apply them: `quotes` turns `"text"` into ``` ``text'' ```, `inline-math` turns `$x$` into `\(x\)`, `display-math` turns `$$x$$` into `\[x\]`, and `tex-fmt` runs [tex-fmt](https://github.com/WGUNDERWOOD/tex-fmt) when it is installed, with its settings from a `tex-fmt.toml` in your project. Only running text is changed. Comments, code, options, pictures, tables, macro definitions, and the arguments of commands and environments the plugin does not know are left alone, as is a paragraph with anything unclear in it. The plugin reads the main document and its local packages first, and changes nothing if it cannot find or follow them; the plugin log says why. Quotes are changed only in documents without babel or polyglossia, or with only English or French.
- Turn on **Format .bib files on save** to tidy bibliography files when you save them in Orca's editor: one field per line, a two-space indent, lowercase entry types and field names, and values in braces. Comments, `@string`, `@preamble` and `@comment` are kept. The other `.bib` settings add sorting, a field order, aligned `=` signs, quotes instead of braces and `@comment` around repeated keys (keys must match exactly, including case). Sorting keeps `crossref` parents after the entries that use them, and a file header at the top. A file that cannot be parsed is saved unchanged, and the reason is in the plugin log.

</details>

<details>
<summary><strong>PDF viewing and source navigation</strong></summary>

- Click **Show in PDF** (the target icon) in the LaTeX Review editor, or press Cmd+Option+J (Ctrl+Alt+J on Windows and Linux), to scroll the browser PDF to the cursor's line and highlight it for a moment. Turn on **Show the cursor in the PDF after each build** to do this after every successful build, from the LaTeX Review tab you used last. In a long argument or table, where SyncTeX only knows the whole block, the page looks up the words of your line; if they aren't there exactly once, it shows the block. A press also works while text is selected in the browser PDF or an earlier version is shown; only a comment you are writing holds it back. After a build, a selection keeps the current PDF until you clear it.
- Cmd-click (Ctrl-click on Windows and Linux) on the browser PDF to open the source line under the pointer. Orca opens the file in the LaTeX Review editor with the cursor on that line. **Jump from PDF to source** can switch this to a double-click or turn it off. With a double-click, the word it selects is cleared after the jump; drag to select text for a comment.
- Navigation uses the SyncTeX data of the latest PDF, or of the PDF you are looking at for a click. If the file changed since that build, Workshop finds the same line by its text, or says the line is approximate.
- Only `.tex` files in the worktree open. Text from a class, a package or a file outside the worktree shows a message instead.
- **PDF zoom**, **PDF scrolling**, **PDF spreads** and **Open PDF thumbnails** set how the browser PDF first opens. A rebuild keeps the zoom, position, layout, spreads and thumbnails you chose in the viewer.
- To use another PDF viewer as well, set **External PDF viewer** to its command line, starting with the program's absolute path. **Show in PDF** runs it on a copy of the latest PDF (the same file each time, so the viewer can reload it) with `%PDF%`, `%TEX%`, `%LINE%` and `%PAGE%` replaced. For Skim: `/Applications/Skim.app/Contents/SharedSupport/displayline -r %LINE% %PDF% %TEX%`. `%TEX%` is the file in the build snapshot, as SyncTeX knows it. Clicking in an external viewer does not jump back to Orca.
- For reading in the dark, set **PDF colors** to **Invert in dark mode** or **Always invert**. Comment highlights keep their colors. Changes apply to an open browser review within a second.

</details>

<details>
<summary><strong>Hover previews</strong></summary>

- In the LaTeX Review editor, rest the pointer on a reference such as `\ref`, `\eqref` or `\cref` to see the label's number from the last successful build, its file and line, and the source around it. For a label inside an equation, the whole environment is shown. Click the file and line to go there.
- Rest on a `\cite` key (natbib and biblatex commands included) to see its entry: authors, title, venue and year. Entries come from the files named in `\bibliography` or `\addbibresource`, next to the main document.
- Rest on `\includegraphics` to see a PNG, JPEG, GIF, WebP or SVG image. `\graphicspath` and names without an extension work as in TeX. PDF and EPS figures show their file, size and page size, but no image.
- Labels and `\graphicspath` typed in the open file count before you save. Other files, including `.bib` files, are read from disk.
- Turn each preview off under **Preview references on hover**, **Preview citations on hover** and **Preview images on hover** in the plugin settings.
- Turn on **Show colour swatches** to see a small square before xcolor colours: `\definecolor` and `\colorlet`, `\color`, `\textcolor`, `\colorbox` and similar, in the `HTML`, `rgb`, `RGB`, `gray` and `cmyk` models, xcolor's base names and mixes such as `red!30!blue`. Colours defined in the open file are recognised.

</details>

<details>
<summary><strong>Outline and navigation</strong></summary>

- Click **Outline** in the editor toolbar to show the document's sections, figures and tables, including those in files pulled in with `\input`, `\include`, `\subfile` or `\import`. Numbers come from the last successful build. The section holding the cursor is highlighted.
- Type in **Filter outline** to find a section, caption or label anywhere in the project. Click a row to jump to it; a row in another file opens that file in LaTeX Review at the line.
- Press **F12**, or Cmd-click (Ctrl-click on Windows and Linux), on a `\ref`, `\cite`, `\input` or `\includegraphics` argument or on a macro name to go to its `\label`, bibliography entry, file or `\newcommand`. Orca opens `.bib` and image files without a line, so the editor shows the line to look for.
- Fold arrows in the gutter fold sections, environments and `% region` … `% endregion` blocks. **Cmd-Alt-[** and **Cmd-Alt-]** (Ctrl-Shift-[ and Ctrl-Shift-] on Windows and Linux) fold and unfold at the cursor.
- **Ctrl-Shift-Cmd-→** (Shift-Alt-→ on Windows and Linux) grows the selection to the enclosing word, brace group, math, environment body, environment and section; **Ctrl-Shift-Cmd-←** (Shift-Alt-←) steps back.
- The outline and go to definition read saved files, plus the unsaved text of the file you are editing. In files over about 60 KB, the outline, hover previews and F12 use the saved text. A definition outside the worktree isn't opened; the editor shows its path and line.

</details>

<details>
<summary><strong>Editing shortcuts</strong></summary>

These work in the LaTeX Review editor only; Orca's built-in editor does not let plugins edit text. Press `Cmd+;` (`Ctrl+;` on Windows and Linux), release, then press the second key on its own. They follow the VS Code LaTeX Workshop extension, whose `Cmd+L` prefix Orca uses for its right sidebar.

| Keys | Action |
| --- | --- |
| `Cmd+; Enter` | Insert `\item` on a new line |
| `Cmd+; X` | Close the innermost open environment with its `\end{…}` (or `\]`) after the cursor or selection; selected text is kept |
| `Cmd+; J` | Jump between a `\begin{…}` and its `\end{…}` (or `\[` and `\]`); elsewhere, to the enclosing `\begin` |
| `Cmd+; W` | Wrap the selection in a command, `\{…}`, with the cursor where the name goes |
| `Cmd+; Shift+W` | Wrap the selected lines in an environment; type the name once for both `\begin{}` and `\end{}`, then press Escape |
| `Cmd+; B`, `I`, `U`, `E`, `R`, `T`, `S`, `C`, `N` | Toggle `\textbf`, `\textit`, `\underline`, `\emph`, `\textrm`, `\texttt`, `\textsl`, `\textsc`, `\textnormal` |
| `Cmd+; 6`, `Cmd+; -` | Toggle `\textsuperscript`, `\textsubscript` |
| `Cmd+; B`, `I`, `R`, `T`, `S`, `C` in math | Toggle `\mathbf`, `\mathit`, `\mathrm`, `\mathtt`, `\mathsf`, `\mathcal` |
| `Cmd+; Shift+B` | Toggle `\mathbb` |
| `Cmd+; M` | Toggle the display math around the cursor between `\[…\]` and `equation*` (see **Display math toggle**); `equation` and `displaymath` also become `\[…\]` |
| `Cmd+; A` | Select the content of the environment around the cursor; press again for the whole environment, then the enclosing one |
| `Cmd+; H` | Select the section around the cursor, from its heading to the next heading of the same or a higher level; press again for the enclosing section |
| `Cmd+; [`, `Cmd+; ]` | Promote or demote the sectioning commands on the selected lines (`\part` … `\subparagraph`), keeping `*` and short titles; nothing changes if one is already at `\part` or `\subparagraph` |
| `Cmd+; D` | Select the names in both `\begin{…}` and `\end{…}` of the environment around the cursor, to rename them together |
| `Cmd+; O` | Add `% !TEX root = …` pointing to the review's main document at the top of this file, or update the one there |

- With **Continue lists on Enter** on, Enter at the end of an `\item` line adds the next `\item` (`\item[]` after a description item). Enter on an empty `\item` removes it, ending the list. An open completion list still takes Enter first.
- Font keys wrap the selection, or unwrap it when it already is that command. With no selection they unwrap the command around the cursor, or insert an empty one. Inside `\text{…}` in math they use the text commands.
- Turn **LaTeX editing shortcuts** off if another tool needs `Cmd+;` in the editor.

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

<details>
<summary><strong>Highlighting and extras</strong></summary>

- While the plugin is enabled, Orca's own editor highlights `.tex`, `.ltx` and `.ctx` (LaTeX), `.sty`, `.cls`, `.bbx` and `.cbx` (TeX), `.dtx` (DocTeX), `.bib` (BibTeX) and `.bst` (BibTeX style) files, with `%` comments, bracket matching and auto-closing pairs. This covers `.tex` files opened with **Source**; the LaTeX Review editor keeps its own colours. Orca normally colours `.cls` as Apex; disable the plugin to get that back. If Orca's **LaTeX Syntax** plugin is also enabled, either one colours `.tex`, `.ltx` and `.sty`.
- Code inside `minted` and `lstlisting` stays plain.
- Turn on **Word count in status bar** to see the word count of the document in the focused LaTeX Review editor. It counts saved files with `texcount` after each build, or every **Word count interval** when automatic builds are off. Hover for text, header and caption words; click, or run **LaTeX: Count words**, to recount and see headers, floats and formulas too. **No texcount** means it isn't installed: add it with your TeX distribution (`tlmgr install texcount`) or set **Extra TeX bin folder**.
- **⋯** (**More**) at the end of the LaTeX Review editor's toolbar opens a menu for the document you are editing: **Build log**, **Count words** with a breakdown, **Clean aux files** and **Package documentation**.
- Under **Package documentation**, type a package name and choose **Open**, or click one of the packages the document loads (`\usepackage` and `\RequirePackage`, through `\input`, `\include` and `\subfile`). `texdoc` opens its best match in your PDF viewer.
- **Σ** in the LaTeX Review editor's toolbar opens a strip of math symbols: Greek letters, structures such as `\frac{}{}`, relations, operators, arrows, delimiters and more. Type in the filter to narrow it (`arrow`, `alpha`). Clicking a symbol inserts its command at the cursor; text you selected goes inside its braces. Escape closes it.

</details>

## What the plugin does on your machine

LaTeX Workshop is a full-access (`trusted-worker`) plugin: its worker runs as you, outside Orca's permission checks. Orca's permission list covers only what it does through Orca's plugin API: reading its settings, listing workspaces, opening files and, if you turn on **Notify about build problems**, showing notifications. Everything else is listed here:

- **TeX and Git.** It runs your TeX tools (`latexmk`, the engine you chose, `bibtex` or `biber`, or the `bibtex8`, `bibtexu`, `upbibtex` or `pbibtex` a `% !BIB program` comment names, and `latexdiff` for an inline diff) on snapshots of saved files, with shell escape disabled. File names that `latexmk` or XeTeX would run as commands are refused, and project `latexmkrc` and `biber.conf` files are ignored (as is your own `~/.biber.conf`). It runs `git` to snapshot the worktree, build proposal patches and apply accepted edits.
- **kpsewhich.** For citation completion, hover previews and go to definition it runs `kpsewhich` to find a `.bib` file named in the document that is not in the worktree, as TeX would. It reads that file only.
- **Your external build command.** Only when you set **External build command**: it runs that program as you, on the build snapshot, with the same tool search path. Whatever it runs, such as `make` reading the project's Makefile, is outside Workshop's shell-escape guard. If a review agent changed files other than document sources, such as a Makefile or script, Workshop doesn't run the command on its draft until you check those files and choose **Retry result**.
- **Lint and format tools.** When you turn lint on, it runs `chktex` and `lacheck` on your saved files and `checkcites` on the build output; they only read files. With `tex-fmt` in **Format .tex files on save**, it passes the text you save through `tex-fmt --stdin`.
- **texcount and texdoc.** With word count on, or when you ask for a count, it runs `texcount` on your saved `.tex` files: the main file and the inputs Workshop finds inside the worktree, each named by the plugin. It never lets `texcount` follow `\input` itself. When you ask for package documentation in the **More** menu, it runs `texdoc`, which opens the PDF in your system's viewer.
- **Orca's `orca` CLI.** For agent reviews it runs `orca` to create one child worktree per review and remove it after cleanup, list installed agents, start an agent tab there, send it comments, wait for replies, rename and focus its tab, and send build diagnostics to a diagnosis tab.
- **External PDF viewer.** Only if you set one, **Show in PDF** runs that program with the arguments you gave, without a shell.
- **Computer Use.** To jump to an existing chat tab, it reads Orca's window and clicks the tab with `orca computer`. This needs Accessibility enabled and does nothing else.
- **Local files.** Review data lives under `~/.local/share/orca-latex-workshop`. **Clean aux files** deletes untracked files matching **Auxiliary files to clean** in your worktree, only when you ask.
- **Network.** The browser review page is served on a private loopback address (`127.0.0.1`) with a random per-session key. The plugin makes no other network connections and collects no analytics. Biber itself downloads a bibliography when a document names one by web address.

## Development

Install Node.js with npm, then load your checkout:

```sh
npm ci
node --test
orca plugin test .
orca plugin check . --json
orca plugin dev load . --json
```

The CodeMirror bundle in `editor/vendor` and the EmbedPDF files in `browser/vendor/embedpdf` are committed so the plugin runs without `npm`. After changing `editor/vendor/codemirror-entry.mjs` or a pinned version in `package.json`, run `npm run vendor` and commit the result. `npm run vendor -- --check` confirms the committed files match a fresh build.

## Credits and licence

MIT licensed; see [LICENSE](LICENSE).

The worker's compiler, TeX tool detection, diagnostics, SyncTeX parser and CodeMirror bundle derive from [orca-latex-preview at a83c156](https://github.com/shakedm100/orca-latex-preview/tree/a83c1565913d735cff2e1312ebdbfdb6b4d98ca2) by Shaked M. Syntax highlighting uses the TextMate grammars of [vscode-latex-basics](https://github.com/jlelong/vscode-latex-basics) (MIT; [details](syntaxes/README.md)), which also power LaTeX Workshop for VS Code. The editor uses [CodeMirror](https://codemirror.net) ([notices](editor/vendor/NOTICE.txt)). The PDF viewer is [EmbedPDF](https://www.npmjs.com/package/@embedpdf/viewer), copied unmodified under Apache-2.0 without the chunks the review page never loads (its built-in fonts, stamp sheets, inline engine and PDF-form script sandbox) ([notice](browser/vendor/embedpdf/NOTICE.txt)).

LaTeX Workshop for Orca is an independent project. It is not affiliated with the LaTeX Workshop extension for Visual Studio Code, or with Orca or Stably.
