/**
 * remote.ts —— 给「本地来源」的包追回远程坐标。
 *
 * 要解决的问题（用户实测反馈）：
 *   一个从 GitHub 装的插件，profile 里的 spec 被写成了本地 tarball：
 *     dsh-purge-community = file:C:/Users/.../pkgs/<sha>/dsh-purge-community-1.6.69.tgz
 *   于是界面把它判成「本地文件」，既不给更新按钮，也不解释为什么。
 *   可那个包自己的 package.json 里明明写着远程出处：
 *     dsh.install.git     = https://github.com/kingcharleslzy-ai/dsh-purge.git
 *     dsh.install.tarball = https://github.com/.../releases/latest/download/...tgz
 *     repository.url      = git+https://github.com/kingcharleslzy-ai/dsh-purge.git
 *
 * 这里做的事：把这三处声明读出来，并提供一个「问远端最新 tag 是哪个」的能力，
 * 让 updates.ts 能把「本地 tarball」也纳入更新检查。
 *
 * 边界：
 *   - 只读、不写任何文件；不改 profile。
 *   - 永不抛异常，读不到就返回空坐标（调用方按「没有远程来源」处理）。
 *   - 不走 api.github.com（未认证额度早被打光）——只用本机 git ls-remote 与纯文本 URL。
 */

import { existsSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import * as pnpm from './pnpm'
import { applyProxyEnv, RouteFailure, withNetworkRoute } from './nethealth'
import { safeLogText } from '../activity'
import { pickLatestTag } from './version-order'


export interface RemoteLatest {
  /** 远端最新 tag 原名（如 `v1.6.70`） */
  tag: string
  /** 从 tag 名里剥出来的版本号（如 `1.6.70`） */
  version: string
  /** 可直接拿去做 `pnpm add` 的 spec */
  spec: string
}

/* ------------------------------------------------------------------ *
 * 读包内的远程声明
 * ------------------------------------------------------------------ */



function strOf(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim()
  return s === '' ? null : s
}

/**
 * 把各种写法的仓库地址归一成 `https://host/owner/repo.git`。
 * 认得：git+https://…、git://…、git@github.com:owner/repo.git、owner/repo、github:owner/repo。
 */
export function normalizeGitUrl(raw: string | null): string | null {
  const s = strOf(raw)
  if (!s) return null

  let t = s.trim()

  // `git+https://…` / `git+ssh://…`
  if (t.startsWith('git+')) t = t.slice(4)

  // `github:owner/repo`
  if (t.startsWith('github:')) {
    const rest = t.slice('github:'.length)
    const cut = rest.split('#')[0] ?? rest
    return `https://github.com/${cut.replace(/\.git$/, '')}.git`
  }

  // `git@github.com:owner/repo.git`
  const scp = /^git@([^:]+):(.+)$/.exec(t)
  if (scp) {
    const host = scp[1]
    const path = (scp[2] ?? '').replace(/\.git$/, '')
    if (host && path) return `https://${host}/${path}.git`
  }

  // `git://host/owner/repo`
  if (t.startsWith('git://')) t = `https://${t.slice(6)}`

  // `https://host/owner/repo` —— 补 .git 尾巴（ls-remote 对两种都认，补上更稳）
  if (/^https?:\/\//i.test(t)) {
    const bare = t.split('#')[0] ?? t
    if (/\.git$/i.test(bare)) return bare
    return `${bare.replace(/\/+$/, '')}.git`
  }

  // `owner/repo` 简写（GitHub）
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(t)) {
    return `https://github.com/${t}.git`
  }

  return null
}

/** 从 `https://github.com/owner/repo.git` 拆出 `owner/repo` */
export function repoSlugOf(gitUrl: string | null): string | null {
  const s = strOf(gitUrl)
  if (!s) return null
  const m = /github\.com[/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/i.exec(s)
  if (!m) return null
  const owner = m[1]
  const repo = m[2]
  return owner && repo ? `${owner}/${repo}` : null
}


/* ------------------------------------------------------------------ *
 * 问远端：最新 tag 是哪个
 * ------------------------------------------------------------------ */

let gitPathCache: string | null | undefined

function gitCandidates(): string[] {
  const out: string[] = []
  const pf = process.env['ProgramFiles']
  const pf86 = process.env['ProgramFiles(x86)']
  const local = process.env['LOCALAPPDATA']

  if (pf) {
    out.push(join(pf, 'Git', 'cmd', 'git.exe'))
    out.push(join(pf, 'Git', 'bin', 'git.exe'))
  }
  if (pf86) {
    out.push(join(pf86, 'Git', 'cmd', 'git.exe'))
    out.push(join(pf86, 'Git', 'bin', 'git.exe'))
  }
  if (local) out.push(join(local, 'Programs', 'Git', 'cmd', 'git.exe'))
  out.push(join(homedir(), 'scoop', 'shims', 'git.exe'))
  out.push(join(homedir(), '.local', 'bin', 'git.exe'))

  const pathVar = process.env['PATH'] ?? process.env['Path'] ?? ''
  for (const dir of pathVar.split(delimiter)) {
    if (!dir) continue
    out.push(join(dir, 'git.exe'))
    out.push(join(dir, 'git'))
  }
  return out
}

/** 找 git 绝对路径。不能直接给 pnpm.runCommand 传 'git'（它会 existsSync 判失败） */
function resolveGitPath(): string | null {
  if (gitPathCache !== undefined) return gitPathCache
  let found: string | null = null
  for (const candidate of gitCandidates()) {
    try {
      if (candidate && existsSync(candidate)) {
        found = candidate
        break
      }
    } catch {
      /* 单个候选探测失败不影响继续 */
    }
  }
  gitPathCache = found
  return found
}

function gitEnv(proxy: string | null): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env }
  applyProxyEnv(env, proxy)
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_ASKPASS = 'echo'
  env.LC_ALL = 'C'
  return env
}

const GIT_TIMEOUT_MS = 20 * 1000

export async function readGitRefs(
  url: string,
  flags: string[],
  refs: string[] = [],
  timeoutMs = GIT_TIMEOUT_MS
): Promise<{ ok: true; log: string } | { ok: false; error: string }> {
  const gitPath = resolveGitPath()
  if (!gitPath) return { ok: false, error: '没找到 git 命令，无法读取远端版本（试过常见安装目录和 PATH）' }
  try {
    const log = await withNetworkRoute(`Git ${safeLogText(url)}`, async (proxy) => {
      const git = gitEnv(proxy)
      const index = Number(git.GIT_CONFIG_COUNT) || 0
      git.GIT_CONFIG_COUNT = String(index + 2)
      git[`GIT_CONFIG_KEY_${index}`] = 'http.proxy'
      git[`GIT_CONFIG_VALUE_${index}`] = proxy ?? ''
      const origin = new URL(url).origin
      git[`GIT_CONFIG_KEY_${index + 1}`] = `http.${origin}.proxy`
      git[`GIT_CONFIG_VALUE_${index + 1}`] = proxy ?? ''
      const result = await pnpm.runCommand(gitPath, ['ls-remote', ...flags, '--', url, ...refs], {
        cwd: tmpdir(),
        env: git,
        timeoutMs
      }).done
      if (result.code === 0) return result.log
      const tail = [...new Set(result.log.trim().split(/\r?\n/).filter(Boolean))].slice(-5).join('\n')
      const error = safeLogText(`git 退出码 ${result.code ?? '—'}${tail ? `\n${tail}` : ''}`)
      if (/proxy|connect tunnel|failed to connect|timed? out|connection (?:reset|refused|closed)|ssl|tls|could not resolve|empty reply|early eof|returned error: (?:502|503|504)|超时/i.test(tail)) {
        throw new RouteFailure(error)
      }
      throw new Error(error)
    })
    return { ok: true, log }
  } catch (error) {
    return { ok: false, error: safeLogText(error instanceof Error ? error.message : String(error)) }
  }
}

/** Prefer a stable published tag, with correct ordering within prerelease-only repos. */
export async function latestGitTag(
  gitUrl: string
): Promise<{ ok: true; latest: RemoteLatest } | { ok: false; error: string }> {
  const url = normalizeGitUrl(gitUrl)
  if (!url) return { ok: false, error: '这不是一个可用的 git 地址' }

  const result = await readGitRefs(url, ['--tags', '--refs'])
  if (!result.ok) return { ok: false, error: `读远端标签失败：${result.error}` }

  const tags: string[] = []
  for (const line of result.log.split('\n')) {
    const m = /refs\/tags\/(\S+)\s*$/.exec(line.trim())
    const tag = m?.[1]
    if (tag && tag !== '') tags.push(tag)
  }
  if (tags.length === 0) return { ok: false, error: '这个仓库没有打任何标签，没法判断新版本' }

  const best = pickLatestTag(tags)
  if (!best) return { ok: false, error: '仓库的标签里没有版本号，没法比较新旧' }

  const slug = repoSlugOf(url)
  const spec = slug ? `github:${slug}#${best.tag}` : `${url}#${best.tag}`
  return { ok: true, latest: { tag: best.tag, version: best.version, spec } }
}


/**
 * 从 spec 里直接读出仓库地址（`rec.remoteGitUrl` 为空时的兜底）。
 *
 * 什么时候会用到：从 GitHub 装的包，node_modules 里的 package.json 既没写
 * `dsh.install.git` 也没写 `repository` —— 元数据干净得很，但 spec 本身
 * （`github:owner/repo#v1.2.3`）就是坐标。不兜这一下，这类包的更新按钮永远出不来。
 */
export function gitUrlFromSpec(spec: string): string | null {
  const raw = String(spec || '').trim()
  if (raw === '') return null
  const bare = (raw.split('#')[0] ?? '').trim()
  if (bare === '') return null
  if (/^github:/i.test(bare) || /^(git\+|git:|https?:|ssh:|git@)/i.test(bare)) {
    return normalizeGitUrl(bare)
  }
  return null
}
