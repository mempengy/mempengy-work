import type { ReactNode } from 'react';
import { useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

/** How much of a clamped comment shows (px). */
const CLAMPED_HEIGHT = 96;

/** Content that can be cut short. What is cut fades out. The card around it does the sliding. */
export function Clamp({ isClamped, children }: { isClamped: boolean; children: ReactNode }) {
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
      className={cn('overflow-hidden', isCut && '[mask-image:linear-gradient(to_bottom,black_55%,transparent)]')}
      style={{ maxHeight: isClamped ? CLAMPED_HEIGHT : undefined }}
    >
      {/* Its own box, so that the margins inside count towards the height. */}
      <div ref={content} className="flow-root">
        {children}
      </div>
    </div>
  );
}
