import { BrowserWindow, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { DeepSeekUsageError, deepSeekPlatform } from './deepSeekUsage'

function isPlatform(url: string): boolean {
  return URL.canParse(url) && new URL(url).origin === deepSeekPlatform
}

export async function signInDeepSeek(parent: BrowserWindow | null): Promise<string | null> {
  const browserSession = session.fromPartition(`deepseek-login-${randomUUID()}`)
  browserSession.setPermissionCheckHandler(() => false)
  browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  const win = new BrowserWindow({
    title: 'DeepSeek 开放平台登录',
    width: 850,
    height: 750,
    parent: parent ?? undefined,
    modal: Boolean(parent),
    autoHideMenuBar: true,
    webPreferences: {
      session: browserSession,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      devTools: false
    }
  })
  const contents = win.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('will-navigate', (event, url) => {
    if (!isPlatform(url)) event.preventDefault()
  })
  contents.on('will-redirect', (event, url, _isInPlace, isMainFrame) => {
    if (isMainFrame && !isPlatform(url)) event.preventDefault()
  })

  let checking = false
  let poll: ReturnType<typeof setInterval> | undefined
  try {
    return await new Promise<string | null>((resolve, reject) => {
      win.once('closed', () => resolve(null))
      contents.on('did-navigate', (_event, _url, status) => {
        if (status >= 400) reject(new DeepSeekUsageError(`DeepSeek 登录页暂时不可用（HTTP ${status}）。`))
      })
      poll = setInterval(async () => {
        if (checking || win.isDestroyed() || contents.isLoadingMainFrame() || !isPlatform(contents.getURL())) return
        checking = true
        try {
          const token: unknown = await contents.executeJavaScriptInIsolatedWorld(1001, [{
            code: `(() => {
              if (location.origin !== ${JSON.stringify(deepSeekPlatform)}) return null
              const record = JSON.parse(localStorage.getItem('userToken') || 'null')
              return typeof record?.value === 'string' ? record.value : null
            })()`
          }])
          if (!win.isDestroyed() && isPlatform(contents.getURL()) &&
              typeof token === 'string' && /^[!-~]{1,8192}$/.test(token)) resolve(token)
        } catch {
          // Navigation can interrupt the check while the user signs in.
        } finally {
          checking = false
        }
      }, 500)
      void win.loadURL(`${deepSeekPlatform}/sign_in`).catch(() => {
        if (!win.isDestroyed()) reject(new DeepSeekUsageError('无法打开 DeepSeek 登录页，请检查网络后重试。'))
      })
    })
  } finally {
    clearInterval(poll)
    if (!win.isDestroyed()) win.destroy()
    void browserSession.clearStorageData().catch(() => undefined)
  }
}
