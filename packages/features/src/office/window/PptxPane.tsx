import { useEffect, useMemo, useRef } from 'preact/hooks';
import { PptxEditor } from '@betteroffice/pptx-react';
import { Floating } from './Floating';
import type { SlideSpot } from '@mempengy/shared/features/office/common/live';
import { PptxToolbar } from './PptxToolbar';
import { scrollSlideList, slideNumberOf, slidePlace } from './slide-ref';
import { AGENT, fading, type PaneProps } from './types';
import { runCommand } from './run-command';
import { usePaneDom } from '@mempengy/feature-api/renderer';

/** The slide being shown. The editor offers no callback for it, but its slide list marks the current one. */
const currentSlideId = (root: ParentNode): string | undefined =>
  root.querySelector<HTMLElement>("[data-testid='pptx-worker-editor'] button[data-slide-id][aria-current='page']")?.dataset['slideId'];

type Api = NonNullable<ReturnType<typeof useRef<Parameters<NonNullable<React.ComponentProps<typeof PptxEditor>['onReady']>>[0] | null>>['current']>;

interface Replica {
  encodeStateAsUpdate: () => Uint8Array | Promise<Uint8Array>;
  applyUpdate: (update: Uint8Array) => unknown;
  onUpdate: (listener: (update: Uint8Array, origin: 'local' | 'remote') => void) => () => void;
}

/** The agent as a collaborator: the editor outlines the shape a peer is on and labels it with their name. */
function agentPresence() {
  const mark = fading<SlideSpot>();
  let seen: SlideSpot | null = null;
  let peers: unknown[] = [];
  const read = () => {
    const at = mark.get();
    if (at !== seen) {
      seen = at;
      peers = at ? [{ state: { clientId: 0, clock: Date.now(), user: AGENT, cursor: at }, lastSeen: Date.now(), cursorMovedAt: Date.now() }] : [];
    }

    return peers;
  };

  return {
    get peers() {
      return read();
    },
    setCursor: () => undefined,
    onPresence: (listener: (present: unknown[]) => void) => mark.subscribe(() => listener(read())),
    show: mark.show
  };
}

/** Sets (or, with `null`, clears) the current slide's own background through the editor, so it can be undone with the rest. */
async function setBackground(root: ParentNode, api: Api | null, rgb: string | null) {
  const slideId = currentSlideId(root);
  if (!api || !slideId) {
    return;
  }

  return api.applyEdits({
    expectVersion: await api.version(),
    steps: [{ op: 'setSlideBackground', target: { slideId }, background: rgb ? { type: 'solid', color: { rgb } } : null }]
  } as never);
}

const makeBar = (apply: (rgb: string | null) => void, comment: PaneProps['comment'], artifactId?: number) => (
  <Floating bottom={8} plain>
    <PptxToolbar setBackground={apply} comment={comment} artifactId={artifactId} />
  </Floating>
);

type PptxEditorHandle = Parameters<NonNullable<React.ComponentProps<typeof PptxEditor>['onReady']>>[0];

/** The agent's edits arrive as another collaborator's updates. The editor turns its own autosave off then, so saving is done here. */
function useAgentCollaboration(editorNow: () => PptxEditorHandle | null, onState: PaneProps['onState'], onUserEdit: PaneProps['onUserEdit']) {
  const replica = useRef<Replica | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const off = useRef<(() => void) | undefined>(undefined);
  const save = async () => {
    clearTimeout(timer.current);
    const editor = editorNow();
    if (!editor) {
      return;
    }

    onState('saving');
    try {
      await editor.save();
      onState('saved');
    } catch (e) {
      onState('error', e as Error);
    }
  };

  const presence = useMemo(agentPresence, []);
  const collaboration = useMemo(
    () => ({
      presence,
      clientId: 1 + Math.floor(Math.random() * 0x7fffffff),
      onReplica: (nextReplica: Replica | null) => {
        off.current?.();
        replica.current = nextReplica;
        off.current = nextReplica?.onUpdate((_, origin) => {
          if (origin !== 'local') {
            return;
          }

          onUserEdit();
          onState('dirty');
          clearTimeout(timer.current);
          timer.current = setTimeout(() => void save(), 1500);
        });
      }
    }),
    // oxlint-disable-next-line react/exhaustive-deps -- the plugin is built once for the life of the pane
    []
  );
  useEffect(() => () => clearTimeout(timer.current), []);

  return { replica, presence, collaboration, save };
}

/**
 * The editor has no switch for its speaker-notes box, which is the only <label> directly under its root; a light editor does without.
 * Its slate-blue panels become a darker shade of the app's warm gray (same hue, so the slide still stands out; the editor is light-only,
 * so it is fixed, not themed). Adding and deleting slides live in the toolbar, so the editor's own buttons under the list are hidden.
 */
const EDITOR_CSS = `[data-testid='pptx-worker-editor'] > label { display: none !important; }
[data-testid='pptx-worker-editor'] div[style*='rgb(226, 232, 240)'] { background: var(--slide-canvas) !important; }
[data-testid='pptx-worker-editor'] div[style*='rgb(238, 241, 245)'] { background: var(--slide-list) !important; border-right-color: var(--border) !important; }
[data-testid='pptx-worker-editor'] div[style*='flex-wrap: wrap'][style*='padding-top: 8px'] { display: none !important; }`;

/** Long enough after the first paint for the slide's pictures to be decoded. */
const SETTLE_MS = 150;

/** PowerPoint. The slide itself stays white, like a slide on a desk; the panels around it follow the app's light or dark theme. */
export default function PptxPane(props: PaneProps) {
  const paneDom = usePaneDom();
  const { file, place, onSave, onState, onUserEdit, onReady, onLive, onEmpty, onPainted, onFail, comment, artifactId } = props;
  const root = useRef<HTMLDivElement>(null);
  const paintedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(paintedTimer.current), []);
  const { replica, presence, collaboration, save } = useAgentCollaboration(() => editor.current, onState, onUserEdit);
  /** Deleting the last slide removes the slide list too, with its Add button, so the user cannot get another slide. Tell the shell. */
  const check = async (api: { readContent: () => Promise<{ ok: boolean; slides?: unknown[] }> }) => {
    const replica = await api.readContent().catch(() => null);
    if (replica?.ok) {
      onEmpty?.((replica.slides?.length ?? 0) === 0);
    }
  };

  const editor = useRef<PptxEditorHandle | null>(null);
  const bar = makeBar((rgb) => void runCommand(setBackground(paneDom(), editor.current, rgb)), comment, artifactId);

  return (
    <div ref={root} class="h-full">
      <style>{EDITOR_CSS}</style>
      <PptxEditor
        file={file}
        initialSlide={place?.number}
        onError={onFail}
        toolbar={bar}
        collaboration={collaboration as never}
        onSave={onSave}
        onReady={(api) => {
          editor.current = api;
          // Slides may have been added or removed before the one the user was on.
          // The user may have moved on in the old pane while this one loaded.
          if (place && root.current) {
            const latest = slidePlace(paneDom()) ?? place;
            api.goToSlide(slideNumberOf(latest, root.current));
            scrollSlideList(root.current, latest.listScroll);
          }

          onReady(save);
          onLive({
            begin: async () => (replica.current ? { seed: file, state: await replica.current.encodeStateAsUpdate() } : null),
            apply: async (change) => {
              if (change.format !== 'pptx' || !replica.current) {
                return false;
              }

              await replica.current.applyUpdate(change.update);
              if (change.at) {
                presence.show(change.at);
              }

              await save();

              return true;
            }
          });
          void check(api as never);
          paintedTimer.current = setTimeout(() => onPainted?.(), SETTLE_MS);
        }}
        onDocumentChange={() => editor.current && void check(editor.current as never)}
        style={{ height: '100%' }}
      />
    </div>
  );
}
