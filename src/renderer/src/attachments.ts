import type { Attachment } from '../../shared/api'

const codeFile = /\.(py|pyi|js|jsx|cjs|mjs|ts|tsx|java|kt|kts|swift|go|rs|c|cc|cpp|cxx|h|hpp|cs|m|mm|matlab|r|jl|lua|rb|php|scala|dart|sh|ps1|bat|sql|html|css|scss|vue|svelte|xml|json|jsonl|ya?ml|toml|md|txt|csv|tex|ipynb|v|sv|vhd|asm|f90)$/i

export async function readAttachment(file: File): Promise<Attachment> {
  const name = file.name
  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(name)) {
    if (file.size > 16 * 1024 * 1024) throw new Error('单张图片上限 16 MB。')
    const bitmap = await createImageBitmap(file).catch(() => { throw new Error('无法解码图片 ' + name) })
    try {
      const canvas = document.createElement('canvas')
      const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height))
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const context = canvas.getContext('2d')!
      context.fillStyle = 'white'
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      return { kind: 'image', name, dataUrl: canvas.toDataURL('image/jpeg', 0.91) }
    } finally {
      bitmap.close()
    }
  }
  if (!codeFile.test(name)) throw new Error('请选择图片、代码或文本文件。')
  if (file.size > 192000) throw new Error(name + ' 过大，请选择部分代码。')
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw new Error(name + ' 请先另存为 UTF-8。')
  }
  if (!text.trim() || text.includes('\0')) throw new Error(name + ' 缺少可读文本。')
  if (text.length > 47000) throw new Error('代码文件超过 47,000 字符，请分段发送。')
  return { kind: 'code', name, text }
}
