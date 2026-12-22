import type { Ref } from '../shared/reading'
export async function uploadPages(images: string[], key: string, signal: AbortSignal) {
  const refs: Ref[] = []
  for (const image of images) {
    const match = /^data:image\/(png|jpe?g|webp);base64,/i.exec(image)
    if (!match) throw Error('连续阅读仅支持 PNG、JPEG、WebP，请改用均衡模式')
    const data = new FormData()
    data.append('purpose', 'user_data')
    data.append('expires_after[anchor]', 'created_at')
    data.append('expires_after[seconds]', '3600')
    data.append(
      'file',
      new Blob([Buffer.from(image.slice(match[0].length), 'base64')], { type: 'image/' + match[1] }),
      'page.' + match[1],
    )
    const res = await fetch('https://api.deepseek.com/files', {
      method: 'POST',
      signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]),
      redirect: 'error',
      headers: { Authorization: 'Bearer ' + key },
      body: data,
    })
    if (!res.ok) throw Error('DeepSeek 临时图片上传失败，请切换均衡模式重试')
    const { id, expires_at } = (await res.json()) as { id: string; expires_at: number }
    if (
      !/^file-[\w-]+$/.test(id) ||
      !Number.isSafeInteger(expires_at) ||
      expires_at * 1000 <= Date.now() + 60000
    )
      throw Error('临时图片有效期异常')
    refs.push({ id, expires: expires_at * 1000 })
  }
  return refs
}
