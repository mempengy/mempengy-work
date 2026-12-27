import { useEffect, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { useReactFlow } from '@xyflow/react';
import type { FlowData } from '@mempengy/shared/features/flow/common/flow';

/** Keeps the diagram framed when the pane is resized, unless the user has panned or zoomed. Returns the canvas width. */
export function useFlowFraming(canvasRef: RefObject<HTMLDivElement | null>, flowRef: RefObject<FlowData | null>, userMoved: RefObject<boolean>) {
  const { fitView } = useReactFlow();
  const [canvasW, setCanvasW] = useState(800);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) {
      return;
    }

    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      setCanvasW(el.clientWidth);
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (!userMoved.current && flowRef.current) {
          void fitView({ padding: 0.2, duration: 150 });
        }
      }, 150);
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
    // oxlint-disable-next-line react/exhaustive-deps -- fit once on mount
  }, []);

  return canvasW;
}
