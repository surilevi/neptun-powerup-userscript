/**
 * How NPU compares Neptun's Hungarian UI text: lower case, diacritics removed,
 * whitespace collapsed. "Tárgy  felvétele" and "targy felvetele" compare equal.
 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/**
 * An element's text with a space between text nodes. `textContent` concatenates
 * adjacent elements without one, so Neptun 2026.3.6's planner header reads
 * "BMEVIHVAS00" followed by its count badge "1" as "BMEVIHVAS001".
 */
export function readSpacedText(root: Node): string {
  const parts: string[] = []
  const walker = (root.ownerDocument ?? document).createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent?.trim()
    if (text) parts.push(text)
  }
  return parts.join(' ')
}

export function pad2(value: number): string {
  return value < 10 ? `0${value}` : `${value}`
}
