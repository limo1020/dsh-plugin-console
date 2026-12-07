import { realpathSync } from 'node:fs'
import type { InstallQueueTarget } from '../../shared/types'

export function matchesQueueDirectory(target: InstallQueueTarget, dir: string): boolean {
  if (target.dir !== dir) return false
  try {
    return target.realDir === realpathSync(dir)
  } catch {
    return false
  }
}

export function hasQueuedDependency(pkg: Record<string, unknown>, name: string): boolean {
  const fields = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
  return fields.some(field => {
    const dependencies = pkg[field]
    return Boolean(dependencies && typeof dependencies === 'object' && Object.hasOwn(dependencies, name))
  })
}
