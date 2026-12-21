# Syntax grammars

These TextMate grammars and language configurations give `.tex`, `.sty`, `.cls`, `.dtx`, `.bib` and `.bst` files LaTeX Workshop's colours in Orca's own editor. The grammars are copied unmodified from [jlelong/vscode-latex-basics](https://github.com/jlelong/vscode-latex-basics) at commit `631591bcccbedb703825d1d7e9c35bbf90a35ebc` (MIT, see [LICENSE.txt](LICENSE.txt)), where the grammars of the [LaTeX Workshop](https://github.com/James-Yu/LaTeX-Workshop) extension for VS Code are maintained.

| File | Scope | Source path |
| --- | --- | --- |
| `LaTeX.tmLanguage.json` | `text.tex.latex` | `syntaxes/LaTeX.tmLanguage.json` |
| `TeX.tmLanguage.json` | `text.tex` | `syntaxes/TeX.tmLanguage.json` |
| `DocTeX.tmLanguage.json` | `text.tex.doctex` | `syntaxes/DocTeX.tmLanguage.json` |
| `Bibtex.tmLanguage.json` | `text.bibtex` | `syntaxes/Bibtex.tmLanguage.json` |
| `BibTeX-style.tmLanguage.json` | `source.bst` | `syntaxes/BibTeX-style.tmLanguage.json` |
| `*-language-configuration.json` | | `languages/*-language-configuration.json`, converted |

The language configurations are converted to the subset Orca reads: comment markers, brackets, and auto-closing and surrounding pairs written as `{ "open", "close" }`. Orca takes at most 64 brackets and pairs of 1 to 8 characters, so the `\biggl`/`\Biggl` forms of `\langle`, `|`, `\vert` and `\|` are left out of the LaTeX brackets, and DocTeX's pairs that close with nothing are dropped. Indentation, folding and word patterns are not read by Orca and are left out.

Left out: the embedded C++ grammar (`source.cpp.embedded.latex`, 523 KB) and the combined Markdown grammar (`text.tex.markdown_latex_combined`), and the Sweave/Weave grammars. Orca leaves a scope it doesn't know uncoloured, so `minted` and `lstlisting` bodies stay plain.

## LaTeX grammar

As vscode-latex-basics notes, `LaTeX.tmLanguage.json` is based on https://github.com/textmate/latex.tmbundle/blob/master/Syntaxes/LaTeX.plist but has been largely modified. The original file falls under the following license:

    Permission to copy, use, modify, sell and distribute this
    software is granted. This software is provided "as is" without
    express or implied warranty, and with no claim as to its
    suitability for any purpose.

To update, copy the same files from a newer commit and change the commit above.
