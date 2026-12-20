import type { Block } from '../../../../shared/transcript'
import { Markdown } from '../Markdown'
import { useEnter } from './enter'

export function TextBlock({ b, sideChatIndex }: { b: Extract<Block, { kind: 'text' }>; sideChatIndex?: number }) {
  return (
    <div class={useEnter(b.id)} data-side-chat-index={sideChatIndex} data-side-chat-label={sideChatIndex === undefined ? 'Chat history' : `Assistant response ${sideChatIndex}`}>
      <Markdown text={b.text} streaming={b.streaming} />
    </div>
  )
}
