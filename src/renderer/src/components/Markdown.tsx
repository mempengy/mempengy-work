import { memo } from 'preact/compat'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

const plugins = [remarkGfm]
const components = {
  // Links leave the app (the main process hands them to the system browser). Only the safe schemes survive urlTransform.
  a: (p: any) => <a {...p} target="_blank" rel="noreferrer noopener" />,
  // Wide tables scroll instead of stretching the chat.
  table: (p: any) => (
    <div class="md-table">
      <table {...p} />
    </div>
  )
}

/** Renders model output as Markdown. Raw HTML in the text is not rendered (react-markdown escapes it). */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div class="md select-text">
      <ReactMarkdown remarkPlugins={plugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
