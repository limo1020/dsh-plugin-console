// Offline, cold log route. Use the same browser and data for every build.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { resolve, basename } = require('node:path')

async function sample(browser, file) {
  const page = await browser.newPage({viewport:{width:1320, height:880}})
  try {
    await page.route('**/*', route => route.request().resourceType() === 'document'
      ? route.fulfill({path:resolve(file)}) : route.abort())
    await page.goto('http://localhost/preview?motion=off')
    await page.waitForSelector('.prow')
    await page.waitForSelector('.app[data-intro]', {state:'detached'})
    return await page.evaluate(async () => {
      const now = Date.now()
      const rows = Array.from({length:2000}, (_,i) => ({
        id:String(i), at:now - 2000 + i, level:'info', source:'app', message:'读取插件清单 ' + i, detail:'详细信息 ' + i
      }))
      window.dsh.activityList = async () => rows
      const button = document.querySelector('.dock__item[aria-label="运行日志"]')
      const start = performance.now()
      button.click()
      for (let i=0; i<300; i++) {
        await new Promise(requestAnimationFrame)
        if (!document.querySelector('.activity-event')) continue
        await new Promise(requestAnimationFrame)
        return {ms: Math.round(performance.now() - start), rows: document.querySelectorAll('.activity-event').length,
          elements:document.querySelectorAll('*').length}
      }
      throw Error('No log rows rendered')
    })
  } finally { await page.close() }
}

async function run(files) {
  if (!files.length) throw Error('Pass one or more offline HTML files')
  const browser = await chromium.launch({executablePath:process.env.DSH_CHROME})
  try {
    const samples = new Map(files.map(file => [file, []]))
    for (let round=0; round<3; round++) {
      for (const file of files) {
        const result = await sample(browser, file)
        samples.get(file).push(result.ms)
        console.log(basename(file), result)
      }
    }
    for (const [file, times] of samples) console.log(basename(file), 'median ms', times.sort((a,b) => a-b)[1])
  } finally { await browser.close() }
}
run(process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1 })
