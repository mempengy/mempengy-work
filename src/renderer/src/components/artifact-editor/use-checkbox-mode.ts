import { useEffect } from 'preact/hooks';
import type { RefObject } from 'preact';

/** The editor sets a checkbox's state only as it draws it, so those already drawn are told of read-only or claim-locked state here. */
export function useCheckboxMode(body: RefObject<HTMLElement | null>, isReadOnly: boolean, lockedBlockIds?: ReadonlySet<string>) {
  const lockedSignature = lockedBlockIds ? [...lockedBlockIds].sort().join('|') : '';

  useEffect(() => {
    for (const checkbox of body.current?.querySelectorAll<HTMLInputElement>('.pengy-editor input[type="checkbox"]') ?? []) {
      const blockElement = checkbox.closest<HTMLElement>('.bn-block-outer[data-id]');
      const isLocked = Boolean(blockElement?.dataset.id && lockedBlockIds?.has(blockElement.dataset.id));
      checkbox.disabled = isReadOnly || isLocked;
    }
    // oxlint-disable-next-line react/exhaustive-deps -- lockedSignature tracks lockedBlockIds contents
  }, [isReadOnly, body, lockedSignature]);
}
