export interface Turn { question: string; answer: string; model: string }
export interface Handoff { id: string; title: string; turns: Turn[] }

export function validatePacket(data: Handoff): Handoff {
  if (!data || !/^(english-reading|[a-f0-9-]{36})$/.test(data.id) ||
      typeof data.title !== 'string' || !data.title.trim() || data.title.length > 300 ||
      !Array.isArray(data.turns) || !data.turns.length || data.turns.length > 2000 ||
      JSON.stringify(data).length > 1000000) throw new Error('仅支持接续已有完整问答的会话，最多 2000 轮、100 万字符')
  const turns = data.turns.map(({question,answer,model}) => {
    if (typeof question !== 'string' || !question.trim() || typeof answer !== 'string' ||
        !answer.trim() || typeof model !== 'string' || model.length > 256 ||
        question.length + answer.length > 300000) throw new Error('问答格式不正确')
    return {question,answer,model}
  })
  return {id:data.id, title:data.title, turns}
}

export function mergeMode(local: Turn[], incoming: Turn[]): 'append' | 'fork' | 'keep' {
  for (let i=0; i<Math.min(local.length,incoming.length); i++) {
    if (local[i].question !== incoming[i].question || local[i].answer !== incoming[i].answer) return 'fork'
  }
  return incoming.length > local.length ? 'append' : 'keep'
}
