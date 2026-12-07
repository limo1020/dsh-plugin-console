import type { PluginRecord } from '../../shared/types'

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** Keep the first exact manifest key, including npm aliases and scoped names. */
export function indexBundlePositions(bundles: readonly string[]): Map<string, number> {
  const positions = new Map<string, number>()
  for (let i = 0; i < bundles.length; i++) {
    const name = bundles[i]!
    if (!positions.has(name)) positions.set(name, i)
  }
  return positions
}

const PACKAGE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i
const ALIAS = /^npm:((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?:@[^\s]+)?$/i

/** Required manifest declarations. No environment probing or package execution. */
export function declaredDependencyNames(manifest: unknown): string[] {
  const pkg = object(manifest)
  const names = new Set<string>()
  const optional = object(pkg?.optionalDependencies)
  const peerMeta = object(pkg?.peerDependenciesMeta)
  const include = (name: string, spec: unknown) => {
    if (!PACKAGE.test(name) || typeof spec !== 'string' || !spec.trim()) return
    names.add(name)
    const alias = ALIAS.exec(spec.trim())?.[1]
    if (alias) names.add(alias)
  }
  for (const [name, spec] of Object.entries(object(pkg?.dependencies) ?? {})) {
    if (!optional || !Object.hasOwn(optional, name)) include(name, spec)
  }
  for (const [name, spec] of Object.entries(object(pkg?.peerDependencies) ?? {})) {
    if (object(peerMeta?.[name])?.optional !== true) include(name, spec)
  }
  return [...names]
}

/** Only displays manifest declarations, rather than reimplementing the host's gate. */
export function declaredDshCompatibility(manifest: unknown): PluginRecord['declaredCompatibility'] {
  const pkg = object(manifest)
  if (!pkg) return undefined
  const text = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 240) || undefined : undefined
  const engine = text(object(pkg.engines)?.dsh)
  const peers = Object.entries(object(pkg.peerDependencies) ?? {}).flatMap(([name, value]) => {
    const requirement = text(value)
    if (!requirement || !PACKAGE.test(name) || !/^@deepseek-ai\/dsh(?:-|$)/.test(name)) return []
    return [{ name, requirement }]
  })
  return engine || peers.length ? { engine, peers } : undefined
}
