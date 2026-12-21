import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expandRange, foldRanges, tokenAt } from '../editor/features/navigation-structure.js'

const DOC = String.raw`\documentclass{article}
\begin{document}
\section{One}
Text with $a + {b}$ here.
\begin{itemize}
  \item First
  % \end{itemize} in a comment
  \item Second
\end{itemize}
\subsection{One.A}
More.

% region notes
Notes.
% endregion
\section{Two}
\begin{verbatim}
\begin{fake}
\end{verbatim}
Last.
\end{document}
`

test('fold ranges cover sections, environments and regions', () => {
  const ranges = Object.fromEntries(foldRanges(DOC))
  assert.deepEqual(ranges, {
    2: 20, // document, up to the line before \end{document}
    3: 15, // \section{One} up to \section{Two}
    5: 8, // itemize, the commented \end is ignored
    10: 15, // subsection
    13: 14, // region
    16: 20, // \section{Two} to \end{document}
    17: 18 // verbatim, its fake \begin ignored
  })
})

test('a section folds without its trailing blank lines', () => {
  assert.deepEqual(Object.fromEntries(foldRanges('\\section{A}\ntext\n\n\n\\section{B}\nx')), { 1: 2, 5: 6 })
})

test('expand selection grows through LaTeX structure', () => {
  const at = DOC.indexOf('b}$')
  const steps = []
  let range = [at, at]
  for (let i = 0; i < 8; i++) {
    range = expandRange(DOC, ...range)
    if (!range) break
    steps.push(DOC.slice(...range))
  }
  assert.equal(steps[0], 'b')
  assert.equal(steps[1], '{b}')
  assert.equal(steps[2], 'a + {b}')
  assert.equal(steps[3], '$a + {b}$')
  assert.match(steps[4], /^\\section\{One\}[\s\S]*Notes\.\n% endregion$/)
  assert.match(steps[5], /^\\section\{One\}[\s\S]*Last\.$/)
  assert.equal(steps.at(-1), DOC)

  const item = DOC.indexOf('First')
  const inside = expandRange(DOC, item, item + 'First'.length)
  assert.equal(DOC.slice(...inside), String.raw`\item First
  % \end{itemize} in a comment
  \item Second`)
  assert.equal(DOC.slice(...expandRange(DOC, ...inside)), String.raw`\begin{itemize}
  \item First
  % \end{itemize} in a comment
  \item Second
\end{itemize}`)
})

test('the token under the cursor names what to look up', () => {
  const line = String.raw`See \cref{fig:a,tab:b} and \citep[p.~3]{knuth, lamport} or \input{ch/intro} \R % \ref{x}`
  const at = (text, offset = 0) => tokenAt(line, line.indexOf(text) + offset)
  assert.deepEqual(at('tab:b', 2), { kind: 'ref', name: 'tab:b', command: 'cref' })
  assert.deepEqual(at('\\cref', 2), { kind: 'ref', name: 'fig:a', command: 'cref' })
  assert.deepEqual(at('lamport', 1), { kind: 'cite', name: 'lamport', command: 'citep' })
  assert.equal(at('p.~3', 1), null)
  assert.deepEqual(at('ch/intro', 3), { kind: 'input', name: 'ch/intro', command: 'input' })
  assert.deepEqual(at('\\R', 1), { kind: 'macro', name: 'R', command: 'R' })
  assert.equal(at('\\ref{x}', 2), null)
  assert.equal(at('See', 1), null)
  assert.deepEqual(tokenAt(String.raw`\subimport{chapters/}{one}`, 22), { kind: 'input', name: 'one', dir: 'chapters/', command: 'subimport' })
  assert.deepEqual(tokenAt(String.raw`\includegraphics[width=3cm]{fig/plot}`, 30), { kind: 'graphics', name: 'fig/plot', command: 'includegraphics' })
  assert.equal(tokenAt(String.raw`\label{x}`, 7), null)
})

test('an unbalanced $ in a URL or an earlier paragraph does not flip math', () => {
  const grow = (text, word) => {
    const at = text.indexOf(word)
    return text.slice(...expandRange(text, at, at + word.length))
  }
  assert.equal(grow(String.raw`Costs 5\$ or \url{a$b}. Then $a+b$ and $c$.`, 'and'), String.raw`Costs 5\$ or \url{a$b}. Then $a+b$ and $c$.`)
  assert.equal(grow('Typing $x\n\nThen $a$ and $c$.', 'and'), 'Typing $x\n\nThen $a$ and $c$.')
  assert.equal(grow(String.raw`\verb|$| then $a$ and $c$`, 'and'), String.raw`\verb|$| then $a$ and $c$`)
})

test('stray brackets in math do not pair across formulas', () => {
  const text = String.raw`\textbf{ $[0,1)$ and $(2,3]$ more}`
  const at = text.indexOf('and')
  assert.equal(text.slice(...expandRange(text, at, at + 3)), String.raw` $[0,1)$ and $(2,3]$ more`)
  const item = String.raw`\item[label] x \\[2pt] y`
  assert.equal(item.slice(...expandRange(item, item.indexOf('label'), item.indexOf('label') + 5)), '[label]')
})

test('every \\begin on a line can fold and \\verb text is ignored', () => {
  const text = String.raw`\begin{minipage}{a}
x
\end{minipage}\hfill\begin{minipage}{b}
y
\end{minipage}
\verb|\begin{itemize}|
z`
  assert.deepEqual(Object.fromEntries(foldRanges(text)), { 1: 2, 3: 4 })
})
