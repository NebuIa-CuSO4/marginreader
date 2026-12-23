import React from 'react'
import type { Prefs, Mode } from './reading'
export function ReadingOptions({
  value,
  change,
  disabled,
}: {
  value: Prefs
  change: (v: Prefs) => void
  disabled?: boolean
}) {
  return (
    <section>
      <h4>DeepSeek 对话历史</h4>
      <label className="check-row">
        <input
          type="checkbox"
          disabled={disabled}
          checked={value.adaptive !== false}
          onChange={(e) => change({ ...value, adaptive: e.target.checked })}
        />
        按 Token 预算自动压缩
      </label>
      <p>
        官方 Flash 和 Pro 按历史增长与缓存表现调整预算。达到上限后保留约 2 万 Token
        的近期问答和更早摘录。只影响发送内容，本机历史完整保留。关闭后恢复原有轮数限制。
      </p>
      <h4>截图与附件记忆</h4>
      <label>
        阅读模式
        <select
          disabled={disabled}
          value={value.mode}
          onChange={(e) => change({ ...value, mode: e.target.value as Mode })}
        >
          <option value="private">隐私优先</option>
          <option value="balanced">均衡（默认）</option>
          <option value="continuous">连续阅读 · DeepSeek 云端 1 小时</option>
        </select>
      </label>
      <p>
        {value.mode === 'private'
          ? '不新增或使用附件记忆。正常问答仍会保存。'
          : '本机保留图片摘要或已识别文字，后续可能随问题发送给同一服务。摘要可能有误。'}
      </p>
      {value.mode === 'continuous' && (
        <p>
          DeepSeek 官方视觉模型将图片另存到云端 1 小时，追问可引用最近最多 4
          张，可能增加费用。切换模式或删除会话不会提前删除云端文件。其他模型使用均衡模式。
        </p>
      )}
      {value.mode !== 'private' && (
        <label className="check-row">
          <input
            type="checkbox"
            disabled={disabled}
            checked={value.keepCode}
            onChange={(e) => change({ ...value, keepCode: e.target.checked })}
          />
          在本机保留代码原文供追问
        </label>
      )}
      <small>切换模式不会清除已有记忆。删除相应会话可移除本机记忆。</small>
    </section>
  )
}
