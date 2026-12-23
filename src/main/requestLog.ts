import { instructions, prepareHistory, type Prefs, type Memory } from '../shared/reading'
import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { ChatMessage, ChatRequestLog, RequestPart } from '../shared/types'
import type { ApiMessage } from './apiClient'

export const MAX_MESSAGE_CHARS = 70_000
export const MAX_CONTEXT_MESSAGES = 60

export interface BuiltRequest {
  messages: ApiMessage[]
  apiText: string
  imageOmitted: boolean
  ocrApplied: boolean
  screenContextApplied: boolean
}

export function systemPrompt(projectTitle: string): string {
  return instructions
}

type Past = ChatMessage & { memory?: Memory; cycle?: import('../shared/contextBudget').Cycle }
type Options = { prefs: Prefs; scope: string; cloud: boolean; official?: boolean }

function buildRequestMessages(
  projectTitle: string,
  history: Past[],
  userText: string,
  images: string[],
  options: Options,
  model: string,
) {
  const turns = []
  for (let i = 0; i + 1 < history.length; i += 2) {
    turns.push({
      question: history[i].content,
      answer: history[i + 1].content,
      memory: history[i].memory,
      cycle: history[i].cycle,
    })
  }
  const { messages, cycle } = prepareHistory(
    turns,
    userText,
    options.prefs,
    options.scope,
    options.cloud,
    options.official ? model : '',
  )
  const result: ApiMessage[] = [{ role: 'system', content: systemPrompt(projectTitle) }, ...messages]
  result.push({
    role: 'user',
    content: images.length
      ? [
          { type: 'text', text: userText },
          ...images.map((url) => ({ type: 'image_url' as const, image_url: { url } })),
        ]
      : userText,
  })
  return { messages: result, cycle }
}

export function describeRequest(messages: ApiMessage[]): ChatRequestLog['request'] {
  return messages.map((message) => {
    if (typeof message.content === 'string') {
      return { role: message.role, text: message.content }
    }
    return {
      role: message.role,
      parts: message.content.map((part): RequestPart =>
        part.type === 'text'
          ? { type: 'text', text: part.text }
          : part.type === 'file'
            ? { type: 'text', text: '[临时图片]' }
            : {
                type: 'image_url',
                imageUrl: part.image_url.url.startsWith('data:') ? '' : part.image_url.url,
                description: part.image_url.url.startsWith('data:')
                  ? describeImage(part.image_url.url)
                  : part.image_url.url,
              },
      ),
    }
  })
}

export function describeImage(dataUrl: string): string {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/)
  if (!match) return '非 data URL'
  const bytes = Math.round((match[2].length * 3) / 4)
  return `${match[1]}，约 ${(bytes / 1024).toFixed(0)} KB`
}

export async function writeRequestLog(
  logDir: string,
  log: Omit<ChatRequestLog, 'images'> & { images: string[] },
): Promise<ChatRequestLog> {
  await fs.mkdir(logDir, { recursive: true })
  let images = log.images
  if (images.length > 0) {
    const fileNames = await Promise.all(
      [...new Set(log.images)].map(async (dataUrl, index) => {
        const match = dataUrl.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,([\s\S]+)$/)
        if (!match) return ''
        const ext = match[1].includes('png') ? 'png' : match[1].split('+')[0]
        const file = `${log.requestId}-${index + 1}.${ext}`
        await fs.writeFile(path.join(logDir, file), Buffer.from(match[2], 'base64'))
        return file
      }),
    )
    images = fileNames.filter((file) => file !== '')
  }
  const record = { ...log, images }
  await saveRequestRecord(logDir, record)
  return record
}

export async function saveRequestRecord(logDir: string, record: ChatRequestLog): Promise<void> {
  await fs.mkdir(logDir, { recursive: true })
  const file = path.join(logDir, record.requestId + '.json')
  const temporary = file + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(temporary, JSON.stringify(record, null, 2), 'utf8')
    await fs.rename(temporary, file)
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => undefined)
  }
}

export async function readRequestLogs(
  logDir: string,
  limit = 50,
  since?: number,
  before?: number,
): Promise<ChatRequestLog[]> {
  let entries: string[]
  try {
    entries = await fs.readdir(logDir)
  } catch {
    return []
  }
  const earliestDate = since === undefined ? '' : new Date(since).toISOString().slice(0, 10)
  const lastDate = before === undefined ? '9999' : new Date(before - 1).toISOString().slice(0, 10)
  const files = entries
    .filter((entry) => {
      const date = entry.slice(0, 10)
      return entry.endsWith('.json') && date >= earliestDate && date <= lastDate
    })
    .sort()
    .reverse()
    .slice(0, limit)
  const logs: ChatRequestLog[] = []
  for (const file of files) {
    try {
      const raw = await fs.readFile(path.join(logDir, file), 'utf8')
      const log = JSON.parse(raw) as ChatRequestLog
      if (
        (since === undefined || log.createdAt >= since) &&
        (before === undefined || log.createdAt < before)
      ) {
        logs.push(log)
      }
    } catch {
      // ignore corrupt entries
    }
  }
  return logs
}

export function newRequestId(): string {
  return `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`
}

export function buildRequest(
  projectId: string,
  assistantId: string,
  requestId: string,
  projectTitle: string,
  history: Past[],
  text: string,
  displayText: string,
  images: string[],
  screenContextApplied: boolean,
  ocrText: string,
  provider: { id: string; name: string; supportsVision: boolean },
  model: string,
  options: Options,
): { built: BuiltRequest; log: Omit<ChatRequestLog, 'images'> & { images: string[] } } {
  let apiText = text
  let outgoing = images
  let imageOmitted = false
  let ocrApplied = false
  if (!provider.supportsVision) {
    if (ocrText.trim()) {
      const label = screenContextApplied ? '屏幕上下文｜自动读取' : '截图文字'
      apiText = `${apiText}\n\n【${label}】\n${ocrText.trim()}`
      ocrApplied = true
    }
    imageOmitted = images.length > 0 && !ocrApplied
    outgoing = []
  }
  const { messages, cycle } = buildRequestMessages(projectTitle, history, apiText, outgoing, options, model)
  const normal = new Set(history.map((m) => m.content))
  const safe = messages.map((m, i) =>
    i === 0 || i === messages.length - 1 || (typeof m.content === 'string' && normal.has(m.content))
      ? m
      : { role: m.role, content: '[上下文摘录或附件记忆已隐藏]' },
  )
  const log = {
    requestId,
    projectId,
    assistantId,
    createdAt: Date.now(),
    provider: provider.name,
    providerId: provider.id,
    model,
    supportsVision: provider.supportsVision,
    displayText,
    apiText,
    screenContextApplied,
    imageAttached: outgoing.length > 0,
    imageOmitted,
    ocrApplied,
    trim: {
      historyCount: history.length,
      sentMessageCount: messages.length,
      cycle,
      charLimit: cycle ? 0 : MAX_MESSAGE_CHARS,
      messageLimit: cycle ? 0 : MAX_CONTEXT_MESSAGES,
    },
    request: describeRequest(safe),
    images,
  }
  return {
    built: {
      messages,
      apiText,
      imageOmitted,
      ocrApplied,
      screenContextApplied,
    },
    log,
  }
}
