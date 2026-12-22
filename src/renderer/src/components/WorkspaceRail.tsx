import type { TabletState } from '../../../shared/api'
import type { Settings as AppSettings } from '../../../shared/types'
import { useEffect, useState } from 'react'
import { BookOpen, Check, ClipboardList, FileUp, Pencil, Pin, PinOff, Plus, RefreshCw, Settings, Tablet, Trash2, Wallet, X } from 'lucide-react'
import { isOfficialDeepSeek } from '../../../shared/types'
import type { ApiProvider, CodexQuota, DeepSeekQuota, DeepSeekUsageReport, DeepSeekUsageSync, Project, QuotaWindow, TodoItem } from '../../../shared/types'

export type RailPanel = 'conversations' | 'todos' | 'quota' | 'devices'

interface WorkspaceRailProps {
  panel: RailPanel | null
  onPanelChange: (panel: RailPanel | null) => void
  pinned: boolean
  onPin: () => void
  onSettings: () => void
}

interface WorkspacePanelProps {
  settings: AppSettings
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>
  panel: RailPanel | null
  onPanelChange: (panel: RailPanel | null) => void
  projects: Project[]
  activeProjectId: string
  onActivate: (id: string) => Promise<void>
  onCreate: (title: string, author: string) => Promise<void>
  onDelete: (project: Project) => Promise<void>
  providers: ApiProvider[]
  activeProvider: ApiProvider | null
}

const panelTitles: Record<RailPanel, string> = { conversations: '会话', todos: '待办事项', quota: '余额与额度', devices: '连接设备' }

export function WorkspaceRail(props: WorkspaceRailProps): React.JSX.Element {
  const { panel, onPanelChange } = props
  const [sharing, setSharing] = useState(false)
  const [online, setOnline] = useState(false)
  const [syncing, setSyncing] = useState(false)
  useEffect(() => {
    const update = (s: TabletState) => {setSharing(s.sharing); setOnline(Boolean(s.syncDevices?.length))}
    void window.margin.tablet.state().then(update)
    return window.margin.tablet.onState(update)
  }, [])
  function toggle(next: RailPanel): void {
    onPanelChange(panel === next ? null : next)
  }

  return (
    <nav className="workspace-rail" aria-label="侧边工具">
      <button type="button" className="icon-button" title="设置" aria-label="设置" onClick={props.onSettings}>
        <Settings size={17} />
      </button>
      <button type="button" className={`icon-button ${props.pinned ? 'active' : ''}`}
        title={props.pinned ? '取消固定展开' : '固定展开'} aria-label="固定展开" aria-pressed={props.pinned}
        onClick={props.onPin}>
        {props.pinned ? <PinOff size={17} /> : <Pin size={17} />}
      </button>
      <button type="button" className={`icon-button ${panel === 'todos' ? 'active' : ''}`}
        title="待办事项" aria-label="待办事项" aria-expanded={panel === 'todos'} aria-controls={panel === 'todos' ? 'workspace-panel' : undefined} onClick={() => toggle('todos')}>
        <ClipboardList size={17} />
      </button>
      <button type="button" className={`icon-button ${panel === 'devices' ? 'active' : ''}`}
        title={sharing ? '平板正在共享，点击管理' : '连接设备'} aria-label="连接设备"  aria-expanded={panel === 'devices'} onClick={() => toggle('devices')}>
        <Tablet size={17} color={sharing ? '#16a075' : undefined} />
      </button>
      {online && <button type="button" className="icon-button" title={syncing?'已请求同步':'同步所有会话'} aria-label="同步所有会话"
        disabled={syncing} onClick={()=>{setSyncing(true); void window.margin.tablet.sync().finally(()=>setTimeout(()=>setSyncing(false),1000))}}>
        {syncing?<Check size={17}/>:<RefreshCw size={17}/>}</button>}
      <button type="button" className={`icon-button rail-conversations ${panel === 'conversations' ? 'active' : ''}`}
        title="切换会话" aria-label="切换会话" aria-expanded={panel === 'conversations'} aria-controls={panel === 'conversations' ? 'workspace-panel' : undefined} onClick={() => toggle('conversations')}>
        <BookOpen size={17} />
      </button>
      <button type="button" className={`icon-button rail-quota ${panel === 'quota' ? 'active' : ''}`}
        title="余额与额度" aria-label="余额与额度" aria-expanded={panel === 'quota'} aria-controls={panel === 'quota' ? 'workspace-panel' : undefined} onClick={() => toggle('quota')}>
        <Wallet size={17} />
      </button>
    </nav>
  )
}

export function WorkspacePanel(props: WorkspacePanelProps): React.JSX.Element | null {
  const { panel, onPanelChange } = props
  if (!panel) return null
  return (
    <aside id="workspace-panel" className="workspace-panel" aria-label={panelTitles[panel]} onKeyDown={(event) => {
      if (event.key === 'Escape') onPanelChange(null)
    }}>
      <header className="workspace-panel-header">
        <h2>{panelTitles[panel]}</h2>
        <button type="button" className="icon-button small" title="关闭侧栏" aria-label="关闭侧栏" onClick={() => onPanelChange(null)}>
          <X size={16} />
        </button>
      </header>
      {panel === 'conversations' && <ConversationList {...props} />}
      {panel === 'todos' && <TodoList />}
      {panel === 'devices' && <Devices {...props} />}
      {panel === 'quota' && <QuotaPanel providers={props.providers} activeProvider={props.activeProvider} />}
    </aside>
  )
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function ConversationList({ projects, activeProjectId, onActivate, onCreate, onDelete }: WorkspacePanelProps): React.JSX.Element {
  const [creating, setCreating] = useState(false)
  const [title, setTitle] = useState('')
  const [author, setAuthor] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function run(task: () => Promise<void>): Promise<void> {
    setBusy(true)
    setError('')
    try { await task() }
    catch (err) { setError(errorText(err)) }
    finally { setBusy(false) }
  }

  return (
    <>
      <div className="workspace-panel-controls">
        <button type="button" className="soft-button" aria-expanded={creating} onClick={() => setCreating(!creating)}>
          <Plus size={14} /> 新建会话
        </button>
        {creating && (
          <form className="rail-form" onSubmit={(event) => {
            event.preventDefault()
            if (title.trim() && !busy) void run(() => onCreate(title, author))
          }}>
            <input aria-label="文献标题" placeholder="文献标题" value={title} onChange={(event) => setTitle(event.target.value)} required />
            <input aria-label="作者" placeholder="作者（可选）" value={author} onChange={(event) => setAuthor(event.target.value)} />
            <button type="submit" className="primary-button" disabled={!title.trim() || busy}>创建</button>
          </form>
        )}
        {error && <div className="form-error" role="alert">{error}</div>}
      </div>
      <div className="workspace-panel-scroll rail-conversation-list">
        {projects.map((project) => (
          <div key={project.id} className={`rail-conversation ${project.id === activeProjectId ? 'active' : ''}`}>
            <button type="button" className="rail-conversation-select" title={project.title}
              aria-current={project.id === activeProjectId ? 'true' : undefined}
              disabled={busy} onClick={() => void run(() => onActivate(project.id))}>
              <strong>{project.title}</strong>
              {project.author && <span>{project.author}</span>}
            </button>
            {project.kind !== 'english' && (
              <button type="button" className="mini-icon danger" title="删除会话"
                aria-label={`删除 ${project.title}`} disabled={busy} onClick={() => void run(() => onDelete(project))}>
                <Trash2 size={13} />
              </button>
            )}
          </div>
        ))}
      </div>
    </>
  )
}

function TodoList(): React.JSX.Element {
  const [items, setItems] = useState<TodoItem[]>([])
  const [title, setTitle] = useState('')
  const [editing, setEditing] = useState<TodoItem | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    void window.margin.todos.list().then((next) => {
      if (alive) setItems(next)
    }, (err: unknown) => {
      if (alive) setError(errorText(err))
    }).finally(() => { if (alive) setBusy(false) })
    return () => { alive = false }
  }, [])

  async function mutate(action: () => Promise<void>, optimistic?: TodoItem[]): Promise<void> {
    setBusy(true)
    setError('')
    if (optimistic) setItems(optimistic)
    try { await action(); setItems(await window.margin.todos.list()) }
    catch (err) {
      if (optimistic) setItems(items)
      setError(errorText(err))
    }
    finally { setBusy(false) }
  }

  return (
    <>
      <div className="workspace-panel-controls">
        <form className="rail-inline-form" onSubmit={(event) => {
          event.preventDefault()
          if (!title.trim() || busy) return
          void mutate(async () => {
            if (editing) await window.margin.todos.update(editing.id, { title })
            else await window.margin.todos.add(title)
            setTitle('')
            setEditing(null)
          })
        }}>
          <input aria-label={editing ? '编辑待办' : '新待办'} placeholder={editing ? '编辑待办' : '添加待办'}
            maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
          <button type="submit" className="icon-button" title={editing ? '保存待办' : '添加待办'}
            aria-label={editing ? '保存待办' : '添加待办'} disabled={busy || !title.trim()}>
            {editing ? <Check size={16} /> : <Plus size={16} />}
          </button>
          {editing && (
            <button type="button" className="icon-button" aria-label="取消编辑" title="取消编辑" onClick={() => {
              setEditing(null)
              setTitle('')
            }}><X size={15} /></button>
          )}
        </form>
        {error && <div className="form-error" role="alert">{error}</div>}
      </div>
      <div className="workspace-panel-scroll">
        {!busy && !items.length && !error && <p className="rail-empty">暂无待办</p>}
        {items.map((item) => (
          <div key={item.id} className={`rail-todo ${item.completed ? 'completed' : ''}`}>
            <label>
              <input type="checkbox" checked={item.completed} disabled={busy}
                onChange={(event) => {
                  const completed = event.target.checked
                  const next = items.map((current) => current.id === item.id ? { ...current, completed } : current)
                  void mutate(async () => { await window.margin.todos.update(item.id, { completed }) }, next)
                }} />
              <span>{item.title}</span>
            </label>
            <button type="button" className="mini-icon" title="编辑待办" aria-label={`编辑 ${item.title}`} disabled={busy}
              onClick={() => { setEditing(item); setTitle(item.title) }}><Pencil size={13} /></button>
            <button type="button" className="mini-icon danger" title="删除待办" aria-label={`删除 ${item.title}`} disabled={busy}
              onClick={() => void mutate(async () => {
                await window.margin.todos.remove(item.id)
                if (editing?.id === item.id) { setEditing(null); setTitle('') }
              })}><Trash2 size={13} /></button>
          </div>
        ))}
      </div>
    </>
  )
}

function DeepSeekUsage({ providerId }: { providerId: string }): React.JSX.Element {
  const [report, setReport] = useState<DeepSeekUsageReport | null>(null)
  const [date, setDate] = useState('')
  const [sync, setSync] = useState<DeepSeekUsageSync>({ status: 'sign-in' })
  const [busy, setBusy] = useState<'sync' | 'sign-in' | 'disconnect' | 'import' | null>('sync')
  const [useImport, setUseImport] = useState(false)
  const [error, setError] = useState('')
  const online = sync.status === 'ready' && !useImport ? sync : null
  const imported = !online ? report?.days.find((item) => item.date === date) ?? report?.days[0] : undefined
  const day = online?.day ?? imported
  const linked = sync.status === 'ready' || (sync.status === 'error' && sync.linked)
  const expired = sync.status === 'sign-in' && sync.expired

  useEffect(() => {
    let alive = true
    const quota = window.margin.quota
    void Promise.allSettled([quota.deepSeekUsage(providerId), quota.syncDeepSeekUsage(providerId)]).then(([saved, result]) => {
      if (!alive) return
      if (saved.status === 'fulfilled') setReport(saved.value)
      else setError('无法读取已导入的 DeepSeek 用量。')
      if (result.status === 'fulfilled') setSync(result.value)
      else setError('无法同步 DeepSeek 官方用量。')
      setBusy(null)
    })
    return () => { alive = false }
  }, [providerId])

  async function updateUsage(action: 'sync' | 'sign-in' | 'disconnect'): Promise<void> {
    setBusy(action)
    setError('')
    try {
      const quota = window.margin.quota
      if (action === 'disconnect') {
        await quota.disconnectDeepSeekUsage(providerId)
        setSync({ status: 'sign-in' })
        return
      }
      const result = await (action === 'sign-in' ? quota.signInDeepSeekUsage(providerId) : quota.syncDeepSeekUsage(providerId))
      if (result.status === 'cancelled') return
      if (result.status === 'error' && sync.status === 'ready') {
        setError(result.message)
        return
      }
      setSync(result)
      if (result.status === 'ready') setUseImport(false)
    } catch {
      setError('无法更新 DeepSeek 官方用量，请重试。')
    } finally {
      setBusy(null)
    }
  }

  async function selectExport(): Promise<void> {
    setBusy('import')
    setError('')
    try {
      const result = await window.margin.quota.importDeepSeekUsage(providerId)
      if (!result.ok) setError(result.error ?? '无法导入 DeepSeek 用量。')
      if (result.ok && result.data) {
        setReport(result.data)
        setDate('')
        setUseImport(true)
      }
    } catch {
      setError('无法导入 DeepSeek 用量，请重试。')
    } finally {
      setBusy(null)
    }
  }

  return (
    <>
      {imported && report && <label className="rail-quota-date">
        {report.dateBasis === 'UTC' ? '统计日期（UTC）' : '统计日期'}
        <select value={imported.date} onChange={(event) => setDate(event.target.value)}>
          {report.days.map((item) => <option key={item.date} value={item.date}>{item.date}</option>)}
        </select>
      </label>}
      {online && <p className="rail-empty">{online.day.date} · 本地时区 · 同步于 {new Date(online.syncedAt).toLocaleString('zh-CN')}</p>}
      <dl className="rail-quota-details" aria-live="polite">
        <div><dt>API 消费金额 · DeepSeek 官方</dt><dd>{day?.costs.length
          ? day.costs.map(({ currency, total }) => <span key={currency}>{currency} {total}</span>)
          : online ? '无扣费记录' : '—'}</dd></div>
        <div><dt>输入 Token 缓存命中率</dt><dd>{day?.cacheHitRate != null
          ? day.cacheHitRate.toLocaleString('zh-CN', { style: 'percent', maximumFractionDigits: 2 }) : '—'}</dd></div>
      </dl>
      {imported && report && <p className="rail-empty">账户用量 · 导入于 {new Date(report.importedAt).toLocaleString('zh-CN')}</p>}
      {!linked && !busy && <p className="rail-empty">{expired
        ? 'DeepSeek 网页登录已过期，请重新登录。'
        : '请登录与当前 API Key 对应的 DeepSeek 开放平台账户。'}</p>}
      {!linked && <button type="button" className="soft-button" disabled={Boolean(busy)}
        onClick={() => void updateUsage('sign-in')}>
        {busy === 'sign-in' ? '等待网页登录…' : expired ? '重新登录 DeepSeek' : '登录 DeepSeek 自动同步'}
      </button>}
      {(linked || busy === 'sync') && <button type="button" className="soft-button"
        disabled={Boolean(busy)} onClick={() => void updateUsage('sync')}>
        <RefreshCw size={14} /> {busy === 'sync' ? '同步中…' : '刷新官方用量'}
      </button>}
      {(linked || expired) && <button type="button" className="soft-button"
        disabled={Boolean(busy)} onClick={() => void updateUsage('disconnect')}>断开网页登录</button>}
      <button type="button" className="soft-button" disabled={Boolean(busy)} onClick={() => void selectExport()}>
        <FileUp size={14} /> {busy === 'import' ? '导入中…' : '导入官方用量 ZIP'}
      </button>
      {(error || sync.status === 'error') &&
        <p className="form-error" role="alert">{error || (sync.status === 'error' && sync.message)}</p>}
      <a href="https://platform.deepseek.com/usage" target="_blank" rel="noreferrer">打开 DeepSeek 用量页</a>
    </>
  )
}

function QuotaPanel({ providers, activeProvider }: { providers: ApiProvider[]; activeProvider: ApiProvider | null }): React.JSX.Element {
  const deepSeekProviders = providers.filter(isOfficialDeepSeek)
  const [selected, setSelected] = useState(
    activeProvider && isOfficialDeepSeek(activeProvider) ? activeProvider.id
      : activeProvider?.kind === 'chatgpt' ? 'chatgpt' : deepSeekProviders[0]?.id ?? 'chatgpt'
  )
  const [reload, setReload] = useState(0)
  const [deepSeek, setDeepSeek] = useState<DeepSeekQuota | null>(null)
  const [codex, setCodex] = useState<CodexQuota | null>(null)
  const [error, setError] = useState('')
  const [codexError, setCodexError] = useState('')
  const [codexReload, setCodexReload] = useState(0)
  const selectedProvider = deepSeekProviders.find((provider) => provider.id === selected)
  const deepSeekId = selectedProvider?.id

  useEffect(() => {
    let alive = true
    setError('')
    setDeepSeek(null)
    if (deepSeekId) {
      void window.margin.quota.deepSeek(deepSeekId).then((result) => {
        if (alive) setDeepSeek(result)
      }, (err: unknown) => {
        if (alive) setError(errorText(err))
      })
    }
    return () => { alive = false }
  }, [deepSeekId, reload])

  useEffect(() => {
    if (deepSeekId) return
    let alive = true
    setCodex(null)
    setCodexError('')
    void window.margin.quota.codex().then((result) => {
      if (!alive) return
      if (result.ok && result.data) setCodex(result.data)
      else setCodexError(result.error ?? '暂时无法读取 Codex 额度。')
    }, () => {
      if (alive) setCodexError('无法连接额度查询，请重试。')
    })
    return () => { alive = false }
  }, [deepSeekId, codexReload])

  return (
    <>
      <div className="workspace-panel-controls rail-inline-form">
        <select aria-label="查询额度的提供商" value={selectedProvider?.id ?? 'chatgpt'} onChange={(event) => {
          setDeepSeek(null)
          setError('')
          setSelected(event.target.value)
        }}>
          {deepSeekProviders.map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
          <option value="chatgpt">ChatGPT</option>
        </select>
        {selectedProvider && <button type="button" className="icon-button" title="刷新余额" aria-label="刷新余额"
          disabled={!deepSeek && !error} onClick={() => setReload(reload + 1)}><RefreshCw size={15} /></button>}
      </div>
      <div className="workspace-panel-scroll rail-quota-content">
        {selectedProvider ? (
          <>
            <dl className="rail-quota-details" aria-live="polite">
              <div><dt>账户余额</dt><dd>{deepSeek?.balances.length ? deepSeek.balances.map(({ currency, total }) =>
                <span key={currency}>{currency} {total}</span>) : deepSeek || error ? '不可用' : '查询中…'}</dd></div>
            </dl>
            {(error || deepSeek?.balanceError) && <p className="form-error" role="alert">{error || deepSeek?.balanceError}</p>}
            <DeepSeekUsage key={selectedProvider.id} providerId={selectedProvider.id} />
          </>
        ) : (
          <>
            <dl className="rail-quota-details" aria-live="polite">
              <QuotaRow label="5 小时剩余额度" value={codex?.fiveHours} />
              <QuotaRow label="1 周剩余额度" value={codex?.week} />
            </dl>
            <p className="rail-empty">从本机 Codex 登录账号读取，使用前请确认与 Margin 连接的是同一账号和工作区。</p>
            <button type="button" className="soft-button" onClick={() => setCodexReload(codexReload + 1)} disabled={!codex && !codexError}>
              <RefreshCw size={14} /> {!codex && !codexError ? '查询中…' : '刷新 Codex 额度'}
            </button>
            {codexError && <p className="form-error" role="alert">{codexError}</p>}
            {codex && !codex.fiveHours && !codex.week && <p className="rail-empty">当前计划未返回这两个额度窗口。</p>}
            <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">打开 ChatGPT 用量</a>
          </>
        )}
      </div>
    </>
  )
}

function QuotaRow({ label, value }: { label: string; value?: QuotaWindow | null }): React.JSX.Element {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value ? `${value.remaining.toLocaleString(undefined, { maximumFractionDigits: 1 })}%` : '—'}</dd>
      {value?.resetsAt && <small>重置于 {new Date(value.resetsAt).toLocaleString('zh-CN')}</small>}
    </div>
  )
}

function Devices({ settings, updateSettings }: WorkspacePanelProps): React.JSX.Element {
  const [state, setState] = useState<TabletState>()
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState('')
  const [reveal, setReveal] = useState(false)
  const [error, setError] = useState('')
  const tablet = window.margin.tablet
  const source = settings.autoScreenContext ? settings.screenDevice ?? 'desktop' : 'off'

  useEffect(() => {
    const off = tablet.onState((next) => {
      setState(next)
      if (!next.sharing) setPreview('')
    })
    void tablet.state().then(setState)
    return off
  }, [tablet])

  async function run(operation: () => Promise<unknown>): Promise<void> {
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (e) {
      setError(errorText(e).replace(/^.*Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="workspace-panel-scroll devices">
      <label>自动截图来源
        <select value={source} onChange={(e) => void updateSettings({
          autoScreenContext: e.target.value !== 'off',
          screenDevice: e.target.value === 'tablet' ? 'tablet' : 'desktop'
        })}>
          <option value="desktop">电脑屏幕</option>
          <option value="tablet">平板屏幕</option>
          <option value="off">关闭自动截图</option>
        </select>
      </label>
      <label>平板画质
        <select value={settings.tabletQuality ?? 1920} onChange={(e) => void updateSettings({ tabletQuality: Number(e.target.value) })}>
          <option value={1280}>极速 · 1280 px</option>
          <option value={1920}>均衡 · 1920 px</option>
          <option value={0}>高清 · 原始尺寸</option>
        </select>
      </label>
      <strong role="status">{state?.sharing ? '平板正在共享' : state?.connected ? '已连接，等待共享' : state?.active ? (state.syncDevices?.length?'同步已连接':'等待设备连接') : '平板未连接'}</strong>
      {!state?.active && <button className="soft-button" disabled={busy} onClick={() => void run(async () => {
        setState(await tablet.start())
        await updateSettings({ screenDevice: 'tablet', autoScreenContext: true })
      })}>连接平板并切换来源</button>}
      {!state?.active && <button className="soft-button" disabled={busy} onClick={() => void run(() => tablet.start())}>开启会话同步与接续</button>}
      {!!state?.syncDevices?.length && <div role="status">同步在线 · {state.syncDevices.join('、')}<br/>{state.syncStatus}</div>}
      {state?.active && <small>移动端「电脑」中可启用事件同步，首次连接请核对设备码。无需录屏。手动接续仍逐次确认。</small>}
      {state?.active && !state.connected && <>
        <label>电脑局域网地址
          <select disabled={busy} value={state.address} onChange={(e) => void run(() => tablet.start(e.target.value))}>
            {state.addresses.map((ip) => <option key={ip}>{ip}</option>)}
          </select>
        </label>
        {state.qr && (source === 'tablet' || reveal ? <img src={state.qr} alt="设备配对二维码" /> :
          <button className="soft-button" onClick={() => setReveal(true)}>显示配对二维码</button>)}
        <small>在同一网络用平板 Margin 的「电脑」扫码配对或重连。请勿分享配对码。</small>
      </>}
      {state?.sharing && <button className="soft-button" disabled={busy} onClick={() => void run(async () => setPreview(await tablet.preview()))}>预览平板画面</button>}
      {preview && <img src={preview} alt="平板画面" />}
      {state?.active && <button className="soft-button" disabled={busy} onClick={() => void run(() => tablet.stop(false))}>断开连接</button>}
      <button className="soft-button" disabled={busy} onClick={() => void run(() => tablet.stop(true))}>忘记配对</button>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  )
}
