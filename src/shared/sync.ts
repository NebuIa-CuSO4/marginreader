import type { Cycle } from './contextBudget'
import type { Handoff, Turn } from './handoff'

// Only complete text pairs cross this boundary. Never spread a database record into a frame.
export interface Snapshot extends Handoff {
  turns: (Turn & { cycle?: Cycle })[]
  updated: number
}
export interface Summary {
  id: string
  updated: number
  hash: string
  count: number
}
export interface Patch extends Summary {
  title: string
  base: string
  window?: { start: number; limit: number }
  turns: Turn[]
}
export type Frame =
  | { op: 'scan'; id?: string }
  | { op: 'index'; entries: Summary[]; id?: string }
  | { op: 'get'; id: string; base?: Summary }
  | { op: 'patch'; patch: Patch }
  | { op: 'ok' }

export function validId(id: string) {
  return (
    typeof id === 'string' &&
    /^(english-reading|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.test(id)
  )
}

function clean({ question, answer, model }: Turn): Turn {
  if (
    typeof question !== 'string' ||
    typeof answer !== 'string' ||
    typeof model !== 'string' ||
    !question.trim() ||
    !answer.trim() ||
    model.length > 256 ||
    question.length + answer.length > 300000
  )
    throw Error('问答内容无效或过长')
  return { question, answer, model }
}
export async function summary(s: Snapshot, count = s.turns.length): Promise<Summary> {
  const content = JSON.stringify([s.title, s.turns.slice(0, count).map(clean)])
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content))
  const hash = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
  return { id: s.id, updated: s.updated, hash, count }
}
export function compare(a: Summary, b: Summary) {
  return a.updated - b.updated || a.count - b.count || (a.hash > b.hash ? 1 : a.hash < b.hash ? -1 : 0)
}
export async function delta(s: Snapshot, other?: Summary): Promise<Patch> {
  // Optional window hint is not part of the text digest, keeping older peers compatible.
  const cycle = s.turns[s.turns.length - 1]?.cycle
  const match = other && other.count <= s.turns.length && (await summary(s, other.count)).hash === other.hash
  return {
    ...(await summary(s)),
    ...(cycle && cycle.count === s.turns.length - 1
      ? { window: { start: cycle.start, limit: cycle.limit } }
      : {}),
    title: s.title,
    base: match ? other.hash : '',
    turns: s.turns.slice(match ? other.count : 0).map(clean),
  }
}

export interface SyncStore {
  ids(): string[]
  read(id: string): Snapshot | undefined
  excluded(id: string): boolean
  apply(next: Snapshot, previous: Snapshot | undefined, common: number): Promise<void>
}

// Each connection is serialized. Optimistic re-check after hashing protects local edits.
export class SyncPeer {
  constructor(
    private store: SyncStore,
    private send: (frame: Frame) => void,
  ) {}
  async index(id?: string) {
    const entries: Summary[] = []
    for (const key of id ? [id] : this.store.ids()) {
      if (!validId(key) || this.store.excluded(key)) continue
      const current = this.store.read(key)
      if (current?.turns.length) entries.push(await summary(current))
    }
    this.send({ op: 'index', id, entries })
  }
  async receive(frame: Frame) {
    const db = this.store
    if (frame.op === 'ok') return
    if (frame.op === 'scan') return this.index(frame.id)
    if (frame.op === 'index') {
      const seen = new Set<string>()
      for (const remote of frame.entries) {
        if (!validId(remote.id) || db.excluded(remote.id)) continue
        seen.add(remote.id)
        const local = db.read(remote.id)
        const head = local && (await summary(local))
        if (!head || compare(head, remote) < 0) this.send({ op: 'get', id: remote.id, base: head })
        else if (local && compare(head, remote) > 0)
          this.send({ op: 'patch', patch: await delta(local, remote) })
      }
      for (const key of frame.id ? [frame.id] : db.ids()) {
        if (!validId(key) || seen.has(key) || db.excluded(key)) continue
        const local = db.read(key)
        if (local?.turns.length) this.send({ op: 'patch', patch: await delta(local) })
      }
      this.send({ op: 'ok' })
      return
    }
    if (frame.op === 'get') {
      if (!validId(frame.id) || db.excluded(frame.id)) return
      const local = db.read(frame.id)
      if (local) this.send({ op: 'patch', patch: await delta(local, frame.base) })
      return
    }
    if (frame.op !== 'patch') throw Error('未知同步事件')
    const p = frame.patch
    if (!validId(p.id) || db.excluded(p.id)) return
    if (
      typeof p.title !== 'string' ||
      !p.title.trim() ||
      p.title.length > 300 ||
      !Number.isSafeInteger(p.updated) ||
      p.updated < 0 ||
      p.updated > Date.now() + 86400000
    )
      throw Error('会话时间或标题异常')
    const local = db.read(p.id)
    const head = local && (await summary(local))
    if (head && compare(head, p) >= 0) {
      if (compare(head, p) > 0) await this.index(p.id)
      return
    }
    if (p.base && p.base !== head?.hash) {
      this.send({ op: 'get', id: p.id })
      return
    }
    const turns: Snapshot['turns'] = [...(p.base ? local!.turns : []), ...p.turns.map(clean)]
    const next = { id: p.id, updated: p.updated, title: p.title, turns }
    if (!turns.length || turns.length !== p.count || (await summary(next)).hash !== p.hash)
      throw Error('同步内容不完整')
    const w = p.window
    if (
      w &&
      p.turns.length &&
      Number.isSafeInteger(w.start) &&
      w.start >= 0 &&
      w.start < turns.length &&
      Number.isSafeInteger(w.limit) &&
      w.limit >= 30000 &&
      w.limit <= 120000
    ) {
      const last = turns[turns.length - 1]
      last.cycle = {
        model: last.model,
        count: turns.length - 1,
        start: w.start,
        limit: w.limit,
        tokens: 0,
        compacted: false,
      }
    }
    const latest = db.read(p.id)
    if (
      db.excluded(p.id) ||
      latest?.updated !== local?.updated ||
      latest?.turns.length !== local?.turns.length
    ) {
      await this.index(p.id)
      return
    }
    let common = 0
    while (
      local &&
      common < turns.length &&
      common < local.turns.length &&
      JSON.stringify(clean(local.turns[common])) === JSON.stringify(clean(turns[common]))
    )
      common++
    await db.apply(next, local, common)
    this.send({ op: 'ok' })
  }
}
