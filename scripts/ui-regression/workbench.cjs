// Real production renderer, offline IPC fixture. No profile writes.
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')

// Seek the real CSS timeline synchronously. Slow machines must still check frame zero.
async function checkIntro(page, url) {
  await page.addInitScript(() => {
    if (location.hash !== '#intro') return
    new MutationObserver((_, observer) => {
      const mark = document.querySelector('.app[data-intro] .brand-mark')
      if (!mark) return
      observer.disconnect()
      const motions = mark.getAnimations({subtree:true})
      const style = name => getComputedStyle(mark.querySelector('.brand-' + name))
      const sample = time => {
        for (const motion of motions) motion.currentTime = time
        return {
          visible: [...mark.querySelectorAll('[class]')].some(node => +getComputedStyle(node).opacity > 0),
          remaining: parseFloat(style('whale').strokeDashoffset),
          ear: +style('ear').opacity, eye: +style('eye').opacity, tile: +style('tile').opacity
        }
      }
      window.introFrames = [0, 375, 750, 1250].map(sample)
      for (const motion of motions) motion.currentTime = 0
    }).observe(document, {childList:true,subtree:true})
  })
  await page.goto(url + '#intro')
  await page.waitForFunction(() => window.introFrames)
  const [blank, outline, headset, final] = await page.evaluate(() => window.introFrames)
  assert.ok(!blank.visible && blank.remaining === 1)
  assert.ok(outline.remaining > 0 && outline.remaining < 1 && !outline.ear)
  assert.ok(headset.ear && !headset.eye && !headset.tile)
  assert.ok(final.remaining < 1e-6 && final.eye === 1 && final.tile === 1)
  await page.waitForFunction(() => !document.querySelector('.app[data-intro]'))
  const logo = page.locator('.brand-mark')
  const box = await logo.boundingBox()
  assert.equal(box.x,24)
  assert.equal(box.width,30)
  assert.equal(await logo.evaluate(node => node.getAnimations({subtree:true}).length),0)
}

async function run() {
  const browser = await chromium.launch({executablePath:process.env.DSH_CHROME})
  try {
    const page = await browser.newPage({viewport:{width:1320,height:880}})
    page.setDefaultTimeout(6000)
    const failures = []
    page.on('pageerror', error => failures.push(error.message))
    page.on('console', msg => { if (/duplicate view-transition|skipping transition/i.test(msg.text())) failures.push(msg.text()) })
    const url = 'http://localhost/preview?'
    await page.route('**/*', route => route.request().url().startsWith(url)
      ? route.fulfill({path:resolve(process.argv[2])}) : route.abort())
    const first = sel => page.locator(sel).first()
    const click = sel => first(sel).click()
    const expect = sel => first(sel).waitFor()
    const gone = sel => first(sel).waitFor({state:'hidden'})
    const nav = async (name, target) => {
      await click('.dock__item[aria-label="'+name+'"]')
      await expect(target)
    }
    await checkIntro(page, url+'demo')
    await expect('.prow')
    await click('.prow__name')
    await expect('#plugin-inspector')
    await page.waitForFunction(() => !document.documentElement.matches(':active-view-transition'))
    assert.equal(await first('#plugin-inspector').evaluate(panel => panel.getAnimations().length), 0)
    await page.keyboard.press('Escape')
    await gone('#plugin-inspector')
    await expect('.prow__name:focus')
    await click('.library-layout')
    await expect('.plist[data-layout="list"]')
    await click('.prow__pick input')
    await expect('.library-batch')
    await click('[aria-label="取消全选"]')
    await gone('.library-batch')
    await click('[aria-label="切换为深色"]')
    await expect('html[data-theme="dark"]')
    await nav('插件市场','.mkt__card')
    await click('.mkt__card-face')
    await expect('.mkt__sheet')
    await page.keyboard.press('Escape')
    await gone('.mkt__sheet')
    await expect('.mkt__bar')
    await click('.mkt__sorts button:has-text("下载量")')
    await expect('.mkt__sorts button[aria-pressed=true]:has-text("下载量")')
    await nav('安装插件','.install__tab')
    const source = page.locator('[aria-label="插件来源"]')
    await source.fill('dsh-sample')
    await click('.install__tab:has-text("搜索 npm")')
    await expect('.install__tab.is-active:has-text("搜索 npm")')
    await click('.install__tab:has-text("智能输入")')
    assert.equal(await source.inputValue(), 'dsh-sample')
    await nav('配置对比','.profile-compare__swap')
    await click('.profile-compare__swap')
    await page.waitForFunction(() => document.querySelector('.profile-compare__toolbar select').value === 'web')
    await nav('运行日志','.activity-event')
    await click('.activity-view-switch button:has-text("操作历史")')
    await expect('[aria-label="操作历史列表"]')
    await nav('字体','.specimen')
    await click('.fpick__trigger')
    await first('.fpick__item').hover()
    await expect('.specimen__meta:visible:has-text("试读")')
    await click('.fpick__item')
    await click('.fp__toolbar button:visible:has-text("对比")')
    await expect('.specimen[data-compare=true]')
    await page.locator('[aria-label="编辑预览文字"]:visible').fill('测试字体 Aa012')
    assert.equal(await page.locator('[aria-label="当前字体示例"]:visible').inputValue(),'测试字体 Aa012')
    await click('.fp__toolbar button:visible:has-text("终端")')
    await expect('.specimen[data-role=terminal]')
    await nav('环境与设置','.dialog--settings')
    await click('.settings__nav-item:has-text("外观")')
    await expect('.appearance')
    await click('.appearance__segments button:has-text("关闭")')
    await expect('html[data-motion=off]')
    await click('[aria-label="关闭设置"]')
    await page.keyboard.press('Control+k')
    await expect('input[data-search-input]:focus')
    await click('.dock__toggle')
    await expect('.dock[data-compact=true]')
    await click('.runtime__trigger')
    await expect('.runtime__panel')
    await page.keyboard.press('Escape')
    await gone('.runtime__panel')
    await page.evaluate(() => localStorage.clear())
    await page.goto(url+'demo&theme=dark')
    await expect('.app[data-intro]')
    const button = await first('.titlebar__quick button').boundingBox()
    await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2)
    await gone('.app[data-intro]')
    await expect('html[data-theme=dark]')
    for (const motion of ['reduced','off']) {
      await page.goto(url+'demo&motion='+motion)
      await expect('.prow')
      assert.equal(await page.locator('.app[data-intro]').count(),0)
      assert.equal(await page.evaluate(()=>document.getAnimations().filter(a=>a instanceof CSSAnimation).length),0)
    }
    await page.emulateMedia({reducedMotion:'reduce'})
    await page.goto(url+'count=3000')
    await expect('.library-window .prow')
    for (const layout of ['tiles','list']) {
      if (await first('.plist').getAttribute('data-layout') !== layout) await click('.library-layout')
      await expect('.plist[data-layout='+layout+']')
      for (const width of [1000,1320,1920]) {
        await page.setViewportSize({width,height:width===1000?660:900})
        await page.waitForTimeout(120)
        await first('.plist__body').evaluate(el=>el.scrollTop=el.scrollHeight)
        await expect('.prow[aria-rowindex="3001"]')
        const visible = await page.evaluate(()=>{
          const viewport = document.querySelector('.plist__body').getBoundingClientRect()
          const box = document.querySelector('.prow:last-child').getBoundingClientRect()
          return box.bottom <= viewport.bottom+2 && box.top >= viewport.top-2
        })
        assert.ok(visible,'last row missing at '+layout+' '+width)
        assert.ok(await page.locator('.prow').count()<60)
      }
      await page.locator('[data-search-input]').fill('dsh-context-')
      await page.waitForFunction(()=>document.querySelector('.plist__body').scrollTop===0)
      await page.locator('[data-search-input]').fill('')
      await expect('.library-table[aria-rowcount="3001"]')
    }
    await page.emulateMedia({reducedMotion:'no-preference'})
    await page.goto(url+'demo')
    await expect('.app[data-intro]')
    await page.keyboard.press('Escape')
    await expect('.prow')
    await page.waitForFunction(()=>!document.querySelector('[data-intro]'))
    await page.evaluate(()=> {
      for (const name of ['字体','运行日志','插件市场','插件库']) document.querySelector('.dock__item[aria-label="'+name+'"]').click()
    })
    await page.waitForTimeout(550)
    await expect('.plist')
    await page.evaluate(() => {
      const filters = document.querySelectorAll('.library-tabs__item')
      for (const index of [2, 1, 0]) filters[index].click()
    })
    await page.waitForTimeout(450)
    await expect('.library-tabs__item:first-child[aria-pressed=true]')
    await page.emulateMedia({reducedMotion:'reduce'})
    await page.evaluate(()=> {
      for (const name of ['安装插件','插件市场','字体','插件库']) document.querySelector('.dock__item[aria-label="'+name+'"]').click()
    })
    await expect('.plist')
    assert.deepEqual(failures,[])
    console.log('Workbench flows, motion preferences and virtual scrolling passed')
  } finally {
    await browser.close()
  }
}
run().catch(error=>{ console.error(error); process.exitCode=1 })
