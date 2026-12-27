import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cn } from '@/lib/utils';

/** How much of a clamped comment shows (px). */
const CLAMPED_HEIGHT = 96;

/** Content that can be cut short. What is cut fades out. The card around it does the sliding. */
export function Clamp({ isClamped, children }: { isClamped: boolean; children: ComponentChildren }) {
  const content = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0); // of all of it, once measured

  useLayoutEffect(() => {
    const element = content.current!;
    const measure = () => setHeight(element.offsetHeight);
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(element);

    return () => resized.disconnect();
  }, []);

  const isCut = isClamped && height > CLAMPED_HEIGHT;

  return (
    <div
      class={cn('overflow-hidden', isCut && '[mask-image:linear-gradient(to_bottom,black_55%,transparent)]')}
      style={{ maxHeight: isClamped ? CLAMPED_HEIGHT : undefined }}
    >
      {/* Its own box, so that the margins inside count towards the height. */}
      <div ref={content} class="flow-root">
        {children}
      </div>
    </div>
  );
}
