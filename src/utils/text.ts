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

export function pad2(value: number): string {
  return value < 10 ? `0${value}` : `${value}`
}
