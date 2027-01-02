import { useEffect, useRef, useState } from 'react';
import { FRAME_HEIGHT, clampHeight, shownUrl, type Shown } from '@mempengy/shared/features/visuals/common/shown';

/** A picture or a pre-built page the agent put in its reply. The header is ours: a page cannot draw over it or pass for the app. */
export function ShownBlock({ shown }: { shown: Shown }) {
  if (shown.kind === 'image') {
    return (
      <figure className="m-0">
        <img src={shownUrl(shown)} alt={shown.title} loading="lazy" className="max-h-[480px] max-w-full rounded-lg border" />
        {shown.caption && <figcaption className="mt-1 text-xs text-muted-foreground">{shown.caption}</figcaption>}
      </figure>
    );
  }

  return <ShownFrame shown={shown} />;
}

function ShownFrame({ shown }: { shown: Shown }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [fitted, setFitted] = useState(FRAME_HEIGHT.start);

  useEffect(() => {
    if (shown.height) {
      return;
    }

    const onMessage = (e: MessageEvent) => {
      // The one thing a page may say: how tall it is.
      const height = (e.data as { pengyHeight?: unknown } | null)?.pengyHeight;
      if (e.source === frame.current?.contentWindow && typeof height === 'number' && Number.isFinite(height)) {
        setFitted(clampHeight(height));
      }
    };

    window.addEventListener('message', onMessage);

    return () => window.removeEventListener('message', onMessage);
  }, [shown.height]);

  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <div className="truncate border-b px-3 py-1.5 text-xs font-medium">{shown.title}</div>
      <iframe
        ref={frame}
        title={shown.title}
        src={shownUrl(shown)}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        loading="lazy"
        style={{ height: `${shown.height ?? fitted}px` }}
        className="block w-full border-0 bg-paper"
      />
    </div>
  );
}

/** The block a show tool's payload draws: the item it kept, as JSON. */
export function ShownView({ payload }: { payload: string }) {
  try {
    return <ShownBlock shown={JSON.parse(payload) as Shown} />;
  } catch {
    return null;
  }
}
