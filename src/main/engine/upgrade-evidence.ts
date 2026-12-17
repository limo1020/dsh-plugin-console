import { parse } from '@babel/parser'
import { traverseFast, type Node } from '@babel/types'
import { parse as parseYaml } from 'yaml'
import { asObject } from './asset-metadata'

export const legacyExecutor = /^(?:@deepseek-ai\/dsh-)?tool-executor-(native|ptc)(?:\/|$)/
export const authService = /^@deepseek-ai\/dsh-(?:llm-deepseek(?:-api-key|-account)?|model-deepseek|web-deepseek-api|web-(?:search|fetch)(?:-deepseek)?)(?:\/|$)/
const removedImports = new Set([
  'CONFIGURED_AGENT_IDENTITIES_KEY', 'LauncherAgentIdentity', 'ConfiguredAgentIdentities',
  'CreateSessionOptions', 'PrepareSessionOptions', 'RestoredSessionOptions', 'SessionForkSource',
  'ResolvedToolSet', 'ToolActivationContext', 'ToolActivationError', 'RunCodeConfig', 'createRunCodeTool'
])
const factories = new Set(['createAgent', 'resume', 'createFromData'])

function key(node?: Node | null): string {
  if (node?.type === 'Identifier') return node.name
  if (node?.type === 'StringLiteral') return node.value
  return ''
}

function member(node?: Node | null): string {
  if (node?.type !== 'MemberExpression' && node?.type !== 'OptionalMemberExpression') return ''
  return node.computed && node.property.type !== 'StringLiteral' ? '' : key(node.property)
}

function end(node?: Node | null): string {
  return member(node) || key(node)
}

// Match actual syntax, including optional chaining and literal property access.
// Plain text in comments, documentation strings and generated source maps is not evidence.
export function inspectCode(path: string, source: string) {
  const file = parse(source, {
    sourceType: 'unambiguous', attachComment: false,
    plugins: [/\.[cm]?tsx?$/i.test(path) ? 'typescript' : 'jsx', ...(/\.tsx$/i.test(path) ? ['jsx' as const] : [])]
  })
  const hits = new Map<string, string>()
  const aliases = new Map<string, string>()
  const agentHandles = new Set<string>()
  let needsAuth = false
  let ambiguousPrepare = false
  let dynamicAccess = false
  const imported = (name: string) => aliases.get(name) ?? name
  traverseFast(file, node => {
    const hit = (reason: string) => {
      if (!hits.has(reason)) hits.set(reason, path + ':' + node.loc?.start.line + ' · ' + reason)
    }
    const checkMember = (owner: string, method: string) => {
      if ((owner === 'agentLoop' || owner === 'AgentLoop') && factories.has(method)) {
        hit('agentLoop.' + method + ' 已移除，请改用 ctx.agents')
      }
      if (method === 'configuredAgentIdentities') hit('启动器身份 configuredAgentIdentities 已移除')
      if (method === 'dispose' && agentHandles.has(owner)) hit('agentLoop.create 返回 Agent，无法按 AgentHandle 释放')
      if (owner === 'Session' && ['create', 'fromRestore'].includes(method)) {
        hit('旧 Session.' + method + '，请改用 SessionData')
      }
      if (['sessions', 'SessionStore', 'sessionStore'].includes(owner) && ['create', 'fork'].includes(method)) {
        hit('SessionStore.' + method + ' 已移除')
      }
      if (owner === 'tools' && ['setExecutor', 'resolve', 'executable', 'definitions', 'schemas'].includes(method)) {
        hit('tools.' + method + ' 已移除')
      }
    }
    if (node.type === 'ImportDeclaration') {
      const module = node.source.value
      if (legacyExecutor.test(module)) hit('旧工具执行器 ' + module)
      if (authService.test(module)) needsAuth = true
      for (const spec of node.specifiers) {
        if (spec.type !== 'ImportSpecifier') continue
        const name = key(spec.imported)
        if (module.startsWith('@deepseek-ai/dsh')) {
          aliases.set(spec.local.name, name)
          if (removedImports.has(name)) hit('已移除的导入 ' + name)
        } else if (name === 'Session') aliases.set(spec.local.name, 'other')
      }
    }
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
      const init = node.init?.type === 'AwaitExpression' ? node.init.argument : node.init
      if (member(init) === 'agentLoop') aliases.set(node.id.name, 'agentLoop')
      if (init?.type === 'CallExpression' && init.callee.type === 'MemberExpression' &&
          member(init.callee) === 'create' && imported(end(init.callee.object)) === 'agentLoop') {
        agentHandles.add(node.id.name)
      }
    }
    if (node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern') {
      const owner = imported(end(node.init))
      for (const prop of node.id.properties) {
        if (prop.type !== 'ObjectProperty') continue
        const name = key(prop.key)
        if (name === 'agentLoop' && prop.value.type === 'Identifier') aliases.set(prop.value.name, 'agentLoop')
        checkMember(owner, name)
      }
    }
    if (node.type === 'MemberExpression' || node.type === 'OptionalMemberExpression') {
      const owner = imported(end(node.object))
      const method = member(node)
      if (!method && node.computed && ['agentLoop', 'AgentLoop', 'Session', 'SessionStore', 'sessions', 'tools'].includes(owner)) {
        dynamicAccess = true
      }
      checkMember(owner, method)
    }
    if (node.type !== 'CallExpression' && node.type !== 'OptionalCallExpression') return
    const { callee, arguments: args } = node
    const method = imported(end(callee))
    const owner = callee.type === 'MemberExpression' || callee.type === 'OptionalMemberExpression' ? end(callee.object) : ''
    const first = args[0]
    if (method === 'plugin' && /^(?:agentLoop|AgentLoop|(?:@deepseek-ai\/dsh-)?agent-loop)$/.test(imported(end(first))) &&
        args[1]?.type === 'ObjectExpression' && args[1].properties.some(p => p.type === 'ObjectProperty' && key(p.key) === 'agents')) {
      hit('agent-loop 的声明式 agents 已移除')
    }
    if (method === 'createRunCodeTool') hit('createRunCodeTool 已移除')
    if (first?.type === 'StringLiteral') {
      if (first.value === 'agent-loop/config-start-failed') hit('agent-loop/config-start-failed 事件已移除')
      if (method === 'require' || callee.type === 'Import') {
        if (legacyExecutor.test(first.value)) hit('旧工具执行器 ' + first.value)
        if (authService.test(first.value)) needsAuth = true
      }
    }
    if (['sessions', 'SessionStore', 'sessionStore'].includes(owner) && method === 'prepare') {
      if (first?.type === 'StringLiteral' || first?.type === 'TemplateLiteral' || /^(?:id|sessionId)$/i.test(end(first))) {
        hit('SessionStore.prepare 需要 SessionData，不能传入 ID')
      } else if (!/data$/i.test(end(first))) ambiguousPrepare = true
    }
    if (owner === 'tools') {
      if (method === 'get' && member(first) === 'name' && member(args[1]) === 'agent') {
        hit('策略读取工具定义应改用 exec.definition')
      }
      if (method === 'register' && args[1]?.type === 'ObjectExpression' &&
          args[1].properties.some(p => p.type === 'ObjectProperty' && key(p.key) === 'when')) {
        hit('tools.register 的 when 条件已移除')
      }
    }
  })
  return { risks: [...hits.values()], needsAuth, ambiguousPrepare, dynamicAccess, hasCode: file.program.body.length > 0 }
}

/** Cordis rows can be nested inside an insert or preset. Only agent-loop owns the removed agents option. */
export function inspectCordis(path: string, value: unknown) {
  const risks = new Set<string>()
  const inserted = new Set<string>()
  let needsAuth = false
  function walk(item: unknown, inserting = false, depth = 0) {
    if (depth > 48) throw Error('配置嵌套过深')
    if (Array.isArray(item)) {
      for (const child of item) walk(child, inserting, depth + 1)
      return
    }
    const row = asObject(item)
    if (!row) return
    if (inserting && typeof row.name === 'string' && row.disabled !== true) {
      const pkg = /^(?:@[^/]+\/)?[^./][^/]*/.exec(row.name)?.[0]
      if (pkg) inserted.add(pkg)
    }
    const check = (name: unknown, config: unknown) => {
      if (typeof name !== 'string') return
      if (/^(?:@deepseek-ai\/dsh-)?agent-loop$/.test(name) && Object.hasOwn(asObject(config) ?? {}, 'agents')) {
        risks.add(path + ' · agent-loop 的声明式 agents 已移除（含空数组）')
      }
      if (legacyExecutor.test(name)) risks.add(path + ' · 旧工具加载项 ' + name)
      if (authService.test(name)) needsAuth = true
    }
    check(row.id, row.config ?? row)
    check(row.name, row.config ?? row)
    for (const [name, nested] of Object.entries(row)) {
      check(name, asObject(nested)?.config ?? nested)
      walk(nested, name === 'insert', depth + 1)
    }
  }
  const parsed = typeof value === 'string' ? parseYaml(value, { maxAliasCount: 0, logLevel: 'error' }) : value
  if (!Array.isArray(parsed) && !asObject(parsed)) throw Error('缺少可检查的 Cordis 配置')
  walk(parsed)
  return { risks: [...risks], inserted, needsAuth }
}
