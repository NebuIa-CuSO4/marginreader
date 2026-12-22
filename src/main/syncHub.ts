import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import { SyncPeer, type Frame, type SyncStore } from '../shared/sync'

export class SyncHub {
  private path: string
  private trusted = new Map<string, string>()
  private peers = new Map<string, WebSocket>()
  private pending = new Set<WebSocket>()
  private status = ''
  private paused = false
  private queue = Promise.resolve()
  constructor(
    dir: string,
    private store: SyncStore,
    private approve: (name: string) => Promise<boolean>,
    private notify: () => void,
  ) {
    this.path = join(dir, 'sync-devices.json')
    if (existsSync(this.path))
      try {
        const data = JSON.parse(readFileSync(this.path, 'utf8'))
        this.trusted = new Map(data.devices)
        this.paused = data.paused
      } catch {
        this.trusted.clear()
      }
  }
  resume() {
    return !this.paused && this.trusted.size > 0
  }
  persist(paused = false) {
    this.paused = paused
    writeFileSync(this.path, JSON.stringify({ devices: [...this.trusted], paused }))
  }
  state() {
    return {
      syncDevices: [...this.peers.keys()].map((key) => this.trusted.get(key)!),
      syncStatus: this.status,
    }
  }
  request(id?: string, except?: WebSocket) {
    for (const ws of this.peers.values())
      if (ws !== except && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ op: 'scan', id }))
  }
  attach(ws: WebSocket, credential: string) {
    ws.on('error', () => ws.terminate())
    if (!/^[a-f0-9]{64}$/.test(credential)) {
      ws.close(1008)
      return
    }
    const key = createHash('sha256').update(credential).digest('hex')
    const label = key.slice(0, 8).toUpperCase()
    this.pending.add(ws)
    let active = false
    const peer = new SyncPeer(
      {
        ...this.store,
        apply: async (next, prev, common) => {
          if (ws.readyState !== WebSocket.OPEN || this.peers.get(key) !== ws) return
          await this.store.apply(next, prev, common)
          this.request(next.id, ws)
        },
      },
      (frame) => {
        if (ws.readyState !== WebSocket.OPEN) return
        const json = JSON.stringify(frame)
        if (Buffer.byteLength(json) > 8 * 1024 * 1024) throw Error('会话过大')
        ws.send(json)
      },
    )
    ws.on('close', () => {
      this.pending.delete(ws)
      if (this.peers.get(key) === ws) {
        this.peers.delete(key)
        this.notify()
      }
    })
    ws.on('message', (data, binary) => {
      if (!active || binary) return
      this.queue = this.queue
        .then(async () => {
          if (this.peers.get(key) !== ws) return
          const frame = JSON.parse(data.toString()) as Frame
          await peer.receive(frame)
          if (frame.op === 'ok' || frame.op === 'patch') {
            this.status = '最近通信 ' + new Date().toLocaleTimeString()
            this.notify()
          }
        })
        .catch(() => {
          this.status = '有会话未同步，请稍后手动同步'
          this.notify()
        })
    })
    void (async () => {
      if (!this.trusted.has(key) && !(await this.approve(label))) {
        ws.close(4003, 'denied')
        return
      }
      if (!this.pending.delete(ws) || ws.readyState !== WebSocket.OPEN) return
      this.trusted.set(key, label)
      this.persist()
      this.peers.get(key)?.close(1000)
      this.peers.set(key, ws)
      active = true
      this.status = '已连接'
      ws.send(JSON.stringify({ op: 'ready' }))
      ws.send(JSON.stringify({ op: 'scan' }))
      this.notify()
    })().catch(() => ws.close(1011))
  }
  close() {
    for (const ws of [...this.peers.values(), ...this.pending]) ws.close(1000)
    this.peers.clear()
    this.pending.clear()
    this.status = ''
  }
  stop(forget: boolean) {
    if (forget) {
      this.trusted.clear()
      rmSync(this.path, { force: true })
    } else this.persist(true)
  }
}
