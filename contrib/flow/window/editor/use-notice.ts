import { useEffect, useRef, useState } from 'preact/hooks';

/** A short message in the toolbar that goes away by itself. */
export function useNotice() {
  const [notice, setNotice] = useState('');
  const noticeTimer = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      clearTimeout(noticeTimer.current);
    },
    []
  );

  const flash = (message: string) => {
    setNotice(message);
    clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(''), 2500);
  };

  return { notice, flash };
}
