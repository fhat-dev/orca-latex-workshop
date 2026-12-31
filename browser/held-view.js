// Keeps what the viewer shows on the screen while it opens a new version of the PDF. The viewer
// starts each document empty, on its first page, and draws it piece by piece, so a rebuild would
// flash white and jump. A still copy lies on top until the pages under it are drawn.

const viewRoot = (container) => container.querySelector('embedpdf-viewer')?.shadowRoot
const PICTURE = 'img[draggable="false"]'
// The viewer draws a page twice: a small picture of all of it, then sharp pieces placed on it.
const isPiece = (image) => image.style.left !== ''
const drawn = (image) => image.complete && image.naturalWidth > 0
const within = ({ left, top, right, bottom }, x, y) => x >= left && x <= right && y >= top && y <= bottom

function still(image) {
  const canvas = document.createElement('canvas')
  canvas.width = image.naturalWidth
  canvas.height = image.naturalHeight
  canvas.setAttribute('style', image.getAttribute('style') ?? '')
  // The filter for inverted pages is set on pictures only.
  canvas.style.filter = getComputedStyle(image).filter
  canvas.getContext('2d').drawImage(image, 0, 0)
  return canvas
}

function copyOf(root, bounds) {
  const visible = (element) => {
    const box = element.getBoundingClientRect()
    return box.bottom > bounds.top && box.top < bounds.bottom && box.right > bounds.left && box.left < bounds.right
  }
  const scrolled = []
  const copy = (node) => {
    if (node.matches?.(PICTURE)) return drawn(node) && visible(node) ? still(node) : document.createElement('span')
    const clone = node.cloneNode(false)
    for (const child of node.childNodes) clone.append(copy(child))
    if (node.scrollTop || node.scrollLeft) scrolled.push([clone, node.scrollTop, node.scrollLeft])
    return clone
  }
  const nodes = [...root.childNodes].map(copy)
  return { nodes, scroll: () => { for (const [clone, top, left] of scrolled) clone.scrollTo(left, top) } }
}

/**
 * Covers the viewer in `container` with a still copy of itself.
 * @returns {{ ready: () => Promise<void>, release: () => void }}  `ready` waits until the pages
 *   underneath are drawn as sharply as the copy, or for as long as that is worth waiting for
 */
export function holdView(container, { limit = 2500 } = {}) {
  const held = document.createElement('div')
  // Where the copy shows a sharp page: there the new one has to be sharp too.
  let spots = []
  try {
    const viewer = container.querySelector('embedpdf-viewer')
    const root = viewer.shadowRoot
    const bounds = container.getBoundingClientRect()
    const pictures = [...root.querySelectorAll(PICTURE)].filter(drawn)
    const sharp = pictures.filter(isPiece)
    const boxes = (sharp.length ? sharp : pictures).map((image) => image.getBoundingClientRect())
    for (let row = 1; row < 16; row++) {
      for (let column = 1; column < 12; column++) {
        const x = bounds.left + bounds.width * column / 12
        const y = bounds.top + bounds.height * row / 16
        if (boxes.some((box) => within(box, x, y))) spots.push([x, y])
      }
    }
    const { nodes, scroll } = copyOf(root, bounds)
    for (const { name, value } of viewer.attributes) held.setAttribute(name, value)
    held.dataset.heldView = ''
    held.inert = true
    held.setAttribute('aria-hidden', 'true')
    const shadow = held.attachShadow({ mode: 'open' })
    shadow.adoptedStyleSheets = [...root.adoptedStyleSheets]
    shadow.append(...nodes)
    container.append(held)
    scroll()
  } catch {
    // The copy is only for looks: without it the new version still opens.
    held.remove()
    spots = []
  }

  function covered() {
    const now = viewRoot(container)
    const pictures = [...now?.querySelectorAll(PICTURE) ?? []]
    const waiting = pictures.filter((image) => !drawn(image)).map((image) => image.getBoundingClientRect())
    const boxes = pictures.filter((image) => drawn(image) && isPiece(image)).map((image) => image.getBoundingClientRect())
    const small = pictures.filter((image) => drawn(image) && !isPiece(image)).map((image) => image.getBoundingClientRect())
    const on = (list, [x, y]) => list.some((box) => within(box, x, y))
    return spots.every((spot) => !on(waiting, spot) && (boxes.length ? on(boxes, spot) : on(small, spot)))
  }

  return {
    async ready() {
      const until = performance.now() + (spots.length ? limit : 0)
      while (!covered() && performance.now() < until) await new Promise((resolve) => setTimeout(resolve, 16))
      // What was drawn last reaches the screen with the next frame. A page in the background has none.
      await Promise.race([new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        new Promise((resolve) => setTimeout(resolve, 100))])
    },
    release: () => held.remove()
  }
}
