import { opendir, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** Bounded, non-blocking size measurement for a single plugin. */
export async function directorySize(root: string): Promise<number | null> {
  const pending = [root]
  const deadline = Date.now() + 2500
  let bytes = 0
  let entries = 0
  try {
    while (pending.length) {
      const path = pending.pop()!
      if (Date.now() >= deadline) return null
      for await (const entry of await opendir(path)) {
        if (++entries > 20_000 || Date.now() >= deadline) return null
        const child = join(path, entry.name)
        if (entry.isDirectory()) pending.push(child)
        else if (entry.isFile()) bytes += (await stat(child)).size
      }
    }
    return bytes
  } catch {
    return null
  }
}
