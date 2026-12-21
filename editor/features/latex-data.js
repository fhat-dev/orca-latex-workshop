// Built-in data for LaTeX completion: environments and commands with snippet templates, and the
// default `@` shortcuts. Hand-written; the shortcut list is modelled on the defaults of LaTeX
// Workshop for VS Code (MIT, https://github.com/James-Yu/LaTeX-Workshop).
//
// Templates use CodeMirror snippet syntax: `${}` is a tab stop and `${text}` a tab stop with
// placeholder text (fields with the same text are linked, and a bare number is a numbered field,
// so placeholders here are words). `\\{` gives a literal brace. A package name, or several separated
// by `|`, limits an entry to documents that load one of them.

/** [name, arguments after \begin{name}, body, package] */
export const ENVIRONMENTS = [
  ['document', '', ''],
  ['abstract', '', ''],
  ['itemize', '', '\\item ${}'],
  ['enumerate', '', '\\item ${}'],
  ['description', '', '\\item[${}] ${}'],
  ['figure', '[${htbp}]', '\\centering\n\t${}\n\t\\caption{${}}\n\t\\label{fig:${}}'],
  ['figure*', '[${htbp}]', '\\centering\n\t${}\n\t\\caption{${}}\n\t\\label{fig:${}}'],
  ['table', '[${htbp}]', '\\centering\n\t\\caption{${}}\n\t\\label{tab:${}}\n\t${}'],
  ['table*', '[${htbp}]', '\\centering\n\t\\caption{${}}\n\t\\label{tab:${}}\n\t${}'],
  ['tabular', '{${cols}}', ''],
  ['tabular*', '{${width}}{${cols}}', ''],
  ['tabularx', '{${\\linewidth}}{${cols}}', '', 'tabularx'],
  ['longtable', '{${cols}}', '', 'longtable'],
  ['array', '{${cols}}', ''],
  ['center', '', ''],
  ['flushleft', '', ''],
  ['flushright', '', ''],
  ['minipage', '{${\\linewidth}}', ''],
  ['quote', '', ''],
  ['quotation', '', ''],
  ['verse', '', ''],
  ['verbatim', '', ''],
  ['titlepage', '', ''],
  ['thebibliography', '{${widest label}}', '\\bibitem{${}} ${}'],
  ['appendix', '', '', 'appendix'],
  ['equation', '', ''],
  ['equation*', '', '', 'amsmath'],
  ['align', '', '', 'amsmath'],
  ['align*', '', '', 'amsmath'],
  ['alignat', '{${pairs}}', '', 'amsmath'],
  ['alignat*', '{${pairs}}', '', 'amsmath'],
  ['flalign', '', '', 'amsmath'],
  ['flalign*', '', '', 'amsmath'],
  ['gather', '', '', 'amsmath'],
  ['gather*', '', '', 'amsmath'],
  ['multline', '', '', 'amsmath'],
  ['multline*', '', '', 'amsmath'],
  ['split', '', '', 'amsmath'],
  ['aligned', '', '', 'amsmath'],
  ['gathered', '', '', 'amsmath'],
  ['subequations', '', '', 'amsmath'],
  ['cases', '', '', 'amsmath'],
  ['dcases', '', '', 'mathtools'],
  ['matrix', '', '', 'amsmath'],
  ['pmatrix', '', '', 'amsmath'],
  ['bmatrix', '', '', 'amsmath'],
  ['Bmatrix', '', '', 'amsmath'],
  ['vmatrix', '', '', 'amsmath'],
  ['Vmatrix', '', '', 'amsmath'],
  ['smallmatrix', '', '', 'amsmath'],
  ['displaymath', '', ''],
  ['eqnarray', '', ''],
  ['proof', '', '', 'amsthm'],
  ['subfigure', '{${0.45\\linewidth}}', '\\centering\n\t${}\n\t\\caption{${}}', 'subcaption'],
  ['subtable', '{${0.45\\linewidth}}', '\\centering\n\t${}\n\t\\caption{${}}', 'subcaption'],
  ['wrapfigure', '{${r}}{${0.4\\linewidth}}', '\\centering\n\t${}', 'wrapfig'],
  ['tikzpicture', '', '', 'tikz'],
  ['axis', '', '', 'pgfplots'],
  ['lstlisting', '', '', 'listings'],
  ['minted', '{${language}}', '', 'minted'],
  ['algorithm', '', '', 'algorithm|algorithm2e'],
  ['algorithmic', '', '', 'algorithmic|algpseudocode|algorithmicx'],
  ['comment', '', '', 'comment'],
  ['landscape', '', '', 'pdflscape'],
  ['multicols', '{${columns}}', '', 'multicol'],
  ['frame', '{${title}}', '', 'beamer'],
  ['block', '{${title}}', '', 'beamer'],
  ['alertblock', '{${title}}', '', 'beamer'],
  ['exampleblock', '{${title}}', '', 'beamer'],
  ['columns', '', '\\column{${0.5\\textwidth}}\n\t${}', 'beamer'],
  ['column', '{${0.5\\textwidth}}', '', 'beamer']
]

/** Classes that load packages, so their environments and commands apply. */
export const CLASS_PACKAGES = {
  beamer: ['beamer', 'amsmath', 'amsthm', 'graphicx', 'hyperref'],
  amsart: ['amsmath', 'amsthm'],
  amsbook: ['amsmath', 'amsthm'],
  amsproc: ['amsmath', 'amsthm']
}

/** Packages that load others. */
export const PACKAGE_IMPLIES = {
  mathtools: ['amsmath'],
  amssymb: ['amsfonts'],
  tikz: ['pgf', 'xcolor'],
  pgfplots: ['tikz', 'pgf', 'xcolor'],
  subcaption: ['caption'],
  biblatex: [],
  natbib: [],
  cleveref: [],
  algorithm2e: ['algorithm']
}
