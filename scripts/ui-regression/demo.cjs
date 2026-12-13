// Only embedded in the downloadable demo. No Electron modules or disk access.
module.exports = function demo({ actions, rows, seed, values }) {
  const tip = '网页预览使用示例配置，不会操作电脑上的 DSH。'
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  function subscribe() {
    const callbacks = new Set()
    return [
      fn => { callbacks.add(fn); return () => callbacks.delete(fn) },
      data => callbacks.forEach(fn => fn(data))
    ]
  }
  const [onToast, toast] = subscribe()
  const [onOpProgress, step] = subscribe()
  let active = null
  const [onUpdateProgress, progress] = subscribe()
  const notice = (title = '此操作需要桌面版') => toast({level: 'info', title, detail:tip})
  const desktopOnly = async () => { notice(); return null }
  const unavailable = async () => { throw new Error(tip) }
  const fonts = ['serif','sans-serif','monospace','system-ui','Georgia','Noto Serif CJK SC','Microsoft YaHei UI','PingFang SC','Songti SC','SimSun','Cascadia Mono','Courier New','Times New Roman','Segoe UI']
  const typefaces = new Map()
  let running = false
  const dshStatus = async () => ({running,pids:running ? [1024] : [],exePath:null,installRoot:null,checkedAt:Date.now()})
  const simulatedPower = async next => {
    await pause(320)
    running = next
    return {ok:true,message:next?'示例 DSH 已启动':'示例 DSH 已退出',status:await dshStatus()}
  }
  const catalog = seed.plugins.filter(row=>row.npm).map(row=>({
    name:row.npm,version:row.version || '1.0.0',description:typeof row.description==='string'?row.description:row.description?.zh || row.description?.en,
    publisher:row.owner,keywords:row.categories||[],score:1,updatedAt:null,links:{npm:null,homepage:null,repository:null}
  }))
  const parseSpec = async raw => {
    const git = /^(?:https?:\/\/github\.com\/|github:|[\w.-]+\/)/i.test(raw)
    return {ok:true,kind:git?'git':'npm',raw,normalized:raw,packageName:git?null:raw.replace(/@[^/]+$/,''),owner:null,repo:null,ref:null,subdir:null,reason:'网页预览',error:null}
  }
  const getUpdates = actions.checkUpdates
  Object.assign(actions, {
    onToast, onOpProgress, onUpdateProgress, dshStatus, parseSpec,
    dshStart:()=>simulatedPower(true),dshStop:()=>simulatedPower(false),restartDsh:()=>simulatedPower(true),
    async listSystemFonts(){ return {fonts,source:'registry',count:fonts.length} },
    async readFonts(profile) {
      const saved = typefaces.get(profile) || values
      return {ok:true,profile,values:saved,homePatchValues:values,patchPath:'示例配置 / cordis.patch.yml',
        keys:Object.fromEntries(Object.entries(saved).map(([key,value],i)=>[key,{present:!!value,value,line:i+1}]))}
    },
    async writeFonts(profile, patch) {
      const next = { ...(typefaces.get(profile) || values) }
      for (const [key, value] of Object.entries(patch)) next[key] = value || ''
      typefaces.set(profile,next)
      return {ok:true,changed:Object.keys(patch),skipped:[],note:'已应用到示例配置，刷新网页即可还原。'}
    },
    async checkUpdates(profile, names) {
      const plugins = rows(profile).filter(row=>!names || names.includes(row.name))
      for (const [i,row] of plugins.entries()) {
        if (plugins.length <= 50) await pause(360)
        progress({profile,done:i+1,total:plugins.length,name:row.name,result:'ok'})
      }
      const result = await getUpdates(profile)
      return names ? Object.fromEntries(plugins.map(p=>[p.name,result[p.name]])) : result
    },
    async registrySearch(query) {
      await pause(180)
      return catalog.filter(row=>(row.name+' '+row.description).toLowerCase().includes(query.trim().toLowerCase()))
    },
    async installPreview(profile, input) {
      const parsed = await parseSpec(input)
      const pkg = catalog.find(p=>p.name===parsed.packageName)
      const installed = rows(profile).find(row=>row.name===parsed.packageName)
      return {profile,parsed,resolvedName:parsed.packageName,resolvedVersion:pkg?.version||installed?.version||null,
        resolvedDescription:pkg?.description||installed?.description||null,isDshPlugin:null,alreadyInstalled:installed?.version||null,
        warnings:['网页仅演示安装流程，不访问远端仓库，也不会写入本机。'],error:null}
    },
    async runOp({kind, profile}) {
      if (kind !== 'install' && kind !== 'update' && kind !== 'update-all') return unavailable()
      const startedAt = Date.now()
      const opId = 'demo-' + startedAt
      active = opId
      step({opId,phase:'preparing'})
      await pause(860)
      for (let i = 1; i <= 12 && active === opId; i++) {
        step({opId,phase:'installing',counts:{resolved:i*4,reused:i,downloaded:i*2,added:i-1}})
        await pause(240)
      }
      if (active === opId) {
        step({opId,phase:'verifying'})
        await pause(920)
      }
      const ok = active === opId
      active = null
      return {opId,kind,profile,ok,startedAt,endedAt:Date.now(),changes:[],code:ok?0:null,
        message:ok?'演示完成，未修改本机或示例清单。':'演示已取消。',restartRequired:false}
    },
    async cancelOp(id) {
      if (id !== active) return false
      active = null
      return true
    },
    releaseNotes:async()=>[], startupReview:unavailable,
    versions:async name=>({name,ok:false,kind:'unknown',options:[],warnings:[],error:tip}),
    exportManifest:async()=>({ok:false,error:tip}), importManifest:unavailable,
    windowMinimize:desktopOnly, windowClose:desktopOnly, revealPath:desktopOnly, openExternal:desktopOnly,
    async windowToggleMaximize() {
      try {
        if (document.fullscreenElement) await document.exitFullscreen()
        else await document.documentElement.requestFullscreen()
      } catch { notice('浏览器未允许全屏') }
      return {maximized:!!document.fullscreenElement,fullscreen:!!document.fullscreenElement,focused:true}
    },
    onWindowState(fn) {
      const update=()=>fn({focused:true,maximized:!!document.fullscreenElement,fullscreen:!!document.fullscreenElement})
      document.addEventListener('fullscreenchange',update)
      return ()=>document.removeEventListener('fullscreenchange',update)
    },
    activityCopy:async text=>{ try {await navigator.clipboard.writeText(text)} catch {throw Error('请允许浏览器访问剪贴板')} },
    activityOpenFolder:desktopOnly,pickDirectory:desktopOnly,pickDshExe:desktopOnly,
    envRedetect:actions.runtimeInfo,probeDir:unavailable,proxyTest:unavailable,
    netHealthProbe:actions.netHealthGet,marketRefresh:actions.marketList
  })
}
