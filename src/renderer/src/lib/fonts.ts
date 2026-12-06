const GENERIC = new Set([
  'serif', 'sans-serif', 'monospace', 'system-ui', 'cursive', 'fantasy',
  'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong'
])

export function fontStack(input: string, fallback: string): string {
  const families = input.split(',').map((part) => part.replace(/['"\\\u0000-\u001f\u007f]/g, '').trim())
    .filter(Boolean).map((name) => GENERIC.has(name.toLowerCase()) ? name : `"${name}"`)
  return [...families, fallback].join(', ')
}
