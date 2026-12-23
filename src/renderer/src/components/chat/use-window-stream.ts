import type { RefObject } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { lastFrames } from '@/state/computer';

/** The most the stream is asked for: enough for the larger preview on a sharp screen. */
const MAX_SIDE = 960;
const FRAME_RATE = 10;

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

/**
 * Plays the window being worked in into the video, while the card is seen. The main process picks the window. The last frame is
 * kept under `key` when the stream stops.
 */
export function useWindowStream(card: RefObject<HTMLElement | null>, video: RefObject<HTMLVideoElement | null>, key: string | undefined) {
  const [hasFrame, setHasFrame] = useState(false);
  const isSeen = useIsSeen(card);

  useEffect(() => {
    const element = video.current;
    // A browser tab has no main process to pick the window, and would ask the user to share their screen.
    if (!element || !key || !isSeen || !window.pengy) {
      return;
    }

    let stream: MediaStream | undefined;
    let isOver = false;
    const shown = () => setHasFrame(true);
    element.addEventListener('loadeddata', shown);
    navigator.mediaDevices
      .getDisplayMedia({ audio: false, video: { frameRate: { max: FRAME_RATE }, width: { max: MAX_SIDE }, height: { max: MAX_SIDE } } })
      .then((opened) => {
        stream = opened;
        if (isOver) {
          return opened.getTracks().forEach((track) => track.stop());
        }

        element.srcObject = opened;

        return element.play();
      })
      .catch((e) => console.warn('[computer] Could not stream the window:', e));

    return () => {
      isOver = true;
      element.removeEventListener('loadeddata', shown);
      const frame = snapshot(element);
      if (frame) {
        lastFrames.value = { ...lastFrames.value, [key]: frame };
      }

      stream?.getTracks().forEach((track) => track.stop());
      element.srcObject = null;
      setHasFrame(false);
    };
  }, [video, key, isSeen]);

  return hasFrame;
}
