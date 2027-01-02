import { ArrowLeft, ArrowRight, PanelLeft } from 'lucide-react';
import { canGoBack, canGoForward } from '../history';
import { dragging, effSidebarW, setSidebarOpen, sidebarOpen, TRAFFIC_LIGHT_W, windowResizing } from '../layout';
import { cn } from '../lib/utils';
import { goBack, goForward } from '../state';
import { renderSurface } from '../surface';
import { copy, theme } from '@mempengy/themes/active';
import { Mark, Peek } from '@mempengy/themes/active-visuals';
import { isBrandPeeking } from './sidebar/SidebarFooter';
import { Button } from './ui/button';
import { Tip } from './ui/tooltip';

/** Width of the collapsed web title-bar cluster: 28px mark + 6px gap + 90px nav buttons. */
const WEB_COLLAPSED_CONTROLS_W = 124;

/** Sidebar toggle and back/forward navigation buttons. */
function TitleBarNavButtons() {
  return (
    <div className="flex shrink-0 items-center gap-1">
      <Tip label={copy.app.sidebarTitle}>
        <Button variant="ghost" size="icon" aria-label={copy.app.sidebar} onClick={() => setSidebarOpen(!sidebarOpen.value)}>
          <PanelLeft size={15} />
        </Button>
      </Tip>
      <div className="flex items-center gap-0.5">
        <Tip label={copy.app.backTitle}>
          <Button
            variant="ghost"
            size="icon"
            className="disabled:opacity-35"
            disabled={!canGoBack.value}
            aria-label={copy.common.back}
            onClick={() => void goBack()}
          >
            <ArrowLeft size={15} />
          </Button>
        </Tip>
        <Tip label={copy.app.forwardTitle}>
          <Button
            variant="ghost"
            size="icon"
            className="disabled:opacity-35"
            disabled={!canGoForward.value}
            aria-label={copy.app.forward}
            onClick={() => void goForward()}
          >
            <ArrowRight size={15} />
          </Button>
        </Tip>
      </div>
    </div>
  );
}

/** The sidebar toggle with back and forward, over the window's title bar. */
export function TitleBarControls() {
  const isWeb = renderSurface() === 'web';
  const isSidebarOpen = sidebarOpen.value;
  const isResizing = dragging.value || windowResizing.value;

  if (!isWeb) {
    return (
      <div className="no-drag fixed top-2.5 z-40 flex h-7 items-center gap-1" style={{ left: TRAFFIC_LIGHT_W }}>
        <TitleBarNavButtons />
      </div>
    );
  }

  return (
    <>
      <div
        className={cn(
          'no-drag fixed top-2.5 z-40 flex h-7 items-center justify-between',
          !isResizing && 'transition-[width] duration-[400ms] ease-[var(--ease)] motion-reduce:transition-none'
        )}
        style={{
          left: TRAFFIC_LIGHT_W,
          width: isSidebarOpen ? effSidebarW() - TRAFFIC_LIGHT_W * 2 : WEB_COLLAPSED_CONTROLS_W
        }}
      >
        <div className="group/mark flex min-w-0 select-none items-center" onDoubleClick={() => (isBrandPeeking.value = true)}>
          <div className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-foreground">
            <Mark size={20} blink={false} />
          </div>
          <span
            className={cn(
              'overflow-hidden whitespace-nowrap font-brand text-[15px] font-medium transition-[max-width,opacity,margin] duration-[400ms] ease-[var(--ease)] motion-reduce:transition-none',
              isSidebarOpen ? 'ml-2 max-w-28 opacity-100' : 'ml-0 max-w-0 opacity-0'
            )}
          >
            {theme.brand.shortName}
          </span>
        </div>
        <TitleBarNavButtons />
      </div>
      {isBrandPeeking.value && !isSidebarOpen && (
        <div className="pointer-events-none fixed bottom-0 left-0 z-40 h-0 w-64">
          <Peek onDone={() => (isBrandPeeking.value = false)} />
        </div>
      )}
    </>
  );
}
