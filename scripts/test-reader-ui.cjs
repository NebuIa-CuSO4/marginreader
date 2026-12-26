// MARGIN_TEST_ASSETS must point to the extracted APK assets directory.
const { chromium } = require('playwright-core')
const fs = require('fs'),
  path = require('path'),
  assert = require('node:assert/strict')
;(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({ viewport: { width: 430, height: 760 }, hasTouch: true })
  page.setDefaultTimeout(3000)
  const err = []
  page.on('pageerror', (e) => {
    err.push(e.message)
    console.log(e.message)
  })
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(m.text().slice(0, 250))
  })
  const dir = process.env.MARGIN_TEST_ASSETS
  assert(dir, 'Set MARGIN_TEST_ASSETS to the APK assets directory')
  // Mirror devices where the WebView loads index.html but no subresources.
  const documentPath = path.join(dir, 'index.html')
  assert.ok(!fs.readFileSync(documentPath, 'utf8').includes('<link rel="stylesheet"'))
  await page.route('https://reader.margin.invalid/**', (r) =>
    new URL(r.request().url()).pathname === '/index.html' ? r.fulfill({ path: documentPath }) : r.abort(),
  )
  await page.addInitScript(() => {
    const data = JSON.parse(localStorage.items || '[]')
    const replies = []
    window.Reader = {
      take: () => replies.shift() ?? null,
      opened: () => {
        window.readerReady = true
      },
      call(id, op, raw) {
        const params = JSON.parse(raw)
        const send = (v) =>
          setTimeout(() => {
            replies.push(JSON.stringify([id, v, null]))
            // Simulate missing WebView callbacks during startup, including the status poll.
            if (window.readerReady) window.drain()
          }, 20)
        if (op === 'list') send(data)
        else if (op === 'write') {
          for (const v of params.put) data.unshift(v)
          localStorage.items = JSON.stringify(
            data.filter(
              (v, i) => data.findIndex((k) => v.id === k.id) === i && !params.remove.includes(v.id),
            ),
          )
          send(true)
        } else if (op === 'configured')
          send(params.url === 'chatgpt://subscription' ? !!window.authorized : !!localStorage.savedKey)
        else if (op === 'login') {
          window.authorized = true
          send(true)
        } else if (op === 'models') send(['mock-model'])
        else if (op === 'syncInit') {
          window.frames = []
          window.receive(-3, JSON.stringify({ state: '已连接', ready: true, enabled: true, code: 'demo' }))
          send(true)
        } else if (op === 'syncSend') {
          window.frames.push(params)
          send(true)
        } else if (op === 'key') {
          localStorage.savedKey = params.value
          send(true)
        } else if (op === 'chat') {
          window.url = params.url
          window.body = params.body
          window.receive(-1, [id, '流式输出', '思考'])
          send({
            answer:
              '**公式**\\n\\[\\begin{cases}\\na&=1\\\\[4pt]\\nb&=2\\n\\end{cases}\\]' +
              (JSON.stringify(params.body).includes('[[MARGIN_PAGE]]')
                ? '\n[[MARGIN_PAGE]] 测试教材摘要'
                : ''),
            reason: '推理',
          })
        } else if (op === 'status')
          send({ active: true, local: true, ready: true, host: '127.0.0.1', split: true })
        else if (op === 'split')
          send(
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+X6XfLgAAAABJRU5ErkJggg==',
          )
        else send(true)
      },
    }
  })
  try {
    await page.goto('https://reader.margin.invalid/index.html')
    await page.waitForFunction(() => window.readerReady === true)
    const b = (label) => page.getByRole('button', { name: label, exact: true }).last()
    for (const width of [320, 430, 800, 1120]) {
      await page.setViewportSize({ width, height: 704 })
      const wide = width > 700
      assert.equal(await page.locator('aside').isVisible(), wide)
      assert.equal(await page.locator('main > header .compact').first().isVisible(), !wide)
      assert.equal(await page.locator('.layout').evaluate((el) => getComputedStyle(el).display), 'flex')
      const footer = await page.locator('footer').boundingBox()
      assert.ok(footer.y + footer.height <= 704 && footer.y > 470 && footer.x + footer.width <= width)
      await b('从电脑接续').click()
      const drawer = await page.locator('.drawer').boundingBox()
      assert.equal(drawer.x, wide ? 74 : 0)
      assert.equal(drawer.y, 0)
      assert.equal(drawer.height, 704)
      assert.equal(await page.locator('nav').isVisible(), !wide)
      assert.ok(await page.locator('.drawer').evaluate((el) => el.scrollWidth === el.clientWidth))
      await b('关闭面板').click()
    }
    await page.setViewportSize({ width: 430, height: 760 })
    await b('配置 API').click()
    const adaptive = page.getByLabel('按 Token 预算自动压缩')
    assert.ok(await adaptive.isChecked())
    await adaptive.click()
    await page.waitForFunction(() =>
      JSON.parse(localStorage.items).some((v) => v.type === 'reading' && v.prefs.adaptive === false),
    )
    await adaptive.click()
    await page.waitForFunction(() =>
      JSON.parse(localStorage.items).some((v) => v.type === 'reading' && v.prefs.adaptive === true),
    )
    const menu = page.getByLabel('阅读模式')
    assert.equal(await menu.inputValue(), 'balanced')
    for (const mode of ['continuous', 'private', 'balanced']) {
      await menu.selectOption(mode)
      await page.waitForFunction(
        (m) => JSON.parse(localStorage.items || '[]').find((r) => r.type === 'reading')?.prefs.mode === m,
        mode,
      )
    }
    await page.locator('input[type=password]').fill('demo')
    await b('保存并使用').click()
    await page.locator('.drawer').waitFor({ state: 'hidden' })
    await page
      .locator('input[type=file]')
      .setInputFiles(['resources/icon.png', 'src/shared/api.ts'].map((f) => path.resolve(f)))
    await page.locator('.rows img').waitFor()
    await page.locator('footer textarea').fill('解释公式')
    await page.locator('button[title=发送]').click()
    await page.locator('.katex .mtable').first().waitFor()
    assert.equal(await page.locator('.katex-error').count(), 0)
    assert.equal(await page.evaluate(() => window.body.messages.at(-1).content.length), 2)
    assert(!(await page.evaluate(() => localStorage.items.includes('import type'))))
    assert.equal(await page.evaluate(() => document.body.innerText.includes('测试教材摘要')), false)
    assert.equal(await page.evaluate(() => localStorage.items.includes('测试教材摘要')), true)
    await b('存笔记').click()
    await page.waitForTimeout(150)
    await page.reload()
    await page.locator('.katex .mtable').first().waitFor()
    assert.equal(await page.locator('.katex-error').count(), 0)
    await page.locator('[title=取图]').click()
    await b('附加').click()
    await page.locator('.rows img').waitFor()
    await page.locator('footer textarea').fill('接下来呢')
    await page.locator('button[title=发送]').click()
    await page.locator('.history article').nth(1).locator('.katex').waitFor()
    assert.equal(await page.evaluate(() => window.body.messages.length), 4)
    assert.ok(await page.evaluate(() => window.body.messages[2].content.includes('测试教材摘要')))
    await page.setViewportSize({ width: 1080, height: 700 })
    await page.locator('aside [title=待办]').click()
    await page.locator('.drawer textarea').fill('复习')
    await b('添加待办').click()
    await page.locator('.drawer input[type=checkbox]').click()
    await page.locator('.drawer s').waitFor()
    await page.locator('aside [title=笔记]').click()
    await page.locator('.drawer .katex').first().waitFor()
    assert.ok(await page.evaluate(async () => (await document.fonts.load('16px KaTeX_Main')).length > 0))
    await page.locator('aside [title=设置]').click()
    await b('ChatGPT').click()
    await b('Continue with ChatGPT').click()
    await page.locator('.drawer').waitFor({ state: 'hidden' })
    await page.locator('footer textarea').fill('继续')
    await page.locator('button[title=发送]').click()
    await page.waitForFunction(
      () => window.body?.store === false && window.frames.some((f) => f.op === 'index' && f.id),
    )
    assert.equal(await page.evaluate(() => window.url), 'chatgpt://subscription')
    assert.equal(await page.evaluate(() => window.body.input.length), 5)
    assert.equal(await page.evaluate(() => JSON.stringify(window.body).includes('测试教材摘要')), false)
    await page.locator('button[title=同步所有会话]').click()
    await page.waitForFunction(() => window.frames.some((f) => f.op === 'index' && !f.id))
    assert.equal(err.length, 0)
    console.log('PASS mobile UI, markdown, attachments, history reload, screenshot, context, notes and todo')
  } catch (e) {
    console.error(e.message, (await page.locator('body').innerText()).slice(-250))
    process.exitCode = 1
  } finally {
    await browser.close()
  }
})()
