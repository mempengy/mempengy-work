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

const norm = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** Where a claimed part sits in the editor: a heading and what follows it up to the next heading, or the whole page. Other parts have no place to draw. */
function boxesOf(body: HTMLElement, artifactId: number): Box[] {
  const claims = (huddle.value?.claims ?? []).filter((claim) => claim.artifactId === artifactId);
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
  for (const claim of claims) {
    const look = memberLook(claim.actor);
    const base = { key: `${claim.part}:${claim.actor}`, color: look.color, actor: claim.actor, who: look.name };
    if (claim.part === 'page') {
      const editorBox = editor.getBoundingClientRect();
      out.push({ ...base, top: editorBox.top - origin.top, height: editorBox.height });
      continue;
    }

    if (!claim.part.startsWith('heading:')) {
      continue;
    }

    const want = norm(claim.part.slice('heading:'.length));
    const i = heads.findIndex((heading) => norm(heading.textContent ?? '') === want);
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
  const claims = (huddle.value?.claims ?? []).filter((claim) => claim.artifactId === artifactId);
  const sig = claims.map((claim) => `${claim.part}:${claim.actor}`).join('|');

  useEffect(() => {
    const measure = () => {
      if (!body.current) {
        return;
      }

      const next = boxesOf(body.current, artifactId);
      const gone = last.current.filter((box) => !next.some((other) => other.key === box.key));
      last.current = next;
      setBoxes((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
      if (gone.length) {
        setDone((finished) => [...finished, ...gone]);
        setTimeout(() => setDone((finished) => finished.filter((box) => !gone.includes(box))), 1900);
      }
    };

    measure();
    if (!sig && !last.current.length) {
      return;
    }

    const timer = setInterval(measure, 400); // the text moves as it is written, so keep the boxes on it

    return () => clearInterval(timer);
  }, [sig, artifactId, body]);

  return (
    <>
      {boxes.map((box) => (
        <div
          key={box.key}
          class="enter-soft pointer-events-none absolute -left-1 right-0 rounded-r-md border-l-[3px] transition-[top,height] duration-300 ease-[var(--ease)]"
          style={{ top: box.top, height: box.height, borderColor: box.color, background: `${box.color}0f`, boxShadow: `0 0 18px ${box.color}22` }}
        >
          <span
            class="absolute left-0 -top-3 flex items-center gap-1 rounded-full px-1.5 text-[10px] font-medium leading-4 text-on-color"
            style={{ background: box.color }}
          >
            <ActorMark actor={box.actor as never} size={12} />
            {copy.huddle.claim.editingBy(box.who)}
          </span>
        </div>
      ))}
      {done.map((box, i) => (
        <div key={`${box.key}:${i}`} class="flash pointer-events-none absolute -left-1 right-0 rounded-r-md" style={{ top: box.top, height: box.height }} />
      ))}
    </>
  );
}
