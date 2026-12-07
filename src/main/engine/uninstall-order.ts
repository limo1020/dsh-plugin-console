/** Schedule selected dependents first; callers still check each dependent was actually removed. */
export function uninstallOrder(targets: string[], neededBy: ReadonlyMap<string, readonly string[]>): string[] {
  const selected = new Set(targets)
  const visited = new Set<string>()
  const ordered: string[] = []
  const visit = (name: string): void => {
    if (visited.has(name)) return
    visited.add(name)
    for (const dependent of neededBy.get(name) ?? []) {
      if (selected.has(dependent)) visit(dependent)
    }
    ordered.push(name)
  }
  for (const name of selected) visit(name)
  return ordered
}
