import { useRef } from 'react';
import { cn } from '@/lib/utils';
import { dragging, resizeIntent } from '@/layout';

/** Thin draggable divider. `onDrag` gets the pointer's clientX; double-click resets. */
export function ResizeHandle({ edge, onDrag, onReset }: { edge: 'left' | 'right'; onDrag: (clientX: number) => void; onReset: () => void }) {
  const active = useRef(false);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      className={cn('no-drag group absolute inset-y-0 z-20 w-2 cursor-col-resize touch-none', edge === 'right' ? '-right-1' : '-left-1')}
      onPointerDown={(e) => {
        active.current = true;
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        dragging.value = true;
        document.body.style.cursor = 'col-resize';
      }}
      onPointerMove={(e) => active.current && onDrag(e.clientX)}
      onPointerUp={(e) => {
        active.current = false;
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
        dragging.value = false;
        document.body.style.cursor = '';
      }}
      onDoubleClick={onReset}
      onPointerEnter={() => (resizeIntent.value = true)}
      onPointerLeave={() => (resizeIntent.value = false)}
    >
      <div className="mx-auto h-full w-px bg-transparent transition-colors duration-200 group-hover:bg-primary/60 group-active:bg-primary" />
    </div>
  );
}
