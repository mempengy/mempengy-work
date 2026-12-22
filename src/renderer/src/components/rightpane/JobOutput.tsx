import { useEffect, useRef, useState } from 'preact/hooks';
import { api } from '@/api';
import { copy } from '../../../../themes/active';

/** Live output of one job: fetched by offset, so a long log is read in pieces. */
export function JobOutput({ id, running }: { id: string; running: boolean }) {
  const [text, setText] = useState('');
  const next = useRef(0);
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    let dead = false;
    next.current = 0;
    setText('');
    const pull = async () => {
      const o = await api.jobs.output(id, next.current).catch(() => null);
      if (dead || !o) {
        return;
      }

      next.current = o.next;
      if (o.text) {
        setText((t) => (t + o.text).slice(-100_000));
        requestAnimationFrame(() => box.current && (box.current.scrollTop = box.current.scrollHeight));
      }
    };

    void pull();
    const t = running ? setInterval(pull, 800) : undefined;

    return () => {
      void (dead = true);

      return t && clearInterval(t);
    };
  }, [id, running]);

  return (
    <pre
      ref={box}
      class="enter-soft mx-2 mb-2 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md border bg-muted/40 p-2 font-mono text-[11px] leading-5 select-text"
    >
      {text || (running ? copy.pane.jobs.waiting : copy.pane.jobs.noOutput)}
    </pre>
  );
}
