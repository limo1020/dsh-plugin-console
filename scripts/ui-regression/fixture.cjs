// This function runs in the renderer. It has no access to the filesystem, npm or a live profile.
module.exports = function preview({sample,seed}, demo) {
  const params = new URLSearchParams(location.search)
  const reference = params.has('reference')
  const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
  const showcase = !!demo || params.has('demo')
  const profiles = ['desktop','web']
  const count = Math.min(10000, Math.max(0, Number(params.get('count')) || 0))
  const entries = count ? Array.from({ length: count }, (_, i) => {
    const [name, ...data] = sample[i % 10]
    return [name + '-' + i, ...data]
  }) : showcase || reference ? sample.slice(0,10) : sample
  const previous = ['5.9.0', '1.6.1', '0.1.198', '0.5.3', '0.32.2', '0.93.0']
  const now = Date.now()
  const rows = profile => entries.map(([name, version, latest, sourceKind, description], i) => {
    if (reference && i !== 8) sourceKind = "npm"
    if (showcase && profile === 'web' && i === 2) version = '0.1.201'
    const latestVersion = reference ? null : latest
    const installed = showcase || reference || i !== 7
    const inBundles = reference || (i < 6 || i > 7) && i !== 11
    return {
      id: profile + '::' + name, name, profile, version, latestVersion, description, sourceKind,
      spec: sourceKind === 'npm' ? '^' + version : sourceKind + ':example', specVersion: '^' + version,
      rollback: showcase && previous[i] && sourceKind === 'npm' ? {
        id:'sample-' + i,version:previous[i],batchId:'batch-' + Math.floor(i/3),
        savedAt:now - (1 + Math.floor(i/3)) * 86400000
      } : undefined,
      updateAvailable: !!latestVersion, updateKind: latestVersion ? 'npm' : 'none',
      updateError: null, checkedAt: null, descZh: null, homepage: null, repository: null, author: null,
      license: null, keywords: [], hasClient: true, hasServer: false, isBundlePackage: false,
      inBundles, bundleIndex: inBundles ? i : null, disabled: !reference && i === 6, disabledInPatch: i === 11,
      builtin: false, removable: true, depsCount: 0, sizeBytes: null, installedAt: null, path: null,
      remoteGitUrl: null, remoteFrom: null, remoteSpec: null, installed, updateHeld: i === 10
    }
  })
  const settings = {appearanceMode:theme, theme, sidebarWidth:190, sidebarExpanded:true,
    motionLevel:params.get('motion') || 'full', material:'css', uiFontFamily:'', monoFontFamily:'', enhanceContrast:false, customThemes:[],
    proxy:null, autoFallback:true, registry:'https://registry.npmjs.org', concurrency:6, extraPnpmArgs:''}
  const values = {text:'',code:'',terminal:''}
  let cleared = false
  const actions = {
    listSystemFonts: async () => ({fonts:['Segoe UI', 'Cascadia Mono', 'Microsoft YaHei UI'],source:'registry',count:3}),
    readFonts: async profile => ({ok:true, profile, values, homePatchValues:values, patchPath:'示例配置 / cordis.patch.yml',
      keys:Object.fromEntries(Object.keys(values).map(key=>[key,{present:false,value:'',line:null}]))}),
    marketList: async () => ({...seed, fetchedAt:Date.now(), needsRefresh:false}),
    checkUpdates:async profile => Object.fromEntries(rows(profile).map(row=>[row.name,{...row, checkedAt:Date.now()}])),
    settingsSet: async patch => {
      Object.assign(settings, patch)
      return {...settings}
    },
    settingsGet:async () => ({...settings}),
    profiles:async () => profiles.map(name => ({name, dir:'测试', hasNodeModules:true,
      depCount:rows(name).length, bundleCount:rows(name).filter(p=>p.inBundles).length})),
    runtimeInfo:async () => ({nodePath:'node', pnpmPath:'pnpm', desktopVersion:'0.2.0', warnings:[]}),
    plugins:async profile => rows(profile),
    checkUpgrade: async profile => ({
      byId: Object.fromEntries(rows(profile).filter(row => row.installed).map(row =>
        [row.id, {status:'unknown', reasons:['离线预览没有本机插件文件和版本声明。']}])),
      configNotes: []
    }),
    pluginGallery:async (_,name) => ({ok:true, name, images:[], origin:null, links:[], warnings:[], error:null}),
    pluginIcon:async () => ({ok:false}),
    windowState:async () => ({maximized:false, focused:true}),
    dshStatus:async () => ({running:false, pids:[], exePath:null, installRoot:null, checkedAt:Date.now()}),
    netHealthGet:async () => ({mode:'direct'}),
    activityClear:async () => { cleared = true },
    activityList:async () => showcase && !cleared ? [
      ['app','启动插件台'], ['environment','已找到桌面端和 Web 端配置'],
      ['network','当前网络为直连'], ['updates','已完成版本检查，有 2 项可更新']
    ].map(([source,message],i) => ({source,message, id:String(i), level:'info',at:Date.now()-(4-i)*1000})) : [],
    runOp:async () => {throw Error('只读测试')}
  }
  demo?.({ actions, rows, seed, values })
  window.dsh = new Proxy(actions,{get: (obj,key) => Object.hasOwn(obj,key) ? obj[key] :
    String(key).startsWith('on') ? () => () => {} : async () => null})
}
