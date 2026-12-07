const GENERIC = new Set([
  'serif', 'sans-serif', 'monospace', 'system-ui', 'cursive', 'fantasy',
  'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong'
])

export function fontStack(input: string, fallback: string): string {
  const families: string[] = []
  // A quote starts a quoted family only at the start of an item; apostrophes in
  // unquoted family names are ordinary text. Commas inside quotations stay literal.
  const cleaned = input.replace(/[\u0000-\u001f\u007f]/g, '')
  for (const match of cleaned.matchAll(/(?:^|,)\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^,]*))\s*(?=,|$)/g)) {
    const quoted = match[1] ?? match[2]
    const name = (quoted === undefined ? match[3] : quoted.replace(/\\(.)/g, '$1'))?.trim()
    if (!name) continue
    families.push(quoted === undefined && GENERIC.has(name.toLowerCase()) ? name : JSON.stringify(name))
  }
  return [...families, fallback].join(', ')
}
