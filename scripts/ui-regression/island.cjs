// Hold the offline check open while resizing. Feed the live subscriber instead
// of replacing the text in the DOM, so the detail drawer gets the same data.
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')

async function run() {
  const browser = await chromium.launch({ executablePath: process.env.DSH_CHROME })
  try {
    const page = await browser.newPage({viewport:{width:1360,height:810}})
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.setDefaultTimeout(12000)
    await page.route('**/*', route => route.request().resourceType() === 'document'
      ? route.fulfill({path:resolve(process.argv[2])}) : route.abort())
    await page.addInitScript(() => {
      Object.defineProperty(window, 'dsh', {configurable:true, set(api) {
        Object.defineProperty(window, 'dsh', {value:api})
        api.onUpdateProgress = receive => {
          window.emitProgress = receive
          return () => {}
        }
        api.checkUpdates = profile => new Promise(resolve => {
          window.longName = '@very-long-scope/' + 'plugin-'.repeat(32)
          window.emitProgress({profile, done:99999999, total:99999999, name:window.longName, result:'ok'})
          window.finishCheck = async () => resolve(Object.fromEntries((await api.plugins(profile)).map(p => [p.name,p])))
        })
      }})
    })
    await page.goto('http://localhost/preview')
    await page.waitForSelector('.prow')
    await page.waitForFunction(() => !document.querySelector('[data-intro]'))
    await page.getByRole('button',{name:'检查更新',exact:true}).click()
    await page.waitForSelector('.task-rail[aria-valuenow="100"]')
    const island = page.locator('.operation-bar')
    const settle = () => island.evaluate(node => Promise.allSettled(node.getAnimations({subtree:true})
      .filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished)))
    await settle()
    for (const width of [1360,1000,980,721,650,540,390,360,320]) {
      await page.setViewportSize({width,height:810})
      const check = await page.evaluate(() => {
        const box = sel => document.querySelector(sel).getBoundingClientRect()
        const strip = box('.operation-bar')
        const inside = sel => {
          const r = box(sel)
          return r.left >= strip.left && r.right <= strip.right && r.top >= strip.top && r.bottom <= strip.bottom
        }
        return Math.abs(strip.left+strip.right-innerWidth) <= 1 &&
          ['.task-info','.task-state','.task-rail','.task-percent','.task-icon'].every(inside) &&
          box('.task-rail').right <= box('.task-percent').left && strip.right <= box('.titlebar__quick').left
      })
      assert.ok(check,'progress overflow at width ' + width)
    }
    const toggle = island.locator('.task-toggle')
    const open = async () => {
      await toggle.click()
      await page.waitForSelector('.operation-bar[data-open=true]')
      await settle()
      assert.ok(await island.evaluate(node => {
        const title = node.querySelector('.task-full-name')
        const metrics = node.querySelector('.task-metrics')
        return title.textContent === window.longName && title.scrollWidth === title.clientWidth &&
          metrics.scrollWidth === metrics.clientWidth && metrics.getBoundingClientRect().bottom <= node.getBoundingClientRect().bottom
      }))
    }
    await open()
    await page.mouse.click(3,200)
    await page.waitForSelector('.operation-bar[data-open=false]')
    await open()
    await page.evaluate(() => window.finishCheck())
    await page.waitForSelector('.operation-bar[data-outcome=success][data-open=false]')
    await island.waitFor({state:'detached'})
    await page.waitForSelector('.profile-switch')
    assert.deepEqual(errors,[])
    console.log('Long name, eight-digit counts, centring at 9 widths, dismissal and completion passed.')
  } finally { await browser.close() }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
