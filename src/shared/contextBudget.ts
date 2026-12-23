// DeepSeek official input miss/hit price ratios. Peak and off-peak ratios agree.
// https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
export function priceRatio(model: string) {
  if (model === 'deepseek-flash') return 50
  if (model === 'deepseek-v4-pro') return 30
  return 0
}
const retained = 20000
export interface Cycle {
  model: string
  count: number
  start: number
  limit: number
  tokens: number
  compacted: boolean
  // Only collect a hit sample for comparable requests within the same cycle.
  miss?: boolean
}
export function estimate(text: string) {
  let units = 0
  for (const ch of text) {
    const n = ch.codePointAt(0)!
    units += n < 128 ? 3 : n >= 0x4e00 && n <= 0x9fff ? 6 : n > 0xffff ? 30 : 10
  }
  return Math.ceil(units / 10)
}

export function optimalLimit(ratio: number, growth: number, risk: number) {
  // Minimize expected cost per round: H*(R-e)/n + e*g*(n-1)/2, e=1+p*(R-1).
  const effective = 1 + risk * (ratio - 1)
  const limit = retained + Math.sqrt(2 * retained * growth * (ratio / effective - 1))
  return Math.max(30000, Math.min(120000, Math.round(limit / 1000) * 1000))
}

export function sample(cycle: Cycle | undefined, prompt?: number, hit?: number): Cycle | undefined {
  if (
    !cycle ||
    cycle.compacted ||
    cycle.tokens < 8000 ||
    !prompt ||
    hit == null ||
    hit < 0 ||
    hit > prompt ||
    prompt < cycle.tokens * 0.4
  )
    return cycle
  return { ...cycle, miss: hit === 0 }
}

export type SizedTurn = { tokens: number; cycle?: Cycle }
export function plan(turns: SizedTurn[], model: string, offset = 0): Cycle {
  const count = offset + turns.length
  const ratio = priceRatio(model)
  if (!ratio) throw Error('未配置该模型的输入价格')
  // Positions are absolute in the conversation. Deleting old turns invalidates stale positions.
  let last: Cycle | undefined
  const risks: boolean[] = []
  for (let i = turns.length - 1; i >= 0 && risks.length < 40; i--) {
    const c = turns[i].cycle
    if (!c || c.model !== model || c.count !== offset + i) continue
    if (!last && c.start >= 0 && c.start <= c.count && c.limit >= 30000 && c.limit <= 120000) last = c
    if (typeof c.miss === 'boolean') risks.push(c.miss)
  }
  const recent = turns.slice(-30)
  const growth =
    recent.length >= 5 ? recent.reduce((n, t) => n + Math.min(12000, t.tokens), 0) / recent.length : 1000
  // Smooth rare misses, excluding deliberate prefix changes.
  const risk = risks.length < 10 ? 0 : risks.filter(Boolean).length / (risks.length + 20)
  const target = optimalLimit(ratio, growth, risk)
  const limit = last?.limit ?? target
  let start = Math.max(offset, last?.start ?? 0)
  let tokens = turns.slice(start - offset).reduce((n, t) => n + t.tokens, 0)
  if (start) tokens += 1000 // reserve for the stable excerpt
  const compacted = tokens > limit || (offset > 0 && (!last || last.start < offset))
  if (compacted) {
    tokens = 1000
    start = count
    while (start > offset) {
      const next = turns[start - offset - 1].tokens
      if (tokens + next > retained && (start < count || next > 119000)) break
      tokens += next
      start--
    }
  }
  return { model, count, start, limit: compacted ? target : limit, tokens, compacted }
}
