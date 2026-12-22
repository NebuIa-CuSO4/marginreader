import { app, net, ipcMain } from 'electron'
import { spawn } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { join } from 'node:path'
import { promises as fs, createWriteStream, createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { releaseKey } from '../shared/releaseKey'

const releases = 'https://github.com/NebuIa-CuSO4/marginreader/releases/'
export function readManifest(raw: string, current: string) {
  const { payload, signature } = JSON.parse(raw)
  const bytes = Buffer.from(payload, 'base64')
  const key = createPublicKey({ key: Buffer.from(releaseKey, 'base64'), format: 'der', type: 'spki' })
  if (!verify('sha256', bytes, key, Buffer.from(signature, 'base64'))) throw Error('签名验证失败')
  const data = JSON.parse(bytes.toString('utf8'))
  const version: string = data.version
  if (!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version)) throw Error('版本号无效')
  const parts = current.split('.').map(Number)
  if (
    (version
      .split('.')
      .map((s, i) => Number(s) - parts[i])
      .find((x) => x !== 0) ?? 0) <= 0
  )
    return null
  const name = 'Margin-' + version + '-Setup.exe'
  const { sha256, size } = data[name]
  if (!/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(size) || size < 1 || size > 512 * 1024 * 1024)
    throw Error('安装包信息无效')
  return { version, name, sha256: String(sha256), size: Number(size) }
}

export function startUpdates(
  enabled: () => boolean,
  busy: () => boolean,
  notify: (message: string) => void,
) {
  const dir = join(app.getPath('userData'), 'updates')
  let ready: { path: string; hash: string } | undefined
  let checking = false,
    installing = false,
    status = '尚未检查'
  function state() {
    return { status, ready: !!ready, checking, version: app.getVersion() }
  }
  async function valid(path: string, hash: string) {
    const digest = createHash('sha256')
    for await (const part of createReadStream(path)) digest.update(part)
    return digest.digest('hex') === hash
  }
  async function check(manual: boolean) {
    if (checking || (!manual && !enabled())) return state()
    checking = true
    status = '检查中…'
    try {
      const response = await net.fetch(releases + 'latest/download/margin-update.json', {
        signal: AbortSignal.timeout(18000),
      })
      if (!response.ok) throw Error()
      const info = readManifest(await response.text(), app.getVersion())
      if (!info) {
        status = '已是最新版本'
        ready = undefined
        return state()
      }
      status = '正在下载 ' + info.version
      await fs.mkdir(dir, { recursive: true })
      const file = join(dir, info.name)
      if (!(await valid(file, info.sha256).catch(() => false))) {
        const download = await net.fetch(releases + 'download/v' + info.version + '/' + info.name, {
          signal: AbortSignal.timeout(900000),
        })
        if (!download.ok || !download.body) throw Error()
        const temp = file + '.part'
        try {
          const body = download.body
          await pipeline(
            (async function* () {
              const reader = body.getReader()
              let size = 0
              for (;;) {
                const { done, value } = await reader.read()
                if (done) break
                size += value.length
                if (size > info.size) throw Error()
                yield value
              }
              if (size !== info.size) throw Error()
            })(),
            createWriteStream(temp),
          )
          if (!(await valid(temp, info.sha256))) throw Error()
          await fs.rename(temp, file)
        } finally {
          await fs.rm(temp, { force: true }).catch(() => {})
        }
      }
      ready = { path: file, hash: info.sha256 }
      status = info.version + ' 已校验，退出时安装'
      notify(status)
    } catch {
      status = '未取得可信更新，请稍后重试或检查 GitHub 连接'
    } finally {
      checking = false
    }
    return state()
  }
  async function install(restart = false) {
    if (!ready || installing || busy() || !app.isPackaged) return false
    installing = true
    const target = ready
    try {
      if (!(await valid(target.path, target.hash)) || busy()) return false
      const child = spawn(target.path, ['/S', '--updated', ...(restart ? ['--force-run'] : [])], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      })
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
      child.unref()
      ready = undefined
      return true
    } catch {
      return false
    } finally {
      installing = false
    }
  }
  ipcMain.handle('update:action', async (_e, action: string) => {
    if (action === 'check') await check(true)
    if (action === 'install') {
      if (await install(true)) app.quit()
      else status = '请结束当前请求后重试，或重新检查更新'
    }
    return state()
  })
  if (!app.isPackaged) return
  void fs
    .readdir(dir)
    .then((files) =>
      Promise.all(
        files
          .filter((f) => /^Margin-\d+\.\d+\.\d+-Setup\.exe(\.part)?$/.test(f))
          .map((f) => fs.rm(join(dir, f), { force: true })),
      ),
    )
    .catch(() => {})
  setTimeout(() => void check(false), 15000).unref()
  setInterval(() => void check(false), 6 * 3600_000).unref()
  app.prependListener('before-quit', (event: Electron.Event) => {
    if (!ready || !enabled() || busy()) return
    event.preventDefault()
    if (!installing)
      void install().finally(() => {
        ready = undefined
        app.quit()
      })
  })
}
