/*
 * Run: node build-preview.mjs PATH_TO_DSH preview.html
 *      node geometry.cjs preview.html
 * Point DSH_CHROME at a Chromium executable if not using the standard installation.
 * Standalone offline production renderer (real Vite/React + local IPC fixture only).
 */
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright')
const path = require('node:path')
const fs = require('node:fs')
const assert = require('node:assert/strict')
const names = require('./cards.cjs').map(x => x[0])
const archive = names[1]
const target = path.resolve(process.argv[2] || 'preview.html')
const output = target.slice(0,-5)
const strict = process.argv.includes('--reproduce')
const widths = [1000, 1024, 1100, 1180, 1181, 1280, 1320, 1366, 1440, 1536, 1680, 1920]
const textScales = [1, 1.25, 1.5]

function inspect({ names, archive, layout }) {
  const body = document.querySelector('.plist__body')
  const rows = Array.from(body.querySelectorAll('.prow'))
  const failures = []
  const check = (test, reason, target='') => {
    if (!test) failures.push({ target: target.slice(0,35), reason })
  }
  const round = n => +n.toFixed(2)
  const lineCount = el => round(el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight))
  check(rows.length === names.length, 'row count')
  check(body.scrollWidth <= body.clientWidth + 1, 'horizontal overflow')
  const baselines = {}
  let details
  const labels = new Set()
  rows.forEach(row => {
    const plugin = row.dataset.pluginName
    const box = row.getBoundingClientRect()
    const style = getComputedStyle(row)
    const get = sel => row.querySelector(sel)
    const name = get('.prow__name'), desc = get('.prow__desc')
    const source = get('.prow__source-cell'), status = get('.row-status')
    const [current, latest] = row.querySelectorAll('.prow__versions span')
    const title = name.getBoundingClientRect()
    const summary = desc.getBoundingClientRect()
    const pick = get('.prow__pick input').getBoundingClientRect()
    const ok = (test, reason) => check(test, reason, plugin)
    ok(names.includes(plugin), 'unexpected plugin')
    ok(name.title === plugin && name.getAttribute('aria-label') === plugin && name.textContent === plugin, 'full name not accessible')
    ok(desc.title === desc.textContent && desc.id === name.getAttribute('aria-describedby'), 'description not accessible')
    ok(title.width > 10 && title.height > 0 && title.bottom <= summary.top + 0.5, 'hidden title / description overlap')
    ok(title.right <= pick.left || title.left >= pick.right, 'title collides with checkbox')
    ok(box.left <= pick.left && pick.right <= box.right && box.top <= pick.top && pick.bottom <= box.bottom, 'checkbox outside row')
    ok(status.getBoundingClientRect().right <= box.right + .5 && status.scrollWidth <= status.clientWidth + 1, 'status clipped')
    labels.add(status.textContent)
    const footer = [source, current, latest, status].filter(el => el && getComputedStyle(el).visibility !== 'hidden')
    for (let i=0; i<footer.length; i++) {
      const el = footer[i]
      const r = el.getBoundingClientRect()
      const id = ['source','current','latest','status'][[source,current,latest,status].indexOf(el)]
      ok(r.height > 0 && r.width > 1, id + ' missing')
      ok(box.top <= r.top && box.bottom >= r.bottom - .5 && box.left <= r.left && box.right >= r.right - .5, id + ' outside row')
      if (i) ok(footer[i-1].getBoundingClientRect().right <= r.left + .5, id + ' overlaps previous')
      if (layout === 'tiles') {
        ok(r.top >= summary.bottom + 1, id + ' collides with description')
        ok(box.bottom - r.bottom + .5 >= parseFloat(style.paddingBottom), id + ' inside bottom padding')
      }
      if (el === current || el === latest) {
        ok(el.textContent === '—' || el.title === el.textContent, id + ' full version unavailable')
      }
    }
    if (layout === 'tiles') {
      const baseline = status.getBoundingClientRect().bottom
      const y = round(box.top)
      if (baselines[y] === undefined) baselines[y] = baseline
      ok(Math.abs(baselines[y] - baseline) < .5, 'inconsistent footer baseline')
      ok(lineCount(name) <= 2.1 && lineCount(desc) <= 2.1, 'name or description exceeds two lines')
    }
    if (plugin === archive) {
      ok(source.textContent === 'npm' && current.textContent === '1.7.0' && status.textContent === '已纳入', 'incorrect source, version or status')
      ok(source.scrollWidth <= source.clientWidth + 1 && current.scrollWidth <= current.clientWidth + 1, 'example source or current version truncated')
      details = {
        width: round(box.width), height: round(box.height), nameLines: lineCount(name), descriptionLines: lineCount(desc),
        versionInset: round(box.bottom - current.getBoundingClientRect().bottom), statusInset: round(box.bottom - status.getBoundingClientRect().bottom)
      }
    }
  })
  check(labels.size >= 5, 'missing test statuses')
  return { rows: rows.length, columns: layout === 'tiles' ? getComputedStyle(body).gridTemplateColumns.split(' ').length : 1, details, failures }
}

async function run(){
  const browser = await chromium.launch({
    executablePath:process.env.DSH_CHROME,
    args:process.env.DSH_LOW_RESOURCE ? ['--disable-dev-shm-usage','--disable-gpu','--no-zygote','--single-process','--disable-software-rasterizer'] : []
  })
  try {
    const page = await browser.newPage({ viewport:{width:1320,height:866}, deviceScaleFactor:1.5, reducedMotion:'reduce' })
    page.setDefaultTimeout(5000)
    const errors = [], cases = []
    page.on('pageerror', e=>errors.push(e.message))
    const file = 'http://localhost/preview'
    await page.route('**/*', route => {
      if (route.request().resourceType() === 'document' && route.request().url().startsWith(file+'?')) {
        return route.fulfill({ path:target })
      }
      errors.push('External request')
      return route.abort()
    })
    for (const theme of ['light','dark']) {
      await page.setViewportSize({width:1320,height:866})
      await page.goto(file+'?theme='+theme+'&reference')
      await page.locator('.prow').first().waitFor()
      if (await page.locator('.plist').getAttribute('data-layout') === 'list') {
        await page.getByRole('button',{name:'切换为网格', exact:true}).click()
      }
      await page.locator('.plist[data-layout="tiles"]').waitFor()
      await page.evaluate(()=>document.fonts.ready)
      await page.locator('.library-table').screenshot({path:output+'-'+theme+'-1320.png'})
      await page.goto(file+'?theme='+theme)
      const card = page.locator('.prow[data-plugin-name="'+archive+'"]')
      await card.waitFor()
      await page.evaluate(()=>document.fonts.ready)
      for (const layout of ['tiles','list']) {
        if (await page.locator('.plist').getAttribute('data-layout') !== layout) {
          const label = layout === 'list' ? '切换为列表' : '切换为网格'
          await page.getByRole('button',{ name: label, exact: true }).click()
          await page.locator('.plist[data-layout="'+layout+'"]').waitFor()
        }
        const fontSizes = await card.evaluate(el=>Object.fromEntries(
          ['.prow__name','.prow__desc','.row-status','.prow__versions','.prow__source-cell'].map(k=>[k,parseFloat(getComputedStyle(el.querySelector(k)).fontSize)])))
        for (const textScale of textScales) {
          const override = textScale === 1 ? null : await page.addStyleTag({content:Object.entries(fontSizes)
            .map(([sel, size])=>'.prow '+sel+'{font-size:'+(size*textScale)+'px !important}').join('\n')})
          for (const width of widths) {
            const height = width <= 1100 ? 660 : width < 1320 ? 720 : width === 1320 ? 866 : 900
            await page.setViewportSize({width, height})
            const observation = await page.evaluate(inspect, { names, archive, layout })
            cases.push({theme,layout,textScale,width,height,...observation})
            if (strict && textScale === 1 && width === 1320 && layout === 'tiles') {
              assert.equal(observation.columns,3)
              assert.equal(observation.details.nameLines,2)
              assert.equal(observation.details.descriptionLines,2)
              assert.ok(observation.details.width > 278 && observation.details.width < 290)
            }
          }
          if (override) await override.evaluate(el=>el.remove())
        }
        await page.setViewportSize({width:1320,height:866})
        const pick = card.getByRole('checkbox')
        await pick.check()
        await pick.uncheck()
        const name = card.getByRole('button',{name:archive,exact:true})
        await name.click()
        await page.locator('#plugin-inspector').waitFor()
        assert.equal(await name.getAttribute('aria-expanded'),'true')
        await page.keyboard.press('Escape')
        await page.locator('#plugin-inspector').waitFor({state:'hidden'})
      }
    }
    const failed = cases.filter(x=>x.failures.length)
    fs.writeFileSync(output+'-geometry.json',JSON.stringify({errors,cases},null,2))
    const groups = {}
    for (const c of failed) for (const f of c.failures) {
      const key = c.layout+': '+f.reason
      groups[key] ??= {n:0, example:[f.target,c.width,c.textScale]}
      groups[key].n++
    }
    const sample = cases.find(c=>c.width===1320 && c.textScale===1 && c.layout==='tiles')
    console.log({total:cases.length,rows:cases.reduce((sum,c)=>sum+c.rows,0),failed:failed.length,errors,groups,details:sample.details})
    assert.equal(errors.length,0)
    assert.equal(failed.length,0, 'geometry failures')
  } finally {await browser.close()}
}
run().catch(e=>{console.error(e);process.exitCode=1})
