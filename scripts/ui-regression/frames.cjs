// Offline frame pacing during navigation or a simulated installation.
// Compare files on the same machine. These are animation callbacks, not GPU presents.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const { basename, resolve } = require('node:path')
const assert = require('node:assert/strict')

async function measure(install) {
  const routes = ['字体','插件库','运行日志','配置对比','插件库','字体','插件市场','插件库']
  const times = []
  const duration = 650
  const switches = [1200,3100]
  await new Promise((resolve,reject) => {
    let start, last, index = 0
    function frame(now) {
      if (last !== undefined) times.push(now - last)
      last = now
      start ??= now
      const elapsed = now - start
      if (install) {
        if (index < switches.length && elapsed >= switches[index]) {
          const toggle = document.querySelector('.task-toggle')
          if (!toggle || toggle.getAttribute('aria-expanded') !== String(index === 1)) {
            return reject(Error('Unexpected installation progress state'))
          }
          toggle.click()
          index++
        }
      } else if (index < routes.length && elapsed >= index * duration) {
        document.querySelector('.dock__item[aria-label="' + routes[index++] + '"]').click()
      }
      if (install ? elapsed < 6100 : elapsed < routes.length * duration || index < routes.length) requestAnimationFrame(frame)
      else resolve()
    }
    requestAnimationFrame(frame)
  })
  times.sort((a,b) => a-b)
  return {
    fps: +(1000 * times.length / times.reduce((sum,n) => sum + n,0)).toFixed(1),
    p95ms: Math.round(times[Math.ceil(times.length * .95) - 1]),
    over50ms: times.filter(n => n>50).length
  }
}

async function run() {
  const install = process.argv.includes('--install')
  const files = process.argv.slice(2).filter(arg => arg !== '--install')
  assert.ok(files.length,'Supply at least one demo HTML path')
  const browser = await chromium.launch({ executablePath:process.env.DSH_CHROME })
  try {
    for (const width of [1320,390]) {
      const mobile = width === 390
      for (const file of files) {
        const page = await browser.newPage({
          viewport:{width, height:mobile ? 844 : 880}, deviceScaleFactor:mobile ? 2 : 1,
          hasTouch:mobile, isMobile:mobile, reducedMotion:'no-preference'
        })
        const errors = []
        page.on('pageerror', error => errors.push(error.message))
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Performance.enable')
        const metrics = async () => Object.fromEntries(
          (await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name,m.value]))
        await page.route('**/*', r => r.request().resourceType() === 'document'
          ? r.fulfill({path:resolve(file)}) : r.abort())
        await page.goto('http://localhost/demo')
        await page.waitForSelector('.prow')
        await page.waitForFunction(() => !document.querySelector('[data-intro]'))
        await page.waitForTimeout(2450)
        const before = await metrics()
        await page.waitForTimeout(3000)
        const after = await metrics()
        if (install) {
          await page.locator('.dock__item[aria-label="安装插件"]').click()
          await page.getByRole('button',{name:'演示安装',exact:true}).click()
          await page.locator('.dialog__foot').getByRole('button',{name:'安装',exact:true}).click()
        }
        const timing = await page.evaluate(measure,install)
        if (install) assert.equal(await page.locator('.operation-bar').count(),0)
        console.log(basename(file),width,JSON.stringify({
          ...timing, idleLayouts:after.LayoutCount-before.LayoutCount,
          idleTaskMs:+((after.TaskDuration-before.TaskDuration)*1000).toFixed(1),
          jsHeapMiB:+(after.JSHeapUsedSize/1048576).toFixed(2)
        }))
        assert.deepEqual(errors,[])
        await page.close()
      }
    }
  } finally { await browser.close() }
}
run().catch(error => {console.error(error);process.exitCode=1})
