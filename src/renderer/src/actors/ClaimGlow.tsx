import { usePaneThreadId } from '@/pane-context';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { ActorMark } from './ActorMark';
import { ProfilePopover, profileForActor } from './ProfilePopover';
import { claimsOn, memberLook, releaseClaim } from './looks';
import type { Claim } from '../chat-slots';
import { copy } from '../../../themes/active';

interface Box {
  key: string;
  top: number;
  height: number;
  color: string;
  actor: string;
  who: string;
  claim: Claim;
}

/** The block of the editor with this ID: the editor and the store name their blocks alike. */
const blockById = (editor: HTMLElement, id: string | undefined) =>
  id ? (editor.querySelector<HTMLElement>(`.bn-block-outer[data-id="${CSS.escape(id)}"] [data-content-type]`) ?? undefined) : undefined;

export const normalizeClaimHeading = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

/** A locked paragraph element, found by how it starts. Spaces and the bars of a table are left out: the editor has neither between cells. */
function findParagraphElement(editor: HTMLElement, excerpt: string): HTMLElement | undefined {
  const squash = (text: string) => text.replace(/[\s|]/g, '').toLowerCase();

  return [...editor.querySelectorAll<HTMLElement>('[data-content-type]:not([data-content-type="heading"])')].find((element) =>
    squash(element.textContent ?? '').startsWith(squash(excerpt))
  );
}

/** Finds the DOM element corresponding to a claim in the BlockNote document body. */
export function findClaimElement(body: HTMLElement | null, claim: Claim): HTMLElement | undefined {
  if (!body) {
    return undefined;
  }

  const editor = body.querySelector<HTMLElement>('.bn-editor');
  if (!editor) {
    return undefined;
  }

  if (claim.part === 'page') {
    return editor;
  }

  if (claim.part.startsWith('block:')) {
    return blockById(editor, claim.blockId) ?? findParagraphElement(editor, claim.part.slice('block:'.length));
  }

  if (claim.part.startsWith('heading:')) {
    const wantedHeading = normalizeClaimHeading(claim.part.slice('heading:'.length));
    const headings = [...editor.querySelectorAll<HTMLElement>('[data-content-type="heading"]')];

    return blockById(editor, claim.blockId) ?? headings.find((heading) => normalizeClaimHeading(heading.textContent ?? '') === wantedHeading);
  }

  return undefined;
}

/** Where a claimed part sits in the editor: a heading and what follows it up to the next heading, or a paragraph, or the whole page. Other parts have no place to draw. */
function boxesOf(body: HTMLElement, threadId: string | null, artifactId: number): Box[] {
  const claims = claimsOn(threadId, artifactId);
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
    const base = { key: `${claim.part}:${claim.blockId ?? ''}:${claim.actor}`, color: look.color, actor: claim.actor, who: look.name, claim };
    if (claim.part === 'page') {
      const editorBox = editor.getBoundingClientRect();
      out.push({ ...base, top: editorBox.top - origin.top, height: editorBox.height });
      continue;
    }

    if (claim.part.startsWith('block:')) {
      const own = blockById(editor, claim.blockId)?.getBoundingClientRect();
      const paragraph = own ?? findParagraphElement(editor, claim.part.slice('block:'.length))?.getBoundingClientRect();
      if (paragraph) {
        out.push({ ...base, top: paragraph.top - origin.top, height: paragraph.height });
      }

      continue;
    }

    if (!claim.part.startsWith('heading:')) {
      continue;
    }

    const want = normalizeClaimHeading(claim.part.slice('heading:'.length));
    const head = blockById(editor, claim.blockId) ?? heads.find((heading) => normalizeClaimHeading(heading.textContent ?? '') === want);
    const i = head ? heads.indexOf(head) : -1;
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
  const threadId = usePaneThreadId();
  const claims = claimsOn(threadId, artifactId);
  const sig = claims.map((claim) => `${claim.part}:${claim.blockId ?? ''}:${claim.actor}`).join('|');

  useEffect(() => {
    const measure = () => {
      if (!body.current) {
        return;
      }

      const next = boxesOf(body.current, threadId, artifactId);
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
  }, [sig, threadId, artifactId, body]);

  return (
    <>
      {boxes.map((box) => (
        <div
          key={box.key}
          class="enter-soft pointer-events-none absolute -left-1 right-0 z-10 rounded-r-md border-l-[3px] transition-[top,height] duration-300 ease-[var(--ease)]"
          style={{ top: box.top, height: box.height, borderColor: box.color, background: `${box.color}0f`, boxShadow: `0 0 18px ${box.color}22` }}
        >
          <span
            class="absolute left-0 -top-3 flex items-center gap-1 rounded-full px-1.5 text-[10px] font-medium leading-4 text-on-color"
            style={{ background: box.color }}
          >
            <ProfilePopover profile={profileForActor(box.actor as never, threadId)} class="pointer-events-auto inline-flex items-center gap-1">
              <ActorMark actor={box.actor as never} size={12} />
              {copy.huddle.claim.editingBy(box.who)}
            </ProfilePopover>
            <button type="button" class="pointer-events-auto ml-0.5 rounded-full px-1 hover:bg-on-color/20" onClick={() => releaseClaim(box.claim)}>
              {copy.huddle.claim.release}
            </button>
          </span>
        </div>
      ))}
      {done.map((box, i) => (
        <div key={`${box.key}:${i}`} class="flash pointer-events-none absolute -left-1 right-0 rounded-r-md" style={{ top: box.top, height: box.height }} />
      ))}
    </>
  );
}
