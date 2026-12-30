import { usePaneThreadId } from '@/pane-context';
import { usePaneView } from '@/components/pane-view';
import { copy } from '@mempengy/themes/active';
import { claimsOn } from '../../actors/looks';
import { DocOutline } from '../DocOutline';
import { useAnimatedPresence } from '../ui/motion';
import type { DocLayout } from './use-doc-layout';

/** The list of headings beside the text, or over it when the pane is narrow. */
export function OutlinePanels({ outline, isRailShown, docId }: { outline: DocLayout['outline']; isRailShown: boolean; docId: number }) {
  const { outlineOpen } = usePaneView();
  const threadId = usePaneThreadId();
  const claims = claimsOn(threadId, docId);
  const { headings, current, rail, goTo } = outline;
  const railPresence = useAnimatedPresence(isRailShown);
  const outlinePresence = useAnimatedPresence(outlineOpen.value);

  return (
    <>
      {railPresence.mounted && (
        <div
          data-state={railPresence.state}
          onAnimationEnd={railPresence.onAnimationEnd}
          className="side-panel-left scroll-y scroll-hover absolute bottom-0 left-0 top-0 w-64 px-3 py-8"
        >
          <div className="px-2 pb-1 text-xs font-medium text-muted-foreground">{copy.editor.doc.contents}</div>
          <DocOutline headings={headings} current={current} onPick={goTo} claims={claims} />
        </div>
      )}
      {outlinePresence.mounted && !rail && (
        <div
          data-popover="outline"
          data-state={outlinePresence.state}
          data-side="bottom"
          onAnimationEnd={outlinePresence.onAnimationEnd}
          className="popover-motion absolute left-3 top-2 z-[46] max-h-[70%] w-64 origin-top-left overflow-auto rounded-lg border bg-popover p-1 shadow-popover"
        >
          <DocOutline headings={headings} current={current} onPick={goTo} claims={claims} />
        </div>
      )}
    </>
  );
}
