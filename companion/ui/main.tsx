import { sample } from '../../src/shared/contextBudget'
import { ReadingOptions } from '../../src/shared/ReadingOptions'
import { defaults as readingDefaults, visible, remember, type Ref } from '../../src/shared/reading'
import { SyncPeer, type Frame } from '../../src/shared/sync'
import React, { useState, useRef, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import {
  RefreshCw,
  ArrowUp,
  ArrowDownToLine,
  BookOpen,
  Camera,
  Check,
  ChevronDown,
  ClipboardList,
  Globe,
  Menu,
  Monitor,
  NotebookPen,
  Paperclip,
  Plus,
  Settings2,
  Square,
  Trash2,
  X,
  Bookmark,
  Copy,
  ScanLine,
} from 'lucide-react'
import { MarkdownPlain } from '../../src/renderer/src/components/Markdown'
import { RenderBoundary } from '../../src/renderer/src/components/RenderBoundary'
import { readAttachment } from '../../src/renderer/src/attachments'
import type { Attachment } from '../../src/shared/api'
import { mergeMode, validatePacket, type Handoff } from '../../src/shared/handoff'
import {
  call,
  uuid,
  defaults,
  request,
  deep,
  type Room,
  type Message,
  type Item,
  type Entry,
  type Profile,
  type Screen,
} from './native'
import 'katex/dist/katex.min.css'
import './style.css'

const panels = ['会话', '笔记', '生词', '待办', '电脑', '设置'] as const
const icons = [BookOpen, NotebookPen, Bookmark, ClipboardList, Monitor, Settings2]
type Panel = (typeof panels)[number]
const categories = { 笔记: 'note', 生词: 'word', 待办: 'todo' } as const
function App() {
  const [items, setItems] = useState<Item[]>([])
  const [active, setActive] = useState('')
  const [provider, setProvider] = useState('deepseek')
  const [panel, setPanel] = useState<Panel | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [screen, setScreen] = useState<Screen>({
    active: false,
    ready: false,
    local: false,
    split: false,
    host: '',
  })
  const [text, setText] = useState('')
  const [files, setFiles] = useState<Attachment[]>([])
  const [auto, setAuto] = useState(false)
  const [search, setSearch] = useState(false)
  const [stream, setStream] = useState<{ question: string; answer: string; reason: string } | null>(null)
  const [crop, setCrop] = useState('')
  const [count, setCount] = useState(20)
  const [entry, setEntry] = useState('')
  const [editId, setEditId] = useState('')
  const [configured, setConfigured] = useState<boolean | undefined>()
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [confirm, setConfirm] = useState<{ text: string; action: () => void } | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const drafts = useRef(new Map<string, { text: string; files: Attachment[] }>())
  const canceled = useRef(false)
  const setting = items.find((v) => v.type === 'reading')
  const prefs = setting?.type === 'reading' ? setting.prefs : readingDefaults
  const rooms = items.filter((v): v is Room => v.type === 'room').sort((a, b) => b.updated - a.updated)
  const room = rooms.find((r) => r.id === active)
  const history = items
    .filter((v): v is Message => v.type === 'turn' && v.room === active)
    .sort((a, b) => a.order - b.order)
  const profiles = defaults.map(
    (p) => items.find((v): v is Profile => v.type === 'profile' && v.id === p.id) ?? p,
  )
  const profile = profiles.find((v) => v.id === provider) ?? profiles[0]
  const category = panel && panel in categories ? categories[panel as keyof typeof categories] : null
  const [link, setLink] = useState({ ready: false, enabled: false, state: '未连接', code: '' })
  const [merging, setMerging] = useState(false)
  const blocked = busy || !!stream || merging
  const latest = useRef<Item[]>([])
  const syncPeer = useRef<SyncPeer | null>(null)
  const connected = useRef(false)
  const queue = useRef<Frame[]>([])
  const running = useRef(false)
  const writing = useRef(false)
  writing.current = blocked
  const syncTime = useRef(0)
  function synchronize() {
    if (!connected.current) return
    syncTime.current = Date.now()
    setNotice('正在核对全部会话')
    void syncPeer.current?.index().catch(fail)
  }
  async function drainFrames() {
    if (writing.current || running.current || !syncPeer.current) return
    running.current = true
    try {
      while (queue.current.length && !writing.current && connected.current) {
        const frame = queue.current.shift()!
        if (frame.op === 'ok' && Date.now() - syncTime.current < 10000) {
          setNotice('已核对会话目录')
          syncTime.current = 0
        }
        await syncPeer.current.receive(frame)
      }
    } catch (e) {
      fail(e)
    } finally {
      running.current = false
    }
  }
  useEffect(() => {
    if (!blocked) void drainFrames()
  }, [blocked])
  useEffect(() => {
    if (!ready) return
    const messages = (id: string) =>
      latest.current
        .filter((v): v is Message => v.type === 'turn' && v.room === id)
        .sort((a, b) => a.order - b.order)
    const peer = new SyncPeer(
      {
        ids: () => latest.current.filter((v) => v.type === 'room').map((v) => v.id),
        excluded: (id) => latest.current.some((v) => v.type === 'excluded' && v.id === 'excluded:' + id),
        read: (id) => {
          const room = latest.current.find((v): v is Room => v.type === 'room' && v.id === id)
          if (!room) return
          return { id, title: room.title, updated: room.updated, turns: messages(id) }
        },
        apply: async (next, previous, common) => {
          if (writing.current) {
            queue.current.push({ op: 'scan', id: next.id })
            return
          }
          writing.current = true
          setMerging(true)
          try {
            const put: Item[] = [{ id: next.id, type: 'room', updated: next.updated, title: next.title }]
            if (previous && common < previous.turns.length) {
              const copy = 'backup:' + uuid()
              put.push({
                id: copy,
                type: 'room',
                updated: previous.updated,
                title: previous.title + ' · 本地冲突备份',
              })
              for (const message of messages(next.id)) put.push({ ...message, room: copy })
              common = 0
            }
            put.push(
              ...next.turns.slice(common).map((v, i): Message => ({
                ...v,
                type: 'turn',
                room: next.id,
                order: common + i,
                id: uuid(),
              })),
            )
            await write(put, [], true)
          } finally {
            writing.current = false
            setMerging(false)
          }
        },
      },
      (frame) => {
        if (connected.current) void call('syncSend', frame).catch(fail)
      },
    )
    syncPeer.current = peer
    window.onSync = (raw) => {
      try {
        const event = JSON.parse(raw)
        if (event.state) {
          connected.current = event.ready
          if (!event.ready) queue.current = []
          setLink(event)
        } else {
          queue.current.push(event)
          void drainFrames()
        }
      } catch (e) {
        fail(e)
      }
    }
    void call('syncInit').catch(fail)
    return () => {
      window.onSync = undefined
    }
  }, [ready])
  function fail(e: unknown) {
    setError(e instanceof Error ? e.message : String(e))
  }
  async function run(fn: () => Promise<void>) {
    if (blocked) return
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  async function write(put: Item[], remove: string[] = [], remote = false) {
    await call('write', { put, remove })
    const changed = new Set([...remove, ...put.map((v) => v.id)])
    latest.current = [...put, ...latest.current.filter((v) => !changed.has(v.id))]
    setItems(latest.current)
    if (!remote && connected.current)
      for (const v of put) if (v.type === 'room') void syncPeer.current?.index(v.id).catch(fail)
  }
  async function select(id: string, p = provider) {
    await write([{ type: 'choice', id: 'choice', room: id, profile: p }])
    if (id !== active) {
      if (room && (text || files.length)) drafts.current.set(active, { text, files })
      const draft = drafts.current.get(id)
      setFiles(draft?.files ?? [])
      setText(draft?.text ?? '')
      drafts.current.delete(id)
      setActive(id)
      pinned.current = true
      setCount(20)
    }
    setProvider(p)
    setSearch(false)
    setPanel(null)
    setError('')
  }
  function addAttachments(list: Attachment[]) {
    setFiles((prev) => (prev.length + list.length <= 8 ? [...prev, ...list] : prev))
    if (list.length + files.length > 8) setError('一次最多添加 8 个附件')
  }
  async function start() {
    const all = await call<Item[]>('list')
    const choice = all.find((v) => v.type === 'choice')
    latest.current = all
    setItems(all)
    if (choice?.type === 'choice') setProvider(choice.profile)
    setActive(
      choice?.type === 'choice' && all.some((v) => v.type === 'room' && v.id === choice.room)
        ? choice.room
        : (all.find((v) => v.type === 'room')?.id ?? uuid()),
    )
    setReady(true)
  }
  useEffect(() => {
    window.updateNotice = setNotice
    void start().catch(() => setError('本地会话读取失败，请重试'))
    const refresh = () => {
      if (!document.hidden)
        void call<Screen>('status')
          .then((v) => {
            setScreen(v)
            if (!v.active) setAuto(false)
          })
          .catch(fail)
    }
    window.onSnap = (url, reason) => {
      if (reason) setError(reason)
      else {
        setPanel(null)
        setCrop(url)
      }
    }
    refresh()
    const timer = setInterval(refresh, 1400)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  useEffect(() => {
    setEditId('')
    setEntry('')
    if (!ready) return
    let valid = true
    setConfigured(profile.url ? undefined : false)
    if (profile.url)
      void call<boolean>('configured', { url: profile.url })
        .then((ok) => {
          if (valid) setConfigured(ok)
        })
        .catch((err) => {
          if (valid) {
            setConfigured(false)
            fail(err)
          }
        })
    return () => {
      valid = false
    }
  }, [profile.url, provider, panel, ready])
  useEffect(() => {
    window.dismissPanel = () => {
      if (confirm) setConfirm(null)
      else if (crop) setCrop('')
      else if (panel) setPanel(null)
      else return false
      return true
    }
  })
  useEffect(() => {
    if (notice) {
      const t = setTimeout(() => setNotice(''), 3200)
      return () => clearTimeout(t)
    }
  }, [notice])
  useEffect(() => {
    if (pinned.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [stream, history.length, active])
  async function send() {
    if (blocked || configured === undefined || (!text.trim() && !files.length)) return
    if (!configured) {
      setPanel('设置')
      return
    }
    const question = text.trim() || '请分析附件。'
    const original = files
    const shown = [question, ...files.map((v) => '📎 ' + v.name)].join('\n')
    canceled.current = false
    pinned.current = true
    setError('')
    setStream({ question: shown, answer: '', reason: '' })
    setText('')
    setFiles([])
    try {
      const attached = files.slice()
      if (auto && !files.some((v) => v.kind === 'image')) {
        attached.push({ kind: 'image', name: '课本', dataUrl: await call<string>('split') })
      }
      if (canceled.current) throw Error('已停止')
      const { reading, ...payload } = request(profile, history, question, attached, search, prefs)
      let partial = ''
      const result = await call<{
        answer: string
        reason: string
        refs?: Ref[]
        prompt?: number
        hit?: number
      }>('chat', payload, (a, b) => {
        partial += a
        const answer = reading.summarize ? visible(partial) : partial
        setStream((v) => (v ? { ...v, answer, reason: v.reason + b } : v))
      })
      const saved = remember(
        prefs,
        reading.scope,
        result.answer,
        reading.text,
        reading.code,
        false,
        reading.summarize,
        result.refs,
      )
      if (canceled.current) throw Error('已停止')
      const updated: Room = {
        type: 'room',
        id: active,
        title: room?.title || question.slice(0, 32),
        updated: Date.now(),
      }
      await write([
        updated,
        {
          type: 'turn',
          id: uuid(),
          room: active,
          order: history.length,
          question: shown,
          model: profile.model,
          reason: result.reason,
          cycle: sample(reading.cycle, result.prompt, result.hit),
          ...saved,
        },
        { type: 'choice', id: 'choice', room: active, profile: provider },
      ])
      setSearch(false)
    } catch (e) {
      setText(text)
      setFiles(original)
      fail(canceled.current ? '已停止，已恢复输入' : e)
    } finally {
      setStream(null)
    }
  }
  async function transfer(push: boolean) {
    const packet = push
      ? validatePacket({
          id: active,
          title: room?.title ?? '',
          turns: history.map(({ question, answer, model }) => ({ question, answer, model })),
        })
      : undefined
    setNotice('请在电脑上确认接续')
    const res = await call<{ error?: string; message?: string; packet: Handoff }>('transfer', {
      action: push ? 'push' : 'pull',
      packet,
    })
    if (res.error) throw Error(res.error)
    if (push) {
      setNotice(res.message ?? '已发送')
      return
    }
    const data = validatePacket(res.packet)
    const existing = items
      .filter((v): v is Message => v.type === 'turn' && v.room === data.id)
      .sort((a, b) => a.order - b.order)
    const mode = mergeMode(existing, data.turns)
    const fork = mode === 'fork'
    if (fork) {
      for (const branch of rooms.filter((v) => v.title === data.title + ' · 电脑分支')) {
        const saved = items
          .filter((v): v is Message => v.type === 'turn' && v.room === branch.id)
          .sort((a, b) => a.order - b.order)
        if (saved.length && mergeMode(saved, data.turns) === 'keep') {
          await select(branch.id)
          setNotice('此分支已包含电脑传来的问答')
          return
        }
      }
    }
    const id = fork ? uuid() : data.id
    const begin = fork ? 0 : existing.length
    if (mode !== 'keep')
      await write([
        { id, type: 'room', title: data.title + (fork ? ' · 电脑分支' : ''), updated: Date.now() },
        ...data.turns
          .slice(begin)
          .map((turn, i): Message => ({ ...turn, id: uuid(), type: 'turn', room: id, order: begin + i })),
      ])
    await select(id)
    setNotice(fork ? '两端分别有新问答，已保留为分支' : '已打开电脑会话')
  }
  function open(n: Panel) {
    setError('')
    setPanel(n)
  }
  function ask(msg: string, action: () => void) {
    setConfirm({ text: msg, action })
  }
  function snap() {
    void run(async () => {
      setCrop(await call<string>(screen.split ? 'split' : 'full'))
    })
  }
  function bindTask(type: Entry['type'], value: string) {
    return write([{ type, id: editId || uuid(), text: value.trim(), room: active }])
  }
  useEffect(() => {
    if (ready) window.Reader?.opened?.()
  }, [ready])
  if (!ready)
    return (
      <div className="center">
        {error || '正在读取本地会话…'}
        {error && <button onClick={() => location.reload()}>重新打开</button>}
      </div>
    )
  const shortcuts = ['解释这一页', '逐步推导公式', '翻译并标注生词', '只给解题提示']
  return (
    <div className="layout">
      <aside className="rail">
        <b>M</b>
        {panels.map((p, i) => {
          const I = icons[i]
          return (
            <button
              key={p}
              title={p}
              className={panel === p ? 'chosen' : ''}
              onClick={() => (panel === p ? setPanel(null) : open(p))}
            >
              <I />
              {p}
            </button>
          )
        })}
      </aside>
      <main>
        <header>
          <button className="compact" title="会话" onClick={() => open('会话')}>
            <Menu />
          </button>
          <div className="title">
            <strong>{room?.title || '新会话'}</strong>
            <button onClick={() => open('设置')}>
              {profile.name} · {profile.model || '选择模型'} <ChevronDown size={14} />
            </button>
          </div>
          {link.ready && (
            <button title="同步所有会话" disabled={blocked} onClick={synchronize}>
              <RefreshCw />
            </button>
          )}
          <button title="新会话" disabled={blocked} onClick={() => void run(() => select(uuid()))}>
            <Plus />
          </button>
          <button className="compact" title="设置" onClick={() => open('设置')}>
            <Settings2 />
          </button>
        </header>
        <div
          ref={scroll}
          className="history"
          onScroll={(e) => {
            const v = e.currentTarget
            pinned.current = v.scrollHeight - v.scrollTop - v.clientHeight < 100
          }}
        >
          {history.length > count && <button onClick={() => setCount(count + 20)}>查看更早的问答</button>}
          {!history.length && !stream && (
            <section className="welcome">
              <b>M</b>
              <h1>读到哪，问到哪。</h1>
              <p>
                {!configured
                  ? '先配置模型，或从电脑接续会话。'
                  : screen.active
                    ? '与课本分屏后，可截取另一侧内容。'
                    : '可直接提问，也可以添加课本截图。'}
              </p>
              {!configured && (
                <button className="primary" onClick={() => open('设置')}>
                  配置 API
                </button>
              )}
              {configured && (
                <div className="chips">
                  {shortcuts.map((label) => (
                    <button
                      key={label}
                      onClick={() => {
                        setText(label + '：')
                        input.current?.focus()
                      }}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
              <button onClick={() => open('电脑')}>
                <Monitor />
                从电脑接续
              </button>
            </section>
          )}
          {history.slice(-count).map((t) => (
            <article key={t.id}>
              <div className="question">{t.question}</div>
              <small>{t.model}</small>
              {t.reason && (
                <details>
                  <summary>思考过程</summary>
                  {t.reason}
                </details>
              )}
              <MarkdownPlain content={t.answer} />
              <div className="row">
                <button
                  onClick={() =>
                    void navigator.clipboard
                      .writeText(t.answer)
                      .then(() => setNotice('已复制'))
                      .catch(fail)
                  }
                >
                  <Copy />
                  复制
                </button>
                <button
                  disabled={blocked}
                  onClick={() =>
                    void run(async () => {
                      await write([
                        { type: 'note', id: uuid(), room: active, text: t.question + '\n\n' + t.answer },
                      ])
                      setNotice('已加入笔记')
                    })
                  }
                >
                  <NotebookPen />
                  存笔记
                </button>
              </div>
            </article>
          ))}
          {stream && (
            <article>
              <div className="question">{stream.question}</div>
              {stream.reason && (
                <details>
                  <summary>思考过程</summary>
                  {stream.reason}
                </details>
              )}
              <div className="stream">{stream.answer || '正在处理…'}</div>
            </article>
          )}
        </div>
        <footer>
          {error && !panel && (
            <div role="alert" onClick={() => setError('')}>
              {error}
            </div>
          )}
          <div className="rows">
            {files.map((v, i) => (
              <button key={i} onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                {v.kind === 'image' && <img src={v.dataUrl} />}
                {v.name}
                <X />
              </button>
            ))}
          </div>
          <textarea
            ref={input}
            disabled={blocked}
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="输入问题，或附上一页课本…"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && e.ctrlKey) void send()
            }}
          />
          <input
            type="file"
            hidden
            multiple
            ref={picker}
            onChange={(e) => {
              const chosen = Array.from(e.target.files ?? [])
              e.target.value = ''
              void run(async () => {
                if (chosen.length + files.length > 8) throw Error('一次最多添加 8 个附件')
                const list = []
                for (const f of chosen) list.push(await readAttachment(f))
                addAttachments(list)
              })
            }}
          />
          <div className="tools">
            <button title="附件" disabled={blocked} onClick={() => picker.current?.click()}>
              <Paperclip />
            </button>
            <button title="取图" disabled={blocked} onClick={() => (screen.ready ? snap() : open('电脑'))}>
              <Camera />
            </button>
            <button className={auto ? 'chosen' : ''} onClick={() => open('电脑')}>
              {auto ? '自动截页' : screen.active ? (screen.local ? '阅读中' : '共享中') : '阅读'}
            </button>
            {(profile.url === deep || profile.id === 'chatgpt') && (
              <button title="联网搜索" className={search ? 'chosen' : ''} onClick={() => setSearch(!search)}>
                <Globe />
                {search ? '联网' : ''}
              </button>
            )}
            {stream ? (
              <button
                title="停止"
                className="primary"
                onClick={() => {
                  canceled.current = true
                  void call('cancel')
                }}
              >
                <Square />
              </button>
            ) : (
              <button
                disabled={blocked || configured === undefined || (!text.trim() && !files.length)}
                title="发送"
                className="primary"
                onClick={() => void send()}
              >
                <ArrowUp />
              </button>
            )}
          </div>
        </footer>
      </main>
      {panel && (
        <div className="shade panel-shade" onClick={() => setPanel(null)}>
          <section className="drawer" onClick={(e) => e.stopPropagation()}>
            <header>
              <strong>{panel === '电脑' ? '阅读与电脑' : panel}</strong>
              <button aria-label="关闭面板" onClick={() => setPanel(null)}>
                <X />
              </button>
            </header>
            <nav>
              {panels.map((p) => (
                <button key={p} className={panel === p ? 'chosen' : ''} onClick={() => open(p)}>
                  {p}
                </button>
              ))}
            </nav>
            {error && (
              <div role="alert" onClick={() => setError('')}>
                {error}
              </div>
            )}
            <div className="scroll" key={panel}>
              {panel === '会话' && (
                <>
                  <button
                    className="primary"
                    disabled={blocked}
                    onClick={() => void run(() => select(uuid()))}
                  >
                    <Plus />
                    新会话
                  </button>
                  {room && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault()
                        void run(async () => {
                          await write([{ ...room, title: entry.trim(), updated: Date.now() }])
                          setEntry('')
                        })
                      }}
                    >
                      <input
                        placeholder="重命名当前会话"
                        maxLength={100}
                        value={entry}
                        onChange={(e) => setEntry(e.target.value)}
                      />
                      <button disabled={!entry.trim() || blocked}>
                        <Check />
                      </button>
                    </form>
                  )}
                  {rooms.map((r) => (
                    <div className="row item" key={r.id}>
                      <button
                        className={r.id === active ? 'chosen' : ''}
                        disabled={blocked}
                        onClick={() => void run(() => select(r.id))}
                      >
                        {r.title}
                      </button>
                      <button
                        disabled={blocked}
                        onClick={() =>
                          ask(
                            '仅删除平板上的《' + r.title + '》和其中的问答？',
                            () =>
                              void run(async () => {
                                await write(
                                  [{ id: 'excluded:' + r.id, type: 'excluded' }],
                                  items
                                    .filter((v) => v.id === r.id || (v.type === 'turn' && v.room === r.id))
                                    .map((v) => v.id),
                                )
                                if (r.id === active) await select(uuid())
                                drafts.current.delete(r.id)
                              }),
                          )
                        }
                      >
                        <Trash2 />
                      </button>
                    </div>
                  ))}
                </>
              )}
              {category && (
                <>
                  <textarea
                    rows={4}
                    value={entry}
                    onChange={(e) => setEntry(e.target.value)}
                    placeholder={'记录' + panel + '…'}
                  />
                  <button
                    className="primary"
                    disabled={blocked || !entry.trim()}
                    onClick={() =>
                      void run(async () => {
                        await bindTask(category, entry)
                        setEntry('')
                        setEditId('')
                      })
                    }
                  >
                    {editId ? '保存修改' : '添加' + panel}
                  </button>
                  {items
                    .filter((v): v is Entry => v.type === category)
                    .map((v) => (
                      <article key={v.id}>
                        {v.type === 'todo' ? (
                          <label className="row">
                            <input
                              type="checkbox"
                              checked={!!v.done}
                              onChange={() => void run(() => write([{ ...v, done: !v.done }]))}
                            />
                            {v.done ? <s>{v.text}</s> : v.text}
                          </label>
                        ) : (
                          <MarkdownPlain content={v.text} />
                        )}
                        <div className="row">
                          <button
                            onClick={() => {
                              setEditId(v.id)
                              setEntry(v.text)
                              document.querySelector('.drawer textarea')?.scrollIntoView()
                            }}
                          >
                            编辑
                          </button>
                          <button
                            onClick={() =>
                              ask('确定删除这条记录？', () => void run(() => write([], [v.id])))
                            }
                          >
                            <Trash2 />
                          </button>
                        </div>
                      </article>
                    ))}
                </>
              )}
              {panel === '设置' && (
                <ReadingOptions
                  value={prefs}
                  disabled={blocked}
                  change={(next) => void run(() => write([{ type: 'reading', id: 'reading', prefs: next }]))}
                />
              )}
              {panel === '设置' && (
                <Preferences
                  key={provider}
                  profiles={profiles}
                  profile={profile}
                  busy={blocked}
                  run={run}
                  notice={setNotice}
                  save={async (p) => {
                    await write([p])
                    await select(active, p.id)
                  }}
                />
              )}
              {panel === '电脑' && (
                <>
                  <h3>本地阅读</h3>
                  {screen.active && (
                    <strong>
                      {screen.local
                        ? '本地取图中 · 画面仅在发送时交给模型'
                        : '正在共享给电脑 · 电脑可请求全屏画面'}
                    </strong>
                  )}
                  <p>分屏时可截取另一侧课本，全屏时可用悬浮按钮取图。</p>
                  <button
                    className="primary"
                    disabled={blocked}
                    onClick={() =>
                      void run(async () => {
                        await call(screen.active ? 'stop' : 'start')
                        setAuto(false)
                      })
                    }
                  >
                    {screen.active ? '停止' + (screen.local ? '本地取图' : '电脑共享') : '开启本地取图'}
                  </button>
                  {screen.active && (
                    <>
                      {screen.local && (
                        <details>
                          <summary>全屏取图方法</summary>拖动悬浮按钮 M 调整位置，轻点截取。也可在通知点「2
                          秒后取图」，立即收起通知栏，再返回页边。
                        </details>
                      )}
                      {screen.local && (
                        <button disabled={blocked} onClick={() => void run(() => call('bubble'))}>
                          {screen.bubble ? '关闭' : '开启'}悬浮取图
                        </button>
                      )}
                      <button
                        disabled={!screen.ready || blocked}
                        onClick={() => {
                          setPanel(null)
                          snap()
                        }}
                      >
                        <ScanLine />
                        {screen.split ? '预览另一侧' : '预览全屏'}并裁剪
                      </button>
                      <label className="row">
                        <input
                          type="checkbox"
                          checked={auto}
                          disabled={!auto && !screen.split}
                          onChange={(e) => setAuto(e.target.checked)}
                        />
                        提问时自动截取分屏另一侧
                      </label>
                      <small>
                        自动取图会将画面发给当前 API。请先预览范围，避免发送隐私内容。附图时跳过。
                      </small>
                    </>
                  )}
                  <h3>电脑联动</h3>
                  <p>
                    {screen.host
                      ? '已配对 · ' + screen.host
                      : '在电脑侧栏打开「连接设备」，让两台设备使用同一网络。'}
                  </p>
                  <button disabled={blocked} onClick={() => void call('devices')}>
                    <Monitor />
                    扫码配对与电脑共享
                  </button>
                  <h3>自动同步</h3>
                  <p>
                    {link.state} {link.enabled && link.code ? ' · 设备码 ' + link.code : ''}
                  </p>
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={link.enabled}
                      disabled={!screen.host || blocked}
                      onChange={(e) => void call('syncEnable', { on: e.target.checked }).catch(fail)}
                    />
                    连接后自动同步会话
                  </label>
                  <small>
                    首次在电脑确认。连接时核对全部会话，回答完成后只同步变化的会话。删除仅在本机生效。
                  </small>
                  {link.ready && (
                    <button disabled={blocked} onClick={synchronize}>
                      <RefreshCw />
                      同步所有会话
                    </button>
                  )}
                  <h3>手动接续单个会话</h3>
                  <p>在电脑开启「仅开启会话接续」，选择传送方向后到电脑确认。仅传问答文本和模型名。</p>
                  <button disabled={blocked || !screen.host} onClick={() => void run(() => transfer(false))}>
                    <ArrowDownToLine />
                    接收电脑当前会话
                  </button>
                  <button
                    disabled={blocked || !screen.host || !history.length}
                    onClick={() =>
                      ask('将本会话的完整问答文本传给配对电脑？', () => void run(() => transfer(true)))
                    }
                  >
                    发送本会话到电脑
                  </button>
                </>
              )}
            </div>
          </section>
        </div>
      )}
      {crop && (
        <Crop
          url={crop}
          cancel={() => setCrop('')}
          use={(url) => {
            addAttachments([{ kind: 'image', name: '课本.jpg', dataUrl: url }])
            setCrop('')
          }}
        />
      )}
      {notice && <div className="toast">{notice}</div>}
      {confirm && (
        <div className="shade center">
          <section className="dialog">
            <p>{confirm.text}</p>
            <div className="row">
              <button onClick={() => setConfirm(null)}>取消</button>
              <button
                className="primary"
                onClick={() => {
                  setConfirm(null)
                  confirm.action()
                }}
              >
                确认
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  )
}

function Preferences({
  profiles,
  profile,
  busy,
  run,
  save,
  notice,
}: {
  profiles: Profile[]
  profile: Profile
  busy: boolean
  run: (fn: () => Promise<void>) => Promise<void>
  save: (p: Profile) => Promise<void>
  notice: (v: string) => void
}) {
  const [p, set] = useState(profile)
  const [key, setKey] = useState('')
  const [has, setHas] = useState(false)
  const [balance, setBalance] = useState('')
  const [forget, setForget] = useState(false)
  const [login, setLogin] = useState(false)
  const plus = p.id === 'chatgpt'
  const [updates, setUpdates] = useState<{
    version: string
    auto: boolean
    ready: boolean
    status: string
    checking: boolean
  }>()
  const [checking, setChecking] = useState(false)
  async function update(action = '', on = false) {
    setChecking(true)
    try {
      setUpdates(await call('updates', { action, on }))
    } catch (e) {
      notice(String(e))
    } finally {
      setChecking(false)
    }
  }
  useEffect(() => {
    void update()
  }, [])
  useEffect(() => {
    let alive = true
    setHas(false)
    setBalance('')
    setKey('')
    setForget(false)
    if (p.url)
      void call<boolean>('configured', { url: p.url })
        .then((v) => {
          if (alive) setHas(v)
        })
        .catch(() => {})
    return () => {
      alive = false
    }
  }, [p.url])
  function model(name: string) {
    set({ ...p, model: name, vision: p.url === deep ? name === 'deepseek-flash' : p.vision })
  }
  async function credentials() {
    if (!p.url.trim()) throw Error('请输入 HTTPS 基础地址')
    if (!plus && key.trim()) {
      await call('key', { url: p.url, value: key.trim() })
      setKey('')
      setHas(true)
    }
  }
  return (
    <>
      <h3>服务与模型</h3>
      <div className="chips">
        {profiles.map((v) => (
          <button
            key={v.id}
            disabled={busy}
            className={v.id === p.id ? 'chosen' : ''}
            onClick={() => set(v)}
          >
            {v.name}
          </button>
        ))}
      </div>
      {p.id === 'custom' && (
        <label>
          OpenAI 兼容地址
          <input
            value={p.url}
            placeholder="https://example.com/v1"
            onChange={(e) => set({ ...p, url: e.target.value.trim(), models: [] })}
          />
        </label>
      )}
      {plus ? (
        <>
          <small>
            使用 ChatGPT 账号授权的订阅用量。通过系统浏览器登录，完成后返回页边。不会切换到 API Key 计费。
          </small>
          <button
            className="primary"
            disabled={busy && !login}
            onClick={() => {
              if (login) {
                void call('cancelLogin')
                return
              }
              void run(async () => {
                setLogin(true)
                try {
                  await call('login')
                  setHas(true)
                  const models = await call<string[]>('models', { url: p.url })
                  const next = { ...p, models, model: models.includes(p.model) ? p.model : models[0] }
                  set(next)
                  await save(next)
                  notice('ChatGPT 已连接')
                } finally {
                  setLogin(false)
                }
              })
            }}
          >
            {login ? '取消登录' : has ? '重新授权 ChatGPT' : 'Continue with ChatGPT'}
          </button>
          {has && (
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await call('logout')
                  setHas(false)
                  notice('已退出本机 ChatGPT')
                })
              }
            >
              退出登录
            </button>
          )}
        </>
      ) : (
        <>
          <label>
            API Key
            <input
              type="password"
              autoComplete="off"
              value={key}
              placeholder={has ? '已在本机保存，输入可替换' : '粘贴此服务的密钥'}
              onChange={(e) => setKey(e.target.value)}
            />
          </label>
          <small>密钥与服务地址绑定，仅保存在本机。保存或查询时使用新密钥。OpenAI API 单独计费。</small>
          {has && (
            <button
              disabled={busy}
              onClick={() => {
                if (!forget) {
                  setForget(true)
                  return
                }
                void run(async () => {
                  await call('key', { url: p.url, value: '' })
                  setHas(false)
                  setForget(false)
                  notice('密钥已清除')
                })
              }}
            >
              {forget ? '确认清除密钥' : '清除本机密钥'}
            </button>
          )}
        </>
      )}
      <label>
        模型名称
        <input
          readOnly={plus}
          value={p.model}
          placeholder="输入模型 ID"
          onChange={(e) => model(e.target.value)}
        />
      </label>
      <select value={p.models.includes(p.model) ? p.model : ''} onChange={(e) => model(e.target.value)}>
        <option disabled value="">
          选择模型
        </option>
        {p.models.map((m) => (
          <option key={m}>{m}</option>
        ))}
      </select>
      <button
        disabled={busy}
        onClick={() =>
          void run(async () => {
            await credentials()
            const models = await call<string[]>('models', { url: p.url })
            set({ ...p, models, model: models.includes(p.model) ? p.model : models[0] || '' })
            notice('已获取 ' + models.length + ' 个模型')
          })
        }
      >
        读取模型列表
      </button>
      <label className="row">
        <input
          type="checkbox"
          checked={p.vision}
          onChange={(e) => set({ ...p, vision: e.target.checked })}
        />
        支持图片输入
      </label>
      <button
        className="primary"
        disabled={busy || !p.model.trim() || !p.url}
        onClick={() =>
          void run(async () => {
            await credentials()
            if (!(await call<boolean>('configured', { url: p.url })))
              throw Error(plus ? '请先授权 ChatGPT' : '请先输入 API Key')
            const model = p.model.trim()
            await save({ ...p, model, models: [...new Set([model, ...p.models])] })
            notice('已选择 ' + model)
          })
        }
      >
        保存并使用
      </button>
      {p.url === deep && (
        <>
          <h3>DeepSeek 余额</h3>
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await credentials()
                setBalance((await call<string[]>('balance', { url: p.url })).join(' · '))
              })
            }
          >
            查询余额
          </button>
          <strong>{balance}</strong>
        </>
      )}
      <h3>软件更新 · {updates?.version}</h3>
      <label className="row">
        <input
          type="checkbox"
          checked={updates?.auto ?? true}
          disabled={checking}
          onChange={(e) => void update('enable', e.target.checked)}
        />
        非计费网络自动检查和下载
      </label>
      <small>{checking ? '正在检查…' : updates?.status}</small>
      <button disabled={checking} onClick={() => void update('check')}>
        检查 GitHub 更新
      </button>
      {updates?.ready && (
        <button className="primary" disabled={checking || busy} onClick={() => void update('install')}>
          安装更新
        </button>
      )}
    </>
  )
}

function Crop({ url, cancel, use }: { url: string; cancel: () => void; use: (url: string) => void }) {
  const ref = useRef<HTMLImageElement>(null)
  const [box, setBox] = useState([0, 0, 1, 1])
  function point(e: React.PointerEvent) {
    const r = ref.current!.getBoundingClientRect()
    return [
      Math.min(1, Math.max(0, (e.clientX - r.x) / r.width)),
      Math.min(1, Math.max(0, (e.clientY - r.y) / r.height)),
    ]
  }
  const x = Math.min(box[0], box[2]),
    y = Math.min(box[1], box[3]),
    w = Math.abs(box[0] - box[2]),
    h = Math.abs(box[1] - box[3])
  function apply() {
    const img = ref.current!
    if (w === 1 && h === 1) {
      use(url)
      return
    }
    const c = document.createElement('canvas')
    c.width = Math.round(w * img.naturalWidth)
    c.height = Math.round(h * img.naturalHeight)
    c.getContext('2d')!.drawImage(
      img,
      x * img.naturalWidth,
      y * img.naturalHeight,
      c.width,
      c.height,
      0,
      0,
      c.width,
      c.height,
    )
    use(c.toDataURL('image/jpeg', 0.93))
  }
  return (
    <div className="shade center">
      <section className="dialog crop">
        <p>用手指或笔拖出选区，检查范围后附加。</p>
        <div
          className="canvas"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            const p = point(e)
            setBox([...p, ...p])
          }}
          onPointerMove={(e) => {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) setBox([...box.slice(0, 2), ...point(e)])
          }}
        >
          <img src={url} ref={ref} draggable={false} />
          <span
            style={{ left: x * 100 + '%', top: y * 100 + '%', width: w * 100 + '%', height: h * 100 + '%' }}
          />
        </div>
        <div className="row">
          <button onClick={cancel}>取消</button>
          <button onClick={() => setBox([0, 0, 1, 1])}>全选</button>
          <button className="primary" disabled={w < 0.01 || h < 0.01} onClick={apply}>
            附加
          </button>
        </div>
      </section>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <RenderBoundary area="app" fallback={<button onClick={() => location.reload()}>重新打开页边</button>}>
    <App />
  </RenderBoundary>,
)
