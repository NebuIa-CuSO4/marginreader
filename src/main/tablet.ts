import type { SyncHub } from './syncHub'
import { createServer, type Server } from 'node:https'
import { randomBytes, X509Certificate } from 'node:crypto'
import { networkInterfaces } from 'node:os'
import { join } from 'node:path'
import { promises as fs } from 'node:fs'
import { generate } from 'selfsigned'
import QRCode from 'qrcode'
import { WebSocket, WebSocketServer } from 'ws'
import type { TabletState } from '../shared/api'

function addresses(): string[] {
  return Object.entries(networkInterfaces())
    .sort(([a], [b]) => Number(/^(WLAN|Wi-Fi|无线)/i.test(b)) - Number(/^(WLAN|Wi-Fi|无线)/i.test(a)))
    .flatMap(([, items]) => items ?? [])
    .filter((item) => item.family === 'IPv4' && !item.internal && !item.address.startsWith('169.254.'))
    .map((item) => item.address)
    .sort((a, b) => Number(/^198\.1[89]\./.test(a)) - Number(/^198\.1[89]\./.test(b)))
}

interface Pairing { cert: string; key: string; secret: string }
interface Vault { encryptString(value: string): Buffer; decryptString(value: Buffer): string }

export class TabletBridge {
  private server?: Server
  private socket?: WebSocket
  private sharing = false
  private address?: string
  private qr?: string
  private starting = false
  private heartbeat?: NodeJS.Timeout
  private pending = new Map<string, (image?: Buffer) => void>()
  private readonly file: string

  constructor(directory: string, private vault: Vault, private notify: (state: TabletState) => void, private transfer?: (request: unknown, valid: () => boolean) => Promise<unknown>, private sync?: SyncHub) {
    this.file = join(directory, 'tablet-pairing.bin')
  }

  state(): TabletState {
    return {
      ...this.sync?.state(),
      active: Boolean(this.server?.listening), connected: Boolean(this.socket), sharing: this.sharing,
      addresses: addresses(), address: this.address, qr: this.socket ? undefined : this.qr
    }
  }

  private async pairing(): Promise<Pairing> {
    try {
      return JSON.parse(this.vault.decryptString(await fs.readFile(this.file)))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('配对记录无法读取，请先忘记设备。')
    }
    const pems = await generate([{ name: 'commonName', value: 'Margin' }], {
      keySize: 2048, algorithm: 'sha256', notAfterDate: new Date(Date.now() + 5 * 365 * 86400000)
    })
    const pair = { cert: pems.cert, key: pems.private, secret: randomBytes(32).toString('hex') }
    await fs.writeFile(this.file + '.tmp', this.vault.encryptString(JSON.stringify(pair)))
    await fs.rename(this.file + '.tmp', this.file)
    return pair
  }

  async start(address = addresses()[0]): Promise<TabletState> {
    if (this.starting) throw new Error('设备连接正在启动。')
    if (!addresses().includes(address)) throw new Error('请先连接局域网。')
    if (this.server?.listening && this.address === address) return this.state()
    this.starting = true
    try {
      this.close()
      const pair = await this.pairing()
      const pin = new X509Certificate(pair.cert).fingerprint256.replaceAll(':', '')
      const qr = await QRCode.toDataURL(JSON.stringify({ host: address, pin, secret: pair.secret }), { width: 420, margin: 3 })
      let receiving = false
      const server = createServer({ cert: pair.cert, key: pair.key, handshakeTimeout: 5000 }, async (req, res) => {
        if (this.server !== server || !this.transfer || req.method !== 'POST' || req.url !== '/transfer' ||
            req.headers.origin || req.headers.authorization !== 'Bearer ' + pair.secret || receiving) {
          res.writeHead(403).end()
          return
        }
        receiving = true
        const deadline = Date.now() + 55000
        const valid = () => this.server === server && !res.destroyed && Date.now() < deadline
        try {
          const chunks: Buffer[] = []
          let size = 0
          req.setTimeout(15000, () => req.destroy())
          for await (const chunk of req) {
            size += chunk.length
            if (size > 4000000) throw new Error('transfer size')
            chunks.push(chunk)
          }
          req.setTimeout(0)
          const result = await this.transfer(JSON.parse(Buffer.concat(chunks).toString('utf8')), valid)
          if (!valid()) throw new Error('expired')
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(result))
        } catch {
          res.writeHead(400).end()
        } finally { receiving = false }
      })
      this.server = server
      const peers = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 * 1024, perMessageDeflate: false })
      server.on('upgrade', (req, socket, head) => {
        if (this.server !== server || (req.url !== '/screen' && !(this.sync && req.url === '/sync')) || req.headers.origin ||
            req.headers.authorization !== 'Bearer ' + pair.secret) return socket.destroy()
        peers.handleUpgrade(req, socket, head, (ws) => {
          if(req.url==='/sync')this.sync!.attach(ws,String(req.headers['x-margin-device']??''))
          else this.attach(ws)
        })
      })
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(38761, address, () => {
          server.removeListener('error', reject)
          server.on('error', () => { if (this.server === server) this.close() })
          resolve()
        })
      })
      this.address = address
      this.qr = qr
      this.notify(this.state())
      return this.state()
    } catch (error) {
      this.close()
      throw error
    } finally {
      this.starting = false
    }
  }

  private detach(): void {
    clearInterval(this.heartbeat)
    const socket = this.socket
    if (socket?.readyState === WebSocket.OPEN) socket.close(1000, 'stop')
    else socket?.terminate()
    this.socket = undefined
    this.sharing = false
    for (const finish of this.pending.values()) finish()
  }

  private attach(ws: WebSocket): void {
    if (this.socket?.readyState === WebSocket.OPEN) {
      ws.on('error', () => ws.terminate())
      ws.close(1000, 'busy')
      return
    }
    this.detach()
    this.socket = ws
    let alive = true
    ws.on('pong', () => { alive = true })
    this.heartbeat = setInterval(() => {
      if (!alive) return ws.terminate()
      alive = false
      ws.ping()
    }, 8000)
    ws.on('error', () => ws.terminate())
    ws.on('close', () => {
      if (this.socket !== ws) return
      this.detach()
      this.notify(this.state())
    })
    ws.on('message', (data, binary) => {
      if (this.socket !== ws || !Buffer.isBuffer(data)) return
      if (!binary) {
        this.sharing = data.toString() === 'ready'
        if (!this.sharing) for (const finish of this.pending.values()) finish()
        this.notify(this.state())
        return
      }
      const id = data.subarray(0, 16).toString('ascii')
      const image = data.subarray(16)
      this.pending.get(id)?.(image[0] === 255 && image[1] === 216 ? image : undefined)
    })
    this.notify(this.state())
  }

  async capture(quality = 1920, signal?: AbortSignal): Promise<string> {
    const socket = this.socket
    if (!this.sharing || socket?.readyState !== WebSocket.OPEN) throw new Error('请先连接平板并开启屏幕共享，或切换截图来源。')
    if (signal?.aborted) throw new Error('已停止获取平板画面。')
    const id = randomBytes(8).toString('hex')
    const size = [1280, 1920, 0].includes(quality) ? quality : 1920
    return new Promise((resolve, reject) => {
      const cancel = () => finish()
      const timer = setTimeout(cancel, 3000)
      const finish = (image?: Buffer) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', cancel)
        this.pending.delete(id)
        if (image) resolve('data:image/jpeg;base64,' + image.toString('base64'))
        else reject(new Error(signal?.aborted ? '已取消' : '未取得平板画面，请检查共享状态后重试。'))
      }
      this.pending.set(id, finish)
      signal?.addEventListener('abort', cancel, { once: true })
      socket.send(id + ':' + size, (error) => { if (error) finish() })
    })
  }

  close(): void {
    this.sync?.close()
    this.detach()
    this.server?.close()
    this.server = undefined
    this.address = this.qr = undefined
    this.notify(this.state())
  }

  async stop(forget: boolean): Promise<void> {
    if (this.starting) throw new Error('请等待连接启动完成。')
    this.close()
    this.sync?.stop(forget)
    if (forget) await fs.rm(this.file, { force: true })
  }
}
