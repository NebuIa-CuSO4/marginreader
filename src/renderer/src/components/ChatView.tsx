import { readAttachment } from '../attachments'
import type { Attachment } from '../../../shared/api'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Camera,
  Paperclip,
  Copy,
  Languages,
  Loader2,
  MousePointer2,
  Send,
  Square,
  StickyNote,
  X
} from 'lucide-react'
import type { ChatMessage } from '../../../shared/types'
import { stripVocabBlock } from '../../../shared/vocab'
import { Markdown } from './Markdown'
import { ReasoningBlock } from './ReasoningBlock'

interface ChatViewProps {
  messages: ChatMessage[]
  messagesHasMore: boolean
  loadingOlder: boolean
  onLoadOlder: () => Promise<void>
  sending: boolean
  composer: string
  apiReady: boolean
  attachments: Attachment[]
  onFiles: (files: Attachment[]) => void
  onRemove: (index: number) => void
  source: string
  onDevice: () => void
  onComposerChange: (value: string) => void
  onSend: (webSearch: boolean) => Promise<boolean>
  canSearch: boolean
  onStop: () => void
  onCapture: () => void
  onSelectionHelp: () => void
  onSaveAnswer: (content: string) => void
  onSaveVocabAnswer: (answer: string, question: string) => void
}

interface MessageRowProps {
  message: ChatMessage
  previousUser: ChatMessage | undefined
  onSaveAnswer: (content: string) => void
  onSaveVocabAnswer: (answer: string, question: string) => void
}

const MessageRow = memo(function MessageRow({
  message,
  previousUser,
  onSaveAnswer,
  onSaveVocabAnswer
}: MessageRowProps): React.JSX.Element {
  const displayContent = stripVocabBlock(message.content)
  return (
    <article className={`message ${message.role} ${message.status}`}>
      {message.role === 'user' ? (
        <div className="user-bubble">{message.content}</div>
      ) : (
        <div className="assistant-card">
          <div className="assistant-topline">
            <span className="assistant-mark">M</span>
            <span>页边</span>
            {message.status === 'streaming' && <Loader2 size={13} className="spin" />}
          </div>
          {message.searchStatus && (
            <div className="message-note" role="status">
              {{ searching: '正在搜索…', searched: '已联网搜索', 'not-used': '本轮未调用搜索', failed: '搜索失败' }[message.searchStatus]}
            </div>
          )}
          <ReasoningBlock
            text={message.reasoning ?? ''}
            streaming={message.status === 'streaming'}
          />
          {message.status === 'error' ? (
            <div className="message-error">
              <span>{message.content || '回答失败'}</span>
            </div>
          ) : displayContent ? (
            <Markdown content={displayContent} />
          ) : message.content ? (
            <div className="vocab-only">已提取词汇信息，可以点“存生词”。</div>
          ) : (
            <div className="thinking">
              <span />
              <span />
              <span />
            </div>
          )}
          {message.status === 'interrupted' && (
            <div className="message-note">这次回答被中断了。</div>
          )}
          {message.content && message.status !== 'error' && (
            <div className="message-actions">
              {displayContent && (
                <>
                  <button
                    className="icon-text-button"
                    onClick={() => void window.margin.app.copyText(displayContent)}
                  >
                    <Copy size={13} />
                    复制
                  </button>
                  <button
                    className="icon-text-button"
                    onClick={() => onSaveAnswer(displayContent)}
                  >
                    <StickyNote size={13} />
                    存笔记
                  </button>
                </>
              )}
              <button
                className="icon-text-button vocab-save"
                onClick={() => onSaveVocabAnswer(message.content, previousUser?.content ?? '')}
              >
                <Languages size={13} />
                存生词
              </button>
            </div>
          )}
        </div>
      )}
    </article>
  )
})

export function ChatView({
  messages,
  messagesHasMore,
  loadingOlder,
  onLoadOlder,
  sending,
  composer,
  apiReady,
  attachments, onFiles, onRemove, source, onDevice,
  onComposerChange,
  onSend,
  canSearch,
  onStop,
  onCapture,
  onSelectionHelp,
  onSaveAnswer,
  onSaveVocabAnswer
}: ChatViewProps): React.JSX.Element {
  const [webSearch, setWebSearch] = useState(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const nearBottomRef = useRef(true)
  const initializedRef = useRef(false)
  const pendingOlderRef = useRef<{
    height: number
    top: number
    count: number
  } | null>(null)
  const scrollFrameRef = useRef<number | null>(null)
  const initialScrollFrameRef = useRef<number | null>(null)

  const actionRef = useRef({ onSaveAnswer, onSaveVocabAnswer })
  actionRef.current = { onSaveAnswer, onSaveVocabAnswer }

  const actions = useMemo(
    () => ({
      saveAnswer: (content: string) => actionRef.current.onSaveAnswer(content),
      saveVocabAnswer: (answer: string, question: string) =>
        actionRef.current.onSaveVocabAnswer(answer, question)
    }),
    []
  )

  const previousUsers = useMemo(() => {
    const map = new Map<string, ChatMessage | undefined>()
    let previous: ChatMessage | undefined
    for (const message of messages) {
      map.set(message.id, previous)
      if (message.role === 'user') previous = message
    }
    return map
  }, [messages])

  function markScrollPosition(): void {
    const el = scrollRef.current
    if (!el) return
    nearBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 96
  }

  function scrollToBottom(): void {
    const el = scrollRef.current
    if (!el) return
    if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current)
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null
      el.scrollTop = el.scrollHeight
    })
  }

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const pending = pendingOlderRef.current
    if (pending && messages.length > pending.count) {
      el.scrollTop = pending.top + (el.scrollHeight - pending.height)
      pendingOlderRef.current = null
      return
    }
    if (!initializedRef.current) {
      initializedRef.current = true
      nearBottomRef.current = true
      el.scrollTop = el.scrollHeight
      // Code blocks, fonts and KaTeX can change height immediately after the
      // first paint. Re-run once the next frame has final layout.
      initialScrollFrameRef.current = requestAnimationFrame(() => {
        initialScrollFrameRef.current = null
        el.scrollTop = el.scrollHeight
        nearBottomRef.current = true
      })
      return
    }
    if (nearBottomRef.current) scrollToBottom()
  }, [messages])

  useEffect(() => {
    return () => {
      if (scrollFrameRef.current !== null) cancelAnimationFrame(scrollFrameRef.current)
      if (initialScrollFrameRef.current !== null) {
        cancelAnimationFrame(initialScrollFrameRef.current)
      }
    }
  }, [])

  async function handleLoadOlder(): Promise<void> {
    if (loadingOlder || !messagesHasMore) return
    const el = scrollRef.current
    if (!el) return
    pendingOlderRef.current = {
      height: el.scrollHeight,
      top: el.scrollTop,
      count: messages.length
    }
    nearBottomRef.current = false
    try {
      await onLoadOlder()
    } finally {
      // The layout effect clears this as soon as the older page is committed.
      // This timeout only covers a failed/empty request.
      window.setTimeout(() => {
        if (pendingOlderRef.current?.count === messages.length) {
          pendingOlderRef.current = null
        }
      }, 1500)
    }
  }

  const filePicker = useRef<HTMLInputElement>(null)
  const [reading, setReading] = useState(false)
  const [fileError, setFileError] = useState('')
  async function attach(files: FileList): Promise<void> {
    if (!files.length || reading) return
    if (files.length + attachments.length > 8) return setFileError('每次最多附加 8 个文件。')
    setReading(true)
    setFileError('')
    try {
      const result: Attachment[] = []
      for (const file of Array.from(files)) result.push(await readAttachment(file))
      onFiles(result)
    } catch (error) {
      setFileError(error instanceof Error ? error.message : '无法读取附件')
    } finally {
      setReading(false)
    }
  }

  function handleSend(): void {
    nearBottomRef.current = true
    if (reading) return
    void onSend(canSearch && webSearch).then((sent) => {
      if (sent) setWebSearch(false)
    })
  }

  return (
    <section className="chat-view">
      <div className="chat-scroll" ref={scrollRef} onScroll={markScrollPosition}>
        {messages.length === 0 ? (
          <div className="empty-chat">
            <div className="empty-orb">
              <span>M</span>
            </div>
            <h2>把读不懂的地方交给页边</h2>
            <p>截图会作为图片附加到提问里，也可以选中任意应用里的文字直接追问。</p>
            <div className="empty-actions">
              <button className="soft-button" onClick={onCapture}>
                <Camera size={16} />
                截图提问
              </button>
              <button className="soft-button" onClick={onSelectionHelp}>
                <MousePointer2 size={16} />
                划词解释
              </button>
            </div>
          </div>
        ) : (
          <div className="message-list">
            {messagesHasMore && (
              <div className="load-more">
                <button
                  className="soft-button"
                  onClick={() => void handleLoadOlder()}
                  disabled={loadingOlder}
                >
                  {loadingOlder ? '正在加载…' : '加载更早的消息'}
                </button>
              </div>
            )}
            {messages.map((message) => (
              <MessageRow
                key={message.id}
                message={message}
                previousUser={previousUsers.get(message.id)}
                onSaveAnswer={actions.saveAnswer}
                onSaveVocabAnswer={actions.saveVocabAnswer}
              />
            ))}
          </div>
        )}
      </div>

      <div className="composer-wrap">
        {!apiReady && (
          <div className="composer-hint">
            还没有配置 API。请先在设置中选择 API 服务、填写密钥并指定模型。
          </div>
        )}
        <div className="composer" onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
          event.preventDefault()
          void attach(event.dataTransfer.files)
        }} onPaste={(event) => {
          if (event.clipboardData.files.length) {
            event.preventDefault()
            void attach(event.clipboardData.files)
          }
        }}>
          <input hidden multiple type="file" ref={filePicker} onChange={(event) => {
            if (event.target.files) void attach(event.target.files)
            event.target.value = ''
          }} />
          {reading && <small>正在读取附件…</small>}
          {fileError && <div role="alert" className="form-error">{fileError}</div>}
          <div className="file-list">
            {attachments.map((file, index) => (
              <div className="composer-attachment" key={index}>
                {file.kind === 'image' ? <img src={file.dataUrl} alt={file.name} /> : <Paperclip size={16} />}
                <div className="composer-attachment-meta">
                  <span>{file.name}</span>
                  {file.kind === 'code' && <span>{file.text.length.toLocaleString()} 字符 · 本轮发送</span>}
                </div>
                <button className="composer-attachment-remove" title="移除附件" onClick={() => onRemove(index)} type="button">
                  <X size={14} />
                </button>
              </div>
            ))}
          </div>
          <textarea
            ref={textareaRef}
            value={composer}
            onChange={(event) => onComposerChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault()
                handleSend()
              }
            }}
            placeholder="输入问题，或拖入图片和代码文件…"
            rows={3}
          />
          <div className="composer-tools">
            <div className="composer-left">
              <button className="tool-button" title="添加图片或代码文件" disabled={reading} onClick={() => filePicker.current?.click()}>
                <Paperclip size={17} />
              </button>
              <button className="tool-button" title="本机截图并附加图片" onClick={onCapture}>
                <Camera size={17} />
              </button>
              <button className="tool-button" title="划词翻译 / 解释" onClick={onSelectionHelp}>
                <MousePointer2 size={17} />
              </button>
            </div>
            <div className="composer-right">
              {canSearch && (
                <label className="check-row" title="搜索问题可能包含当前对话的相关上下文">
                  <input type="checkbox" checked={webSearch} disabled={sending} onChange={(event) => setWebSearch(event.target.checked)} />
                  联网搜索
                </label>
              )}
              <button className="source-button" title="截图来源" onClick={onDevice}>
                {attachments.some((file) => file.kind === 'image') ? '附图' : source}
              </button>
              {sending ? (
                <button className="send-button stop" title="停止生成" onClick={onStop}>
                  <Square size={15} fill="currentColor" />
                </button>
              ) : (
                <button
                  className="send-button"
                  title="发送"
                  onClick={handleSend}
                  disabled={reading || (!composer.trim() && !attachments.length)}
                >
                  <Send size={16} />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}
