import { askNote, prepareHistory, instructions, type Memory, type Prefs } from '../../src/shared/reading'
import type { Attachment } from '../../src/shared/api'
import type { Turn } from '../../src/shared/handoff'
export type Room = { id: string; type: 'room'; title: string; updated: number }
export type Message = Turn & {
  cycle?: import('../../src/shared/contextBudget').Cycle
  memory?: Memory
  id: string
  type: 'turn'
  room: string
  order: number
  reason?: string
}
export type Entry = {
  id: string
  type: 'note' | 'todo' | 'word'
  text: string
  done?: boolean
  room: string
}
export type Profile = {
  id: string
  type: 'profile'
  name: string
  url: string
  model: string
  models: string[]
  vision: boolean
}
export type Choice = { id: 'choice'; type: 'choice'; profile: string; room: string }
export type Item =
  | { type: 'reading'; id: 'reading'; prefs: Prefs }
  | Room
  | Message
  | Entry
  | Profile
  | Choice
  | { type: 'excluded'; id: string }
export type Screen = {
  bubble?: boolean
  active: boolean
  ready: boolean
  local: boolean
  split: boolean
  host: string
}
export const deep = 'https://api.deepseek.com'
export const defaults: Profile[] = [
  {
    type: 'profile',
    id: 'chatgpt',
    name: 'ChatGPT',
    url: 'chatgpt://subscription',
    model: '',
    models: [],
    vision: true,
  },
  {
    type: 'profile',
    id: 'deepseek',
    name: 'DeepSeek',
    url: deep,
    model: 'deepseek-flash',
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    vision: true,
  },
  {
    type: 'profile',
    id: 'openai',
    name: 'OpenAI API',
    url: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    models: ['gpt-4o-mini'],
    vision: true,
  },
  { type: 'profile', id: 'custom', name: '自定义', url: '', model: '', models: [], vision: false },
]
export function uuid() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  return Array.from(
    bytes,
    (b, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + b.toString(16).padStart(2, '0'),
  ).join('')
}
type Delta = (text: string, reason: string) => void
declare global {
  interface Window {
    Reader: {
      opened?: () => void
      take?: () => string | null
      call: (id: number, op: string, json: string) => void
    }
    updateNotice?: (s: string) => void
    onSync?: (frame: string) => void
    drain: () => void
    receive: (id: number, value: any, error?: string) => void
    dismissPanel: () => boolean
    onSnap?: (url: string, error?: string) => void
  }
}
let serial = 1
const pending = new Map<number, { ok: (v: any) => void; fail: (e: Error) => void; delta?: Delta }>()
// A delayed or missed WebView wake-up must not strand a completed native request.
window.drain = () => {
  if (!window.Reader?.take) return
  for (let i = 0; i < 80; i++) {
    const response = window.Reader.take()
    if (!response) return
    const [id, value, error] = JSON.parse(response)
    window.receive(id, value, error)
  }
  setTimeout(window.drain, 0)
}
setInterval(() => {
  if (pending.size) window.drain()
}, 300)
window.receive = (id, v, error) => {
  if (id === -4) {
    window.updateNotice?.(v)
    return
  }
  if (id === -3) {
    window.onSync?.(v)
    return
  }
  if (id === -2) {
    window.onSnap?.(v, error)
    return
  }
  if (id === -1) {
    pending.get(v[0])?.delta?.(v[1], v[2])
    return
  }
  const request = pending.get(id)
  pending.delete(id)
  if (error) request?.fail(new Error(error))
  else request?.ok(v)
}
export function call<T = void>(op: string, data: object = {}, delta?: Delta): Promise<T> {
  return new Promise((ok, fail) => {
    const id = serial++
    const timeout = setTimeout(
      () => {
        if (pending.delete(id)) fail(new Error('等待平板响应超时，请重试'))
      },
      op === 'list'
        ? 9500
        : op === 'status'
          ? 5000
          : op === 'chat'
            ? 900000
            : op === 'login'
              ? 240000
              : 125000,
    )
    pending.set(id, {
      ok: (value) => {
        clearTimeout(timeout)
        ok(value)
      },
      fail: (reason) => {
        clearTimeout(timeout)
        fail(reason)
      },
      delta,
    })
    try {
      window.Reader.call(id, op, JSON.stringify(data))
    } catch (e) {
      clearTimeout(timeout)
      pending.delete(id)
      fail(e)
    }
  })
}
export function request(
  profile: Profile,
  history: Message[],
  question: string,
  files: Attachment[],
  search: boolean,
  prefs: Prefs,
) {
  const images = files.filter((f) => f.kind === 'image')
  const code = files
    .map((f) => (f.kind === 'code' ? '【代码文件 ' + f.name + '】\n' + f.text + '\n【文件结束】' : ''))
    .filter(Boolean)
    .join('\n\n')
  if (code.length > 48000 || question.length + code.length > 68000) throw Error('问题或代码过长，请拆分发送')
  if (images.length && !profile.vision) throw Error('当前模型只接收文字，请切换支持图片的模型')
  if (images.reduce((n, f) => n + f.dataUrl.length, 0) > 24000000) throw Error('图片合计过大')
  const summarize = !!images.length && prefs.mode !== 'private'
  const text = [question, code].filter(Boolean).join('\n\n') + (summarize ? askNote : '')
  const cloud =
    prefs.mode === 'continuous' &&
    profile.url === deep &&
    profile.model === 'deepseek-flash' &&
    profile.vision
  const scope = profile.id + '|' + profile.url
  const { messages: context, cycle } = prepareHistory(
    history,
    text,
    prefs,
    scope,
    cloud,
    profile.url === deep ? profile.model : '',
  )
  const reading = { cycle, text, scope, summarize, code: !!code }
  const content = images.length
    ? [{ type: 'text', text }, ...images.map((f) => ({ type: 'image_url', image_url: { url: f.dataUrl } }))]
    : text
  if (profile.id === 'chatgpt') {
    const current =
      typeof content === 'string'
        ? content
        : [
            { type: 'input_text', text },
            ...images.map((f) => ({ type: 'input_image', image_url: f.dataUrl, detail: 'auto' })),
          ]
    return {
      reading,
      url: 'chatgpt://subscription',
      body: {
        model: profile.model,
        stream: true,
        store: false,
        instructions: instructions,
        input: [...context, { role: 'user', content: current }],
        ...(search ? { tools: [{ type: 'web_search' }], tool_choice: { type: 'web_search' } } : {}),
      },
    }
  }
  return {
    reading,
    upload: cloud && images.length > 0,
    url: profile.url,
    body: {
      model: profile.model,
      stream: true,
      messages: [
        {
          role: 'system',
          content: instructions,
        },
        ...context,
        { role: 'user', content },
      ],
      ...(search && profile.url === deep ? { tools: [{ type: 'deepseek_web_search' }] } : {}),
    },
  }
}
