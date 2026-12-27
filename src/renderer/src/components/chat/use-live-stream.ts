import type { RefObject } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { api } from '@/api';
import { frameKey, lastFrames } from '@/state/previews';
import { supportsNativeCapture } from '@/surface';
import type { CaptureSource } from '../../../../shared/capture';

/** The most a stream is asked for: enough for the larger preview on a sharp screen. */
const MAX_SIDE = 960;
const FRAME_RATE = 10;
/** A tab that has not been drawn yet cannot be streamed, so it is asked for again. */
const RETRY_MS = 1000;

/** Whether the element is on the screen: in view, in a window that is not hidden. */
function useIsSeen(ref: RefObject<HTMLElement | null>) {
  const [isInView, setInView] = useState(true);
  const [isPageHidden, setPageHidden] = useState(document.hidden);
  useEffect(() => {
    const element = ref.current;
    const observer = new IntersectionObserver(([entry]) => setInView(entry.isIntersecting));
    if (element) {
      observer.observe(element);
    }

    const update = () => setPageHidden(document.hidden);
    document.addEventListener('visibilitychange', update);

    return () => {
      observer.disconnect();
      document.removeEventListener('visibilitychange', update);
    };
  }, [ref]);

  return isInView && !isPageHidden;
}

/** A copy of the frame being shown, or undefined when there is none. */
function snapshot(video: HTMLVideoElement): string | undefined {
  if (!video.videoWidth) {
    return undefined;
  }

  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth;
  canvas.height = video.videoHeight;
  canvas.getContext('2d')?.drawImage(video, 0, 0);

  return canvas.toDataURL('image/jpeg', 0.7);
}

/** The main process is told one source at a time, so two cards cannot get each other's. */
let turn: Promise<unknown> = Promise.resolve();

function openStream(source: CaptureSource): Promise<MediaStream> {
  const opened = turn.then(async () => {
    await api.capture.choose(source);

    return navigator.mediaDevices.getDisplayMedia({
      audio: false,
      video: { frameRate: { max: FRAME_RATE }, width: { max: MAX_SIDE }, height: { max: MAX_SIDE } }
    });
  });
  turn = opened.catch(() => {});

  return opened;
}

/** Plays the source into the video until the returned function is called, which gives back the last frame. */
function play(element: HTMLVideoElement, source: CaptureSource) {
  let stream: MediaStream | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let isOver = false;
  const start = async () => {
    try {
      const opened = await openStream(source);
      if (isOver) {
        return opened.getTracks().forEach((track) => track.stop());
      }

      stream = opened;
      element.srcObject = opened;
      await element.play();
    } catch (e) {
      console.debug('[preview] Could not stream yet:', e);
      if (!isOver) {
        retry = setTimeout(() => void start(), RETRY_MS);
      }
    }
  };

  void start();

  return () => {
    isOver = true;
    clearTimeout(retry);
    const frame = snapshot(element);
    stream?.getTracks().forEach((track) => track.stop());
    element.srcObject = null;

    return frame;
  };
}

/**
 * Streams what the agent works in into the video, while the card is seen. The last frame is kept when the stream stops. Returns
 * whether the video has a frame to show.
 */
export function useLiveStream(
  card: RefObject<HTMLElement | null>,
  video: RefObject<HTMLVideoElement | null>,
  threadId: string,
  source: CaptureSource | undefined
) {
  const [hasFrame, setHasFrame] = useState(false);
  const isSeen = useIsSeen(card);
  const kind = source?.kind;
  const target = source?.kind === 'window' ? source.windowId : source?.tabId;

  useEffect(() => {
    const element = video.current;
    // Only Electron's main process intercepts `getDisplayMedia`; a browser tab would prompt the user to share their screen.
    if (!element || target === undefined || !isSeen || !supportsNativeCapture()) {
      return;
    }

    const shown = () => setHasFrame(true);
    element.addEventListener('loadeddata', shown);
    const stop = play(element, kind === 'window' ? { kind, windowId: Number(target) } : { kind: 'tab', tabId: String(target) });

    return () => {
      element.removeEventListener('loadeddata', shown);
      const frame = stop();
      if (frame) {
        lastFrames.value = { ...lastFrames.value, [frameKey(threadId, target)]: frame };
      }

      setHasFrame(false);
    };
  }, [video, threadId, kind, target, isSeen]);

  return hasFrame;
}
