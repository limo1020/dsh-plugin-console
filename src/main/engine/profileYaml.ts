/** 只补齐已有 DSH profile 缺少的 pnpm 基线，不改已设值或安装安全策略。 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isMap, parseDocument } from 'yaml'

const FILE = 'pnpm-workspace.yaml'

function yamlPath(profileDir: string): string {
  return join(profileDir, FILE)
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-').replace('Z', '')
}

/** YAML 里当 key 用：带 : / # @ 空格 的东西一律单引号包起来 */
function backupYaml(profileDir: string): string | null {
  const src = yamlPath(profileDir)
  if (!existsSync(src)) return null
  const dir = join(profileDir, '.dsh-console', 'backup')
  try {
    mkdirSync(dir, { recursive: true })
    const dest = join(dir, `${FILE}.${stamp()}.bak`)
    copyFileSync(src, dest)
    return dest
  } catch {
    return null
  }
}

function writeAtomic(dir: string, text: string): void {
  const target = yamlPath(dir)
  const tmp = `${target}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, text, { encoding: 'utf8' })
    renameSync(tmp, target)
  } catch (err) {
    try {
      rmSync(tmp, { force: true })
    } catch {
      /* 清不掉也没关系 */
    }
    throw err
  }
}

/** 补齐两项宿主兼容默认值；只读一次，最多写一次，保留原有注释和键。 */
export function ensurePnpmBaseline(profileDir: string): string[] {
  const path = yamlPath(profileDir)
  const text = existsSync(path) ? readFileSync(path, 'utf8') : "packages: ['.']\n"
  const document = parseDocument(text)
  if (document.errors.length || (document.contents && !isMap(document.contents))) {
    throw new Error(`无法安全修改 ${FILE}：不是单个 YAML 映射`)
  }
  const pairs = [['nodeLinker', 'hoisted'], ['autoInstallPeers', 'false']] as const
  const missing = pairs.filter(([key]) => !document.has(key))
  if (!missing.length) return []
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  for (const [key, value] of missing) document.set(key, value === 'false' ? false : value)
  const tail = text.endsWith(eol) || !text ? text : text + eol
  const simpleAppend = `${tail}${missing.map(([key, value]) => `${key}: ${value}`).join(eol)}${eol}`
  // 流式映射、显式文档结尾等写法不能追加块键，改用 YAML 的文档对象。
  const appended = parseDocument(simpleAppend)
  const next = !appended.errors.length && missing.every(([k]) => appended.has(k))
    ? simpleAppend : document.toString().replace(/\n/g, eol)
  if (existsSync(path) && !backupYaml(profileDir)) throw new Error(`无法备份 ${FILE}，未改动原文件`)
  writeAtomic(profileDir, next)
  return missing.map(([key, value]) => `${key}: ${value}`)
}
