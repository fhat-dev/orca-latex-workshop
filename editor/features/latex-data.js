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

// Commands: `name|arguments|packages|r`. Arguments use snippet syntax. A final `r` reopens
// completion after inserting, for commands whose (first) argument has its own suggestions.
const COMMAND_TABLE = `
documentclass|{\${}}||r
usepackage|{\${}}||r
RequirePackage|{\${}}||r
begin|{\${}}||r
end|{\${}}||r
input|{\${}}||r
include|{\${}}||r
includeonly|{\${}}||r
subfile|{\${}}|subfiles|r
includegraphics|{\${}}|graphicx|r
includepdf|{\${}}|pdfpages|r
graphicspath|{{\${}}}|graphicx
bibliography|{\${}}||r
bibliographystyle|{\${plain}}
addbibresource|{\${}}|biblatex|r
printbibliography||biblatex
label|{\${}}
ref|{\${}}||r
eqref|{\${}}|amsmath|r
pageref|{\${}}||r
autoref|{\${}}|hyperref|r
nameref|{\${}}|hyperref|r
cref|{\${}}|cleveref|r
Cref|{\${}}|cleveref|r
cite|{\${}}||r
nocite|{\${}}||r
citep|{\${}}|natbib|r
citet|{\${}}|natbib|r
citeauthor|{\${}}|natbib|biblatex|r
citeyear|{\${}}|natbib|biblatex|r
parencite|{\${}}|biblatex|r
textcite|{\${}}|biblatex|r
autocite|{\${}}|biblatex|r
footcite|{\${}}|biblatex|r
part|{\${title}}
chapter|{\${title}}
section|{\${title}}
section*|{\${title}}
subsection|{\${title}}
subsection*|{\${title}}
subsubsection|{\${title}}
subsubsection*|{\${title}}
paragraph|{\${title}}
subparagraph|{\${title}}
appendix
tableofcontents
listoffigures
listoftables
maketitle
title|{\${}}
author|{\${}}
date|{\${\\today}}
today
thanks|{\${}}
and
item
caption|{\${}}
centering
footnote|{\${}}
footnotemark
footnotetext|{\${}}
marginpar|{\${}}
emph|{\${}}
textbf|{\${}}
textit|{\${}}
texttt|{\${}}
textsc|{\${}}
textsf|{\${}}
textrm|{\${}}
textsl|{\${}}
textup|{\${}}
textmd|{\${}}
underline|{\${}}
textsuperscript|{\${}}
textsubscript|{\${}}
textcolor|{\${red}}{\${}}|xcolor|color
color|{\${red}}|xcolor|color
colorbox|{\${yellow}}{\${}}|xcolor|color
definecolor|{\${name}}{\${HTML}}{\${}}|xcolor|color
url|{\${}}|hyperref|url
href|{\${url}}{\${text}}|hyperref
hypersetup|{\${}}|hyperref
tiny
scriptsize
footnotesize
small
normalsize
large
Large
LARGE
huge
Huge
bfseries
itshape
ttfamily
scshape
normalfont
newline
linebreak
newpage
clearpage
cleardoublepage
pagebreak
noindent
indent
par
hfill
vfill
hspace|{\${}}
vspace|{\${}}
hspace*|{\${}}
vspace*|{\${}}
smallskip
medskip
bigskip
quad
qquad
mbox|{\${}}
makebox|[\${width}]{\${}}
fbox|{\${}}
framebox|[\${width}]{\${}}
parbox|{\${width}}{\${}}
raisebox|{\${height}}{\${}}
rule|{\${width}}{\${height}}
pagestyle|{\${plain}}
thispagestyle|{\${empty}}
pagenumbering|{\${arabic}}
setlength|{\${\\parindent}}{\${}}
addtolength|{\${}}{\${}}
setcounter|{\${}}{\${}}
addtocounter|{\${}}{\${}}
newcounter|{\${}}
stepcounter|{\${}}
arabic|{\${}}
roman|{\${}}
alph|{\${}}
newcommand|{\\\${name}}[\${args}]{\${}}
renewcommand|{\\\${name}}{\${}}
providecommand|{\\\${name}}{\${}}
newenvironment|{\${name}}{\${}}{\${}}
renewenvironment|{\${name}}{\${}}{\${}}
NewDocumentCommand|{\\\${name}}{\${m}}{\${}}
newtheorem|{\${name}}{\${Title}}
theoremstyle|{\${definition}}|amsthm
DeclareMathOperator|{\\\${name}}{\${}}|amsmath
LaTeX
TeX
ldots
dots
cdots
vdots
ddots
frac|{\${}}{\${}}
dfrac|{\${}}{\${}}|amsmath
tfrac|{\${}}{\${}}|amsmath
sqrt|{\${}}
binom|{\${}}{\${}}|amsmath
sum
prod
int
iint|amsmath
oint
lim
limsup
liminf
sup
inf
max
min
log
ln
exp
sin
cos
tan
det
partial
nabla
infty
left
right
big
Big
bigg
Bigg
mathrm|{\${}}
mathbf|{\${}}
mathit|{\${}}
mathsf|{\${}}
mathtt|{\${}}
mathcal|{\${}}
mathbb|{\${}}|amsfonts
mathfrak|{\${}}|amsfonts
boldsymbol|{\${}}|amsmath
text|{\${}}|amsmath
operatorname|{\${}}|amsmath
overline|{\${}}
underbrace|{\${}}_{\${}}
overbrace|{\${}}^{\${}}
hat|{\${}}
widehat|{\${}}
tilde|{\${}}
widetilde|{\${}}
bar|{\${}}
vec|{\${}}
dot|{\${}}
ddot|{\${}}
tag|{\${}}|amsmath
notag|amsmath
nonumber
intertext|{\${}}|amsmath
alpha
beta
gamma
delta
epsilon
varepsilon
zeta
eta
theta
vartheta
iota
kappa
lambda
mu
nu
xi
pi
varpi
rho
varrho
sigma
varsigma
tau
upsilon
phi
varphi
chi
psi
omega
Gamma
Delta
Theta
Lambda
Xi
Pi
Sigma
Upsilon
Phi
Psi
Omega
times
cdot
circ
pm
mp
div
cup
cap
setminus
subset
subseteq
supset
supseteq
in
notin
ni
emptyset
varnothing|amssymb
forall
exists
neg
land
lor
wedge
vee
oplus
otimes
leq
geq
neq
approx
equiv
sim
simeq
cong
propto
ll
gg
to
gets
mapsto
rightarrow
leftarrow
leftrightarrow
Rightarrow
Leftarrow
Leftrightarrow
implies|amsmath
iff|amsmath
uparrow
downarrow
langle
rangle
lfloor
rfloor
lceil
rceil
SI|{\${}}{\${}}|siunitx
si|{\${}}|siunitx
num|{\${}}|siunitx
qty|{\${}}{\${}}|siunitx
unit|{\${}}|siunitx
gls|{\${}}|glossaries|glossaries-extra|r
Gls|{\${}}|glossaries|glossaries-extra|r
glspl|{\${}}|glossaries|glossaries-extra|r
acrshort|{\${}}|glossaries|glossaries-extra|r
acrlong|{\${}}|glossaries|glossaries-extra|r
acrfull|{\${}}|glossaries|glossaries-extra|r
printglossaries||glossaries|glossaries-extra
newglossaryentry|{\${label}}{name={\${}}, description={\${}}}|glossaries|glossaries-extra
newacronym|{\${label}}{\${short}}{\${long}}|glossaries|glossaries-extra
subcaption|{\${}}|subcaption
captionof|{\${figure}}{\${}}|caption|capt-of
toprule|booktabs
midrule|booktabs
bottomrule|booktabs
cmidrule|{\${}}|booktabs
hline
cline|{\${}}
multicolumn|{\${n}}{\${c}}{\${}}
multirow|{\${n}}{*}{\${}}|multirow
frametitle|{\${}}|beamer
framesubtitle|{\${}}|beamer
pause|beamer
only|<\${}>{\${}}|beamer
uncover|<\${}>{\${}}|beamer
alert|{\${}}|beamer
usetheme|{\${}}|beamer
draw|tikz
node|tikz
path|tikz
usetikzlibrary|{\${}}|tikz
todo|{\${}}|todonotes
lipsum|[\${1-3}]|lipsum
`

function parseCommands(table) {
  const commands = []
  for (const line of table.trim().split('\n')) {
    const parts = line.split('|')
    const name = parts[0]
    // The arguments may themselves contain `|` (\verb), so look for the flags from the end.
    const restart = parts.at(-1) === 'r'
    if (restart) parts.pop()
    commands.push({ name, args: parts[1] ?? '', packages: parts.slice(2).join('|') || undefined, restart })
  }
  return commands
}

/** { name, args, packages, restart } */
export const COMMANDS = parseCommands(COMMAND_TABLE)

/** `@` shortcuts: the character after `@` and the snippet it inserts. */
export const AT_SHORTCUTS = {
  a: '\\alpha', b: '\\beta', c: '\\chi', d: '\\delta', e: '\\varepsilon', f: '\\varphi', g: '\\gamma',
  h: '\\eta', i: '\\iota', k: '\\kappa', l: '\\lambda', m: '\\mu', n: '\\nu', o: '\\omega', p: '\\pi',
  q: '\\theta', r: '\\rho', s: '\\sigma', t: '\\tau', u: '\\upsilon', v: '\\vee', w: '\\wedge',
  x: '\\xi', y: '\\psi', z: '\\zeta',
  D: '\\Delta', F: '\\Phi', G: '\\Gamma', L: '\\Lambda', O: '\\Omega', P: '\\Pi', Q: '\\Theta',
  S: '\\Sigma', U: '\\Upsilon', X: '\\Xi', Y: '\\Psi', N: '\\nabla', I: '\\int_{${}}^{${}}',
  0: '\\emptyset', 2: '\\sqrt{${}}', 6: '\\partial', 8: '\\infty',
  '/': '\\frac{${}}{${}}', '%': '\\frac{${}}{${}}', '@': '\\circ', '.': '\\cdot', '*': '\\times',
  '+': '\\bigcup', '-': '\\bigcap', '<': '\\leq', '>': '\\geq', '=': '\\equiv', '~': '\\approx',
  '!': '\\neq', '|': '\\mid', ':': '\\colon', ',': '\\nonumber', '^': '\\hat{${}}', '_': '\\bar{${}}',
  '(': '\\left( ${} \\right)', '[': '\\left[ ${} \\right]', '{': '\\left\\\\{ ${} \\right\\\\}'
}

/** Common packages offered after \usepackage{, besides those the project already loads. */
export const PACKAGES = (
  'amsmath amssymb amsthm amsfonts mathtools bm siunitx physics graphicx xcolor tikz pgfplots ' +
  'hyperref cleveref url booktabs tabularx longtable multirow array caption subcaption float ' +
  'wrapfig geometry fancyhdr setspace parskip titlesec enumitem microtype inputenc fontenc lmodern ' +
  'fontspec unicode-math polyglossia babel csquotes biblatex natbib glossaries glossaries-extra ' +
  'listings minted algorithm algpseudocode algorithm2e todonotes lipsum xspace etoolbox xparse ' +
  'ifthen calc comment verbatim fancyvrb pdfpages pdflscape multicol appendix footmisc threeparttable ' +
  'makecell diagbox colortbl soul ulem cancel nicefrac xfrac mhchem chemfig standalone subfiles import ' +
  'tcolorbox mdframed framed hyphenat ragged2e luacode'
).split(' ')

/** Common document classes offered after \documentclass{. */
export const CLASSES = (
  'article report book letter beamer memoir amsart amsbook scrartcl scrreprt scrbook standalone ' +
  'minimal IEEEtran llncs acmart elsarticle revtex4-2 moderncv tufte-handout'
).split(' ')
