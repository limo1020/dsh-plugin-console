import { opendir, stat } from 'node:fs/promises'
import { join } from 'node:path'

const MAX_ENTRIES = 20_000
const STAT_BATCH = 32

/** Bounded, non-blocking size measurement for a single plugin. */
export async function directorySize(root: string): Promise<number | null> {
  const pending = [root]
  const files: string[] = []
  const deadline = Date.now() + 2500
  let bytes = 0
  let entries = 0

  const flush = async (): Promise<void> => {
    const stats = await Promise.all(files.map((path) => stat(path)))
    files.length = 0
    for (const info of stats) bytes += info.size
  }

  try {
    while (pending.length) {
      const path = pending.pop()!
      if (Date.now() >= deadline) return null
      for await (const entry of await opendir(path)) {
        if (++entries > MAX_ENTRIES || Date.now() >= deadline) return null
        if (entry.isDirectory()) pending.push(join(path, entry.name))
        else if (entry.isFile()) {
          files.push(join(path, entry.name))
          if (files.length === STAT_BATCH) await flush()
        }
      }
    }
    if (files.length) await flush()
    return Date.now() >= deadline ? null : bytes
  } catch {
    return null
  }
}
