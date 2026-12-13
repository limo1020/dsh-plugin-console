// Compile the checkout's real renderer + styles in memory. No Electron process or credentials.
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import sample from './cards.cjs'
import fixture from './fixture.cjs'
import demo from './demo.cjs'

const interactive = process.argv.includes('--demo')
const demoStyles = interactive ? await readFile(new URL('./demo.css', import.meta.url), 'utf8') : ''

const seed = JSON.parse(await readFile(new URL('../../src/renderer/src/assets/market-seed.json', import.meta.url)))
const repo = resolve(process.argv[2] || '.')
const output = resolve(process.argv[3] || 'preview.html')
const {build} = await import(pathToFileURL(resolve(repo,'node_modules/vite/dist/node/index.js')))
const {default:react} = await import(pathToFileURL(resolve(repo,'node_modules/@vitejs/plugin-react/dist/index.js')))
const root = resolve(repo,'src/renderer')
const result = await build({
  configFile:false, mode:interactive ? 'demo' : 'production', root, base:'/', publicDir:false, plugins:[react()],
  build:{write:false,modulePreload:false,cssCodeSplit:false,assetsInlineLimit:1000000,
    rollupOptions:{input:resolve(root,'index.html'),output:{codeSplitting:false}}}
})
const assets = result.output ?? result[0].output
const chunks = assets.filter(x=>x.type==='chunk')
if (chunks.length!==1 || chunks[0].imports.length || chunks[0].dynamicImports.some(x=>x!==chunks[0].fileName)) throw Error('Not standalone')
const css = assets.find(x=>x.fileName.endsWith('.css')).source
const guard = code => code.replace(/<\/script/gi,'<\\/script')
await writeFile(output, `<!doctype html>
<html lang="zh-CN" data-theme="light">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'">
<title>${interactive ? 'DSH 插件台 · 交互预览' : 'DSH 插件卡片回归测试 · 模拟数据'}</title>
<style>${css}
${demoStyles}</style>
<body>
<div id="root"></div>
<script>(${guard(fixture.toString())})(${guard(JSON.stringify({sample,seed}))}${interactive ? ', ' + guard(demo.toString()) : ''})</script>
<script type="module">${guard(chunks[0].code)}</script>
</body></html>`)
console.log(output)
