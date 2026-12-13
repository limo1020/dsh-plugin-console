// Exercise live motion and log paging with no network, disk or Electron access.
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')

async function test() {
  const browser = await chromium.launch({executablePath: process.env.DSH_CHROME})
  try {
    const page = await browser.newPage({viewport:{width:1320, height:880}})
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.setDefaultTimeout(15000)
    await page.route('**/*', route => route.request().resourceType() === 'document'
      ? route.fulfill({path:resolve(process.argv[2])}) : route.abort())
    await page.addInitScript(() => {
      window.reveals = []
      window.depthEvents = []
      document.addEventListener('animationstart', event => {
        if (event.animationName === 'reveal-daylight') window.reveals.push(event.pseudoElement)
        if (event.pseudoElement === '::view-transition-image-pair(inspector)') window.depthEvents.push(event.animationName)
      })
      // Hold mock requests open, counting only probes, never sending a URL.
      window.probes = []
      window.Image = class {
        set src(url) { window.probes.push({url, request:this}) }
        removeAttribute() {}
      }
    })
    await page.goto('http://localhost/test')
    const first = sel => page.locator(sel).first()
    const click = sel => first(sel).click()
    const nav = name => click('.dock__item[aria-label="'+name+'"]')
    const idle = () => page.waitForFunction(() => !document.documentElement.matches(':active-view-transition') &&
      !document.documentElement.hasAttribute('data-theme-switch'))
    await page.waitForSelector('.prow')
    await page.waitForSelector('.app[data-intro]', {state:'detached'})
    await click('.titlebar__quick button')
    await page.waitForSelector('html[data-theme=dark]')
    await idle()
    assert.deepEqual(await page.evaluate(() => window.reveals),['::view-transition-new(root)'])
    await click('.prow__name')
    await page.waitForSelector('#plugin-inspector')
    await idle()
    const library = await first('#plugin-inspector').boundingBox()
    await page.keyboard.press('Escape')
    await page.waitForSelector('#plugin-inspector', {state:'detached'})
    await idle()
    await nav('插件市场')
    await page.waitForSelector('.mkt__card-face')
    await page.waitForFunction(() => window.probes.some(p => p.url.includes('raw.githubusercontent.com')))
    assert.ok(await page.evaluate(() => {
      const hosts = window.probes.map(p => new URL(p.url).hostname)
      return hosts.filter(h => h === 'raw.githubusercontent.com').length <= 4 &&
        hosts.filter(h => h === 'avatars.githubusercontent.com').length <= 6
    }))
    await click('.mkt__card-face')
    await page.waitForSelector('.mkt__sheet')
    await idle()
    assert.deepEqual(await first('.mkt__sheet').boundingBox(), library)
    await page.keyboard.press('Escape')
    await page.waitForSelector('.mkt__sheet', {state:'detached'})
    await idle()
    await first('.mkt__card-face:focus').waitFor()
    assert.deepEqual(await page.evaluate(() => window.depthEvents),
      ['inspector-depth','inspector-settle','inspector-depth','inspector-settle'])
    await nav('插件库')
    await page.waitForSelector('.prow')
    const frames = await page.evaluate(async () => {
      const button = document.querySelector('.library-layout')
      const heights = new Set()
      const issues = []
      for (let i=0; i<20; i++) {
        if ([6,7,8,9].includes(i)) button.click()
        await new Promise(requestAnimationFrame)
        const tiles = document.querySelector('.plist').dataset.layout === 'tiles'
        const long = [...document.querySelectorAll('.prow__desc')].find(el => el.textContent.length >= 150)
        if (!long) throw Error('Long description fixture missing')
        const lines = long.offsetHeight / parseFloat(getComputedStyle(long).lineHeight)
        if (lines > (tiles ? 2.06 : 1.06)) issues.push('unclamped')
        if (i < 6) heights.add(long.offsetHeight)
        const body = document.querySelector('.plist__body')
        const foot = document.querySelector('.plist__foot')
        if (body.getBoundingClientRect().bottom > foot.getBoundingClientRect().top + 1) issues.push('overlap')
        const moves = body.getAnimations({subtree:true}).filter(a => a.id === 'reflow')
        const targets = new Set(moves.map(a => a.effect.target))
        if (i === 6 && moves.length < 2) issues.push('missing reflow')
        if (targets.size !== moves.length || moves.some(a => !a.effect.target.matches('.prow'))) issues.push('stacked')
        if ([...body.querySelectorAll('.prow__main > :first-child')].some(el =>
          getComputedStyle(el).viewTransitionName !== 'none')) issues.push('detached icon')
      }
      return {heights:heights.size, issues}
    })
    assert.deepEqual(frames, {heights:1, issues:[]})
    console.log('Theme, market icon limits, shared inspector, long descriptions and layout passed')

    await page.evaluate(() => {
      document.startViewTransition = undefined
      const now = Date.now()
      const rows = Array.from({length:2000}, (_,i) => ({id:String(i), at:now-2000+i, source:'operations',
        runId:'run-'+i, level:'info', message:'event-'+i, detail:'record-'+i}))
      window.dsh.activityList = async () => rows
      window.dsh.onActivity = receive => { window.sendLog = receive; return () => {} }
      window.dsh.activityCopy = async text => { window.copied = text }
      window.clears = 0
      window.dsh.activityClear = async () => { if (++window.clears === 1) throw Error('locked') }
    })
    await click('.titlebar__quick button')
    await page.waitForSelector('html[data-theme=light][data-theme-switch=blend]')
    await idle()
    await nav('运行日志')
    await page.waitForSelector('.activity-event')
    assert.equal(await page.locator('.activity-event').count(),40)
    await click('button:has-text("复制原始日志")')
    assert.equal(await page.evaluate(() => window.copied.match(/event-/g).length),2000)
    await click('button:has-text("较早")')
    await page.waitForSelector('.activity-message:has-text("event-1920")')
    await page.evaluate(() => window.sendLog([{id:'late',at:Date.now(),level:'info',source:'app',message:'new event'}]))
    await page.waitForSelector('.activity-pages span:has-text("1920")')
    assert.equal(await first('.activity-message').textContent(),'event-1920')
    await click('button:has-text("跟随最新")')
    await page.waitForSelector('.activity-message:has-text("new event")')
    const search = first('input[aria-label="搜索日志"]')
    await search.fill('record-1253')
    await page.waitForSelector('.activity-message:has-text("event-1253")')
    assert.equal(await page.locator('.activity-event').count(),1)
    await search.fill('')
    await click('button:has-text("操作历史")')
    await page.waitForSelector('.history-row')
    assert.equal(await page.locator('.history-row').count(),40)
    await click('button:has-text("实时日志")')
    await click('button:has-text("清空视图")')
    await page.waitForSelector('.activity-empty')
    await click('button:has-text("显示历史")')
    await page.waitForSelector('.activity-event')
    const clear = 'button:has-text("清除本机日志")'
    await click(clear)
    await click('.dialog__foot button:has-text("取消")')
    assert.equal(await page.evaluate(() => window.clears),0)
    await click(clear)
    await click('.dialog__foot button:has-text("确认清除")')
    await page.waitForSelector('text=未能清除日志')
    assert.equal(await page.locator('.activity-event').count(),40)
    await click(clear)
    await click('.dialog__foot button:has-text("确认清除")')
    await page.waitForSelector('.activity-empty')
    assert.equal(await page.locator('.activity-event').count(),0)
    assert.deepEqual(errors,[])
    console.log('Theme fallback, 2000 logs, live updates, history, filtering, copy and safe cleanup passed')
  } finally { await browser.close() }
}

test().catch(error => { console.error(error); process.exitCode = 1 })
