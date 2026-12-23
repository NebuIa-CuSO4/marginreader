const test = require('node:test')
const assert = require('node:assert/strict')
const { once } = require('node:events')
const os = require('node:os')
const fs = require('node:fs')
const path = require('node:path')
const { X509Certificate } = require('node:crypto')
const { WebSocket } = require('ws')
const ts = require('typescript')

function loadBridge() {
  const src = fs.readFileSync(path.join(__dirname, '../src/main/tablet.ts'), 'utf8')
  const js = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText
  const out = {}
  new Function('exports', 'require', js)(out, (name) =>
    name === 'node:os'
      ? {
          networkInterfaces: () => ({ WLAN: [{ family: 'IPv4', address: '127.0.0.1' }] }),
        }
      : require(name),
  )
  return out.TabletBridge
}

test('tablet pairing, authenticated capture, abort, reconnect, forget', { timeout: 12000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-test-'))
  const Bridge = loadBridge()
  const bridge = new Bridge(
    dir,
    { encryptString: Buffer.from, decryptString: (b) => b.toString() },
    () => {},
  )
  t.after(() => {
    bridge.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const state = await bridge.start()
  assert.match(state.qr, /^data:image\/png/)
  const file = path.join(dir, 'tablet-pairing.bin')
  const pair = JSON.parse(fs.readFileSync(file, 'utf8'))
  const open = (token) =>
    new WebSocket('wss://127.0.0.1:38761/screen', {
      ca: pair.cert,
      checkServerIdentity: (_, cert) => {
        assert.equal(cert.fingerprint256, new X509Certificate(pair.cert).fingerprint256)
      },
      headers: { Authorization: 'Bearer ' + token },
    })
  await once(open('wrong'), 'error')
  assert.equal(bridge.state().connected, false)
  const ws = open(pair.secret)
  await once(ws, 'open')
  assert.equal(bridge.state().qr, undefined)
  await assert.rejects(bridge.capture())
  ws.send('ready')
  for (let i = 0; i < 100 && !bridge.state().sharing; i++) await new Promise((r) => setTimeout(r, 10))
  for (const size of [0, 1280, 1920]) {
    const pending = bridge.capture(size)
    const [cmd] = await once(ws, 'message')
    assert.equal(cmd.toString().slice(16), ':' + size)
    ws.send(Buffer.concat([cmd.subarray(0, 16), Buffer.from([255, 216, 255, 217])]))
    assert.equal(await pending, 'data:image/jpeg;base64,/9j/2Q==')
  }
  const controller = new AbortController()
  const canceled = bridge.capture(0, controller.signal)
  controller.abort()
  await assert.rejects(canceled)
  const pending = bridge.capture()
  const closed = once(ws, 'close')
  await bridge.stop(false)
  await assert.rejects(pending)
  assert.equal((await closed)[0], 1000)
  assert.equal((await bridge.start()).qr, state.qr)
  await bridge.stop(true)
  assert.equal(fs.existsSync(file), false)
})
test(
  'HTTPS handoff requires the paired secret without starting screen capture',
  { timeout: 10000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-test-'))
    const Bridge = loadBridge()
    const bridge = new Bridge(
      dir,
      { encryptString: Buffer.from },
      () => {},
      async (data, valid) => {
        assert.ok(valid())
        return { action: data.action }
      },
    )
    t.after(() => {
      bridge.close()
      fs.rmSync(dir, { recursive: true, force: true })
    })
    await bridge.start()
    const pair = JSON.parse(fs.readFileSync(path.join(dir, 'tablet-pairing.bin')))
    function send(token) {
      return new Promise((resolve, reject) => {
        const req = require('https').request(
          'https://127.0.0.1:38761/transfer',
          {
            ca: pair.cert,
            method: 'POST',
            headers: { Authorization: 'Bearer ' + token },
            checkServerIdentity: (_, cert) =>
              assert.equal(cert.fingerprint256, new X509Certificate(pair.cert).fingerprint256),
          },
          (res) => {
            let text = ''
            res.on('data', (part) => (text += part))
            res.on('end', () => resolve([res.statusCode, text]))
          },
        )
        req.on('error', reject)
        req.end(JSON.stringify({ action: 'pull' }))
      })
    }
    assert.equal((await send('unknown'))[0], 403)
    assert.deepEqual(await send(pair.secret), [200, '{"action":"pull"}'])
    assert.equal(bridge.state().sharing, false)
  },
)

function source(file) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  }).outputText
  const out = {}
  new Function('exports', 'require', code)(out, (n) =>
    n.startsWith('.') ? source(path.resolve(path.dirname(file), n + '.ts')) : require(n),
  )
  return out
}
test('conversation handoff appends complete turns, preserves branches and ignores repeats', (t) => {
  const { AppDatabase } = source(path.join(__dirname, '../src/main/database.ts'))
  const { validatePacket } = source(path.join(__dirname, '../src/shared/handoff.ts'))
  const db = new AppDatabase(':memory:')
  t.after(() => db.close())
  const id = require('crypto').randomUUID()
  const turns = [{ question: '一', answer: '答一', model: 'm' }]
  const packet = { id, title: '课堂', turns }
  assert.throws(() => validatePacket({ ...packet, turns: [] }))
  assert.throws(() => validatePacket({ ...packet, id: 'choice' }))
  db.acceptHandoff(validatePacket(packet))
  db.acceptHandoff(packet)
  assert.deepEqual(db.handoff(id), packet)
  turns.push({ question: '二', answer: '答二', model: 'n' })
  db.acceptHandoff(packet)
  assert.deepEqual(db.handoff(id), packet)
  const before = db.listProjects().length
  turns[1].answer = '另一个回答'
  db.acceptHandoff(packet)
  db.acceptHandoff(packet)
  assert.equal(db.listProjects().length, before + 1)
  assert.equal(db.handoff(id).turns[1].answer, '答二')
})

test('sync reconciles on connect, transfers only suffixes and preserves offline forks', async (t) => {
  const { SyncPeer, delta } = source(path.join(__dirname, '../src/shared/sync.ts'))
  const { AppDatabase } = source(path.join(__dirname, '../src/main/database.ts'))
  const db = new AppDatabase(':memory:')
  t.after(() => db.close())
  const id = require('crypto').randomUUID()
  const turn = (answer) => ({ question: 'q', answer, model: 'm' })
  let room = { id, title: '课堂', updated: 100, turns: [turn('a')] }
  const queue = []
  const desktop = new SyncPeer(
    {
      ids: () => db.listProjects().map((p) => p.id),
      read: (key) => db.snapshot(key),
      excluded: (key) => db.syncExcluded(key),
      apply: async (...args) => db.applySnapshot(...args),
    },
    (frame) => queue.push([mobile, frame]),
  )
  const mobile = new SyncPeer(
    {
      ids: () => [id],
      read: (key) => (key === id ? room : undefined),
      excluded: () => false,
      apply: async (value) => {
        room = value
      },
    },
    (frame) => queue.push([desktop, frame]),
  )
  async function exchange(key) {
    await mobile.index(key)
    const patches = []
    for (let n = 0; queue.length; n++) {
      assert.ok(n < 20)
      const [peer, frame] = queue.shift()
      if (frame.patch) patches.push(frame.patch)
      await peer.receive(frame)
    }
    return patches
  }
  assert.equal((await exchange()).length, 1)
  assert.deepEqual(db.snapshot(id), room)
  assert.equal((await exchange()).length, 0)
  room = { ...room, updated: 200, turns: [turn('a'), turn('b')] }
  assert.deepEqual((await exchange(id))[0].turns, [turn('b')])
  room = { ...room, updated: 300, turns: [turn('a'), turn('c')] }
  await exchange()
  assert.deepEqual(db.snapshot(id), room)
  const backup = db.listProjects().find((p) => p.id.startsWith('backup:'))
  assert.equal(db.snapshot(backup.id).turns[1].answer, 'b')
  db.markActivity(id, false, 400)
  await exchange()
  assert.equal(room.updated, 400)
  assert.equal((await exchange()).length, 0)
  const patch = await delta({ ...room, updated: 500 })
  patch.turns[0].answer = 'modified'
  await assert.rejects(desktop.receive({ op: 'patch', patch }))
  assert.deepEqual(db.snapshot(id), room)
  db.markActivity(id, true)
  assert.equal((await exchange()).length, 0)
})

test('signed releases reject tampering and downgrades', { skip: !process.env.MARGIN_RELEASE_DIR }, () => {
  const dir = process.env.MARGIN_RELEASE_DIR
  const { readManifest } = source(path.join(__dirname, '../src/main/updates.ts'))
  const raw = fs.readFileSync(path.join(dir, 'margin-update.json'), 'utf8')
  const version = require('../package.json').version
  assert.equal(readManifest(raw, '0.0.0').version, version)
  assert.equal(readManifest(raw, version), null)
  assert.equal(readManifest(raw, '999.0.0'), null)
  const envelope = JSON.parse(raw)
  const data = JSON.parse(Buffer.from(envelope.payload, 'base64'))
  assert.throws(() =>
    readManifest(JSON.stringify({ ...envelope, payload: envelope.payload.slice(4) }), '0.0.0'),
  )
  for (const name of ['Margin-' + version + '-Setup.exe', 'Margin-Android-' + version + '.apk']) {
    const file = fs.readFileSync(path.join(dir, name))
    assert.equal(file.length, data[name].size)
    assert.equal(require('crypto').createHash('sha256').update(file).digest('hex'), data[name].sha256)
  }
})

test('reading memory is scoped, opt-in for code, and never synced', async (t) => {
  const { remember, prior, defaults, askNote, visible } = source(
    path.join(__dirname, '../src/shared/reading.ts'),
  )
  const { AppDatabase } = source(path.join(__dirname, '../src/main/database.ts'))
  const db = new AppDatabase(':memory:')
  t.after(() => db.close())
  const scope = 'deep'
  const id = require('crypto').randomUUID()
  const raw = '结果\n[[MARGIN_PAGE]] 教材摘要'
  const saved = remember(defaults, scope, raw, '源代码', true, false, true)
  assert.equal(visible(raw), '结果')
  assert.equal(saved.answer, '结果')
  assert.equal(saved.memory.text, undefined)
  const turn = { question: '解释', answer: saved.answer, model: 'm' }
  db.acceptHandoff({ id, title: '课本', turns: [turn] })
  db.saveReading(db.listContextMessages(id)[0].id, saved.memory)
  assert.equal(db.listContextMessages(id, true)[0].memory.note, '教材摘要')
  assert.ok(!JSON.stringify(db.snapshot(id)).includes('教材摘要'))
  assert.ok(!JSON.stringify(db.exportAll()).includes('教材摘要'))
  const history = [{ ...turn, ...saved }]
  assert.equal(prior(history, '?', defaults, scope, false)[1].content, raw)
  assert.equal(prior(history, '?', defaults, 'other', false)[1].content, '结果')
  assert.equal(prior(history, '?', { ...defaults, mode: 'private' }, scope, false)[1].content, '结果')
  const code = remember({ ...defaults, keepCode: true }, scope, 'A', '代码', true, false, false)
  assert.equal(prior([{ ...turn, ...code }], '?', defaults, scope, false)[0].content, turn.question)
  const prefs = { mode: 'continuous', keepCode: false }
  const page = remember(prefs, scope, raw, '解释' + askNote, false, false, true, [
    { id: 'file-api-example', expires: 3600000 },
  ])
  const next = (now) => prior([{ ...turn, ...page }], '?', prefs, scope, true, now)
  assert.equal(next(1)[0].content[1].file_id, 'file-api-example')
  assert.equal(next(3590000)[0].content, '解释')
  assert.equal(next(3590000)[1].content, raw)
  const ocr = remember(defaults, scope, 'A', '原文', false, true, false)
  assert.equal(prior([{ ...turn, ...ocr }], '?', defaults, scope, false)[0].content, '原文')
  const turns = Array.from({ length: 32 }, (_, i) => ({ ...turn, question: 'Q' + i }))
  assert.deepEqual(
    prior(turns.slice(0, 31), '?', defaults, scope, false),
    prior(turns, '?', defaults, scope, false).slice(0, -2),
  )
})

test('temporary files use explicit server expiry and fixed origin', async (t) => {
  const { uploadPages } = source(path.join(__dirname, '../src/main/pageFiles.ts'))
  t.mock.method(global, 'fetch', async (url, { body, redirect }) => {
    assert.equal(url, 'https://api.deepseek.com/files')
    assert.equal(redirect, 'error')
    assert.equal(body.get('expires_after[seconds]'), '3600')
    assert.equal(body.get('expires_after[anchor]'), 'created_at')
    assert.equal(body.get('purpose'), 'user_data')
    return Response.json({ id: 'file-api-demo', expires_at: Math.floor(Date.now() / 1000) + 3600 })
  })
  const refs = await uploadPages(['data:image/png;base64,AA=='], 'demo', new AbortController().signal)
  assert.equal(refs[0].id, 'file-api-demo')
})

test('desktop request restores local text without copying it into the log', () => {
  const { buildRequest } = source(path.join(__dirname, '../src/main/requestLog.ts'))
  const { defaults } = source(path.join(__dirname, '../src/shared/reading.ts'))
  const history = [
    { role: 'user', content: '之前的题', memory: { scope: 'd', text: 'OCR-PRIVATE' } },
    { role: 'assistant', content: '解答' },
  ]
  const run = (title) =>
    buildRequest(
      'id',
      'aid',
      'rid',
      title,
      history,
      '追问',
      '追问',
      [],
      false,
      '',
      { id: 'd', name: 'DeepSeek', supportsVision: true },
      'deepseek-flash',
      { prefs: defaults, scope: 'd', cloud: false },
    )
  const { built, log } = run('数学')
  assert.deepEqual(built.messages, run('改名').built.messages)
  assert.equal(built.messages[1].content, 'OCR-PRIVATE')
  assert.ok(!JSON.stringify(log).includes('OCR-PRIVATE'))
})

test('Flash and Pro optimize input price, retain complete rounds and freeze the prefix', () => {
  const { optimalLimit, plan, sample } = source(path.join(__dirname, '../src/shared/contextBudget.ts'))
  assert.equal(optimalLimit(50, 1000, 0), 64000)
  assert.equal(optimalLimit(30, 1000, 0), 54000)
  assert.equal(optimalLimit(50, 1000, 0.05), 43000)
  const turns = []
  const drops = []
  for (let i = 0; i < 278; i++) {
    const c = plan(turns, 'deepseek-flash')
    if (c.compacted) drops.push(i)
    if (i >= 65 && i <= 109) assert.equal(c.start, 46)
    if (i === 65) assert.equal(c.tokens, 20000)
    assert.ok(c.tokens <= 64000)
    turns.push({ tokens: 1000, cycle: sample(c, c.tokens + 2100, c.compacted ? 0 : c.tokens) })
  }
  assert.deepEqual(drops, [65, 110, 155, 200, 245])
  assert.equal(sample(turns[65].cycle, 22100, 0).miss, undefined)
  assert.equal(sample(turns[66].cycle, 23100, 0).miss, true)
  assert.equal(sample(plan(turns.slice(0, 66), 'deepseek-flash'), 23100, undefined).miss, undefined)
  const unreliable = turns.slice(0, 65).map((t) => ({ ...t, cycle: { ...t.cycle, miss: true } }))
  assert.equal(plan(unreliable, 'deepseek-flash').limit, 30000)
  assert.equal(plan(turns.slice(0, 54), 'deepseek-v4-pro').compacted, false)
  assert.equal(plan(turns.slice(0, 55), 'deepseek-v4-pro').compacted, true)
})
test('adaptive histories stay stable beyond 30 rounds, legacy providers retain their caps', () => {
  const { prepareHistory, defaults } = source(path.join(__dirname, '../src/shared/reading.ts'))
  const turns = Array.from({ length: 100 }, (_, i) => ({ question: '问' + i, answer: '答'.repeat(100) }))
  const run = (h, p = defaults, model = 'deepseek-flash') => prepareHistory(h, '?', p, 'd', false, model)
  assert.equal(run(turns).messages.length, 200)
  assert.equal(run(turns, defaults, 'other').messages.length, 58)
  assert.equal(run(turns, { ...defaults, adaptive: false }).messages.length, 58)
  const big = turns.map((t) => ({ ...t, answer: '字'.repeat(2500) }))
  const first = run(big)
  assert.ok(first.cycle.compacted)
  const next = run([...big, { ...turns[0], cycle: first.cycle }])
  assert.deepEqual(next.messages.slice(0, -2), first.messages)
  assert.ok(!next.cycle.compacted)
  assert.equal(next.cycle.start, first.cycle.start)
  assert.equal(big.length, 100)
})
test('paired sync conveys only the current numeric boundary, not local cache samples', async (t) => {
  const { SyncPeer, delta } = source(path.join(__dirname, '../src/shared/sync.ts'))
  const { AppDatabase } = source(path.join(__dirname, '../src/main/database.ts'))
  const db = new AppDatabase(':memory:')
  t.after(() => db.close())
  const id = require('crypto').randomUUID()
  const turn = { question: 'q', answer: 'a', model: 'deepseek-flash' }
  const cycle = {
    model: turn.model,
    count: 1,
    start: 1,
    limit: 54000,
    tokens: 15000,
    compacted: false,
    miss: true,
  }
  const patch = await delta({
    id,
    title: 'test',
    updated: 1,
    turns: [turn, { ...turn, cycle, memory: { note: 'private' } }],
  })
  assert.deepEqual(patch.window, { start: 1, limit: 54000 })
  assert.ok(!JSON.stringify(patch).match(/private|miss|15000/))
  const peer = new SyncPeer(
    {
      ids: () => [],
      read: (k) => db.snapshot(k),
      excluded: () => false,
      apply: async (...args) => db.applySnapshot(...args),
    },
    () => {},
  )
  await peer.receive({ op: 'patch', patch })
  assert.equal(db.listContextMessages(id, true)[2].cycle.limit, 54000)
  assert.deepEqual((await delta(db.snapshot(id))).window, patch.window)
  assert.equal(db.handoff(id).turns[1].cycle, undefined)
})
