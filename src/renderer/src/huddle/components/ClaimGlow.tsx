import { useEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { huddle } from '../state';
import { ActorMark, memberLook } from './huddle-messages';
import { copy } from '../../../../themes/active';

interface Box {
  key: string;
  top: number;
  height: number;
  color: string;
  actor: string;
  who: string;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** Where a claimed part sits in the editor: a heading and what follows it up to the next heading, or the whole page. Other parts have no place to draw. */
function boxesOf(body: HTMLElement, artifactId: number): Box[] {
  const claims = (huddle.value?.claims ?? []).filter((c) => c.artifactId === artifactId);
  if (!claims.length) {
    return [];
  }

  const origin = body.getBoundingClientRect();
  const editor = body.querySelector('.bn-editor') as HTMLElement | null;
  if (!editor) {
    return [];
  }

  const heads = [...editor.querySelectorAll('[data-content-type="heading"]')] as HTMLElement[];
  const out: Box[] = [];
  for (const c of claims) {
    const look = memberLook(c.actor);
    const base = { key: `${c.part}:${c.actor}`, color: look.color, actor: c.actor, who: look.name };
    if (c.part === 'page') {
      const r = editor.getBoundingClientRect();
      out.push({ ...base, top: r.top - origin.top, height: r.height });
      continue;
    }

    if (!c.part.startsWith('heading:')) {
      continue;
    }

    const want = norm(c.part.slice('heading:'.length));
    const i = heads.findIndex((h) => norm(h.textContent ?? '') === want);
    if (i < 0) {
      continue;
    }

    const top = heads[i].getBoundingClientRect().top - origin.top;
    const nextTop = heads[i + 1] ? heads[i + 1].getBoundingClientRect().top - origin.top : editor.getBoundingClientRect().bottom - origin.top;
    out.push({ ...base, top, height: Math.max(24, nextTop - top - 4) });
  }

  return out;
}

/** A bar and a soft glow in the member's colour beside the part it holds, with its name; when it lets go, the part flashes once. */
export function ClaimGlow({ artifactId, body }: { artifactId: number; body: RefObject<HTMLElement | null> }) {
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [done, setDone] = useState<Box[]>([]);
  const last = useRef<Box[]>([]);
  const claims = (huddle.value?.claims ?? []).filter((c) => c.artifactId === artifactId);
  const sig = claims.map((c) => `${c.part}:${c.actor}`).join('|');

  useEffect(() => {
    const measure = () => {
      if (!body.current) {
        return;
      }

      const next = boxesOf(body.current, artifactId);
      const gone = last.current.filter((b) => !next.some((n) => n.key === b.key));
      last.current = next;
      setBoxes((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
      if (gone.length) {
        setDone((d) => [...d, ...gone]);
        setTimeout(() => setDone((d) => d.filter((x) => !gone.includes(x))), 1900);
      }
    };

    measure();
    if (!sig && !last.current.length) {
      return;
    }

    const t = setInterval(measure, 400); // the text moves as it is written, so keep the boxes on it

    return () => clearInterval(t);
  }, [sig, artifactId]);

  return (
    <>
      {boxes.map((b) => (
        <div
          key={b.key}
          class="enter-soft pointer-events-none absolute -left-1 right-0 rounded-r-md border-l-[3px] transition-[top,height] duration-300 ease-[var(--ease)]"
          style={{ top: b.top, height: b.height, borderColor: b.color, background: `${b.color}0f`, boxShadow: `0 0 18px ${b.color}22` }}
        >
          <span
            class="absolute left-0 -top-3 flex items-center gap-1 rounded-full px-1.5 text-[10px] font-medium leading-4 text-on-color"
            style={{ background: b.color }}
          >
            <ActorMark actor={b.actor as never} size={12} />
            {copy.huddle.claim.editingBy(b.who)}
          </span>
        </div>
      ))}
      {done.map((b, i) => (
        <div key={`${b.key}:${i}`} class="flash pointer-events-none absolute -left-1 right-0 rounded-r-md" style={{ top: b.top, height: b.height }} />
      ))}
    </>
  );
}
