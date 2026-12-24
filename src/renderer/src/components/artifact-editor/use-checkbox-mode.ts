import { useEffect } from 'preact/hooks';
import type { RefObject } from 'preact';

/** The editor sets a checkbox's state only as it draws it, so those already drawn are told of a change of mode here. */
export function useCheckboxMode(body: RefObject<HTMLElement | null>, isReadOnly: boolean) {
  useEffect(() => {
    for (const checkbox of body.current?.querySelectorAll<HTMLInputElement>('.pengy-editor input[type="checkbox"]') ?? []) {
      checkbox.disabled = isReadOnly;
    }
  }, [isReadOnly, body]);
}
