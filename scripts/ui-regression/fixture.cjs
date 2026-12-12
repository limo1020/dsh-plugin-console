// This function runs in the renderer. It has no access to the filesystem, npm or a live profile.
module.exports = function preview(sample) {
  const params = new URLSearchParams(location.search)
  const reference = params.has('reference')
  const theme = params.get('theme') === 'dark' ? 'dark' : 'light'
  const profiles = ['desktop','web']
  const rows = profile => (reference ? sample.slice(0,10) : sample).map(([name, version, latest, sourceKind, description], i) => {
    if (reference && i !== 8) sourceKind = "npm"
    const latestVersion = reference ? null : latest
    const installed = reference || i !== 7
    const inBundles = reference || (i < 6 || i > 7) && i !== 11
    return {
      id: profile + '::' + name, name, profile, version, latestVersion, description, sourceKind,
      spec: sourceKind === 'npm' ? '^' + version : sourceKind + ':example', specVersion: '^' + version,
      updateAvailable: !!latestVersion, updateKind: latestVersion ? 'npm' : 'none',
      updateError: null, checkedAt: null, descZh: null, homepage: null, repository: null, author: null,
      license: null, keywords: [], hasClient: true, hasServer: false, isBundlePackage: false,
      inBundles, bundleIndex: inBundles ? i : null, disabled: !reference && i === 6, disabledInPatch: i === 11,
      builtin: false, removable: true, depsCount: 0, sizeBytes: null, installedAt: null, path: null,
      remoteGitUrl: null, remoteFrom: null, remoteSpec: null, installed, updateHeld: i === 10
    }
  })
  const settings = {appearanceMode:theme, theme, sidebarWidth:190, sidebarExpanded:true,
    motionLevel:'full', material:'css', uiFontFamily:'', monoFontFamily:'', enhanceContrast:false, customThemes:[],
    proxy:null, autoFallback:true, registry:'https://registry.npmjs.org', concurrency:6, extraPnpmArgs:''}
  const actions = {
    settingsGet:async () => settings,
    profiles:async () => profiles.map(name => ({name, dir:'测试', hasNodeModules:true,
      depCount:rows(name).length, bundleCount:rows(name).filter(p=>p.inBundles).length})),
    runtimeInfo:async () => ({nodePath:'node', pnpmPath:'pnpm', desktopVersion:'0.2.0', warnings:[]}),
    plugins:async profile => rows(profile),
    pluginIcon:async () => ({ok:false}),
    windowState:async () => ({maximized:false, focused:true}),
    dshStatus:async () => ({running:false, pids:[], exePath:null, installRoot:null, checkedAt:Date.now()}),
    netHealthGet:async () => ({mode:'direct'}),
    activityList:async () => [],
    runOp:async () => {throw Error('只读测试')}
  }
  window.dsh = new Proxy(actions,{get: (obj,key) => Object.hasOwn(obj,key) ? obj[key] :
    String(key).startsWith('on') ? () => () => {} : async () => null})
}
