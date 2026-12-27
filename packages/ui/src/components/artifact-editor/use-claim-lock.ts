import { useEffect, useRef, useState } from 'preact/hooks';
import { claimsOn } from '../../actors/looks';
import type { Claim } from '../../chat-slots';
import { claimLockKey, createClaimLockPlugin, findLockedBlockIds } from '../doc-editor/claim-lock';
import type { DocEditor } from './use-doc-content';

const BLOCKED_NOTICE_MS = 4000;

type Options = {
  editor: DocEditor;
  threadId: string | null;
  docId: number;
  has: boolean;
};

/** Blocks user edits inside agent-claimed sections/blocks until manually released, and surfaces a transient notice if the user tries to edit one. */
export function useClaimLock({ editor, threadId, docId, has }: Options) {
  const claims = claimsOn(threadId, docId);
  const claimsRef = useRef<readonly Claim[]>(claims);
  claimsRef.current = claims;

  const [blockedClaim, setBlockedClaim] = useState<Claim | null>(null);
  const clearTimer = useRef<number | undefined>(undefined);

  const isPageLocked = claims.some((claim) => claim.part === 'page');
  const claimsSignature = claims.map((claim) => `${claim.part}:${claim.blockId ?? ''}:${claim.actor}`).join('|');

  useEffect(() => {
    if (!has) {
      return;
    }

    const view = editor.prosemirrorView;
    if (!view) {
      return;
    }

    const handleBlocked = (claim: Claim) => {
      setBlockedClaim(claim);
      window.clearTimeout(clearTimer.current);
      clearTimer.current = window.setTimeout(() => setBlockedClaim(null), BLOCKED_NOTICE_MS);
    };

    const plugin = createClaimLockPlugin(() => claimsRef.current, handleBlocked);
    const otherPlugins = view.state.plugins.filter((existing) => existing.spec.key !== claimLockKey);
    view.updateState(view.state.reconfigure({ plugins: [...otherPlugins, plugin] }));

    return () => {
      window.clearTimeout(clearTimer.current);
      const currentView = editor.prosemirrorView;
      if (!currentView) {
        return;
      }

      const remaining = currentView.state.plugins.filter((existing) => existing !== plugin);
      if (remaining.length !== currentView.state.plugins.length) {
        currentView.updateState(currentView.state.reconfigure({ plugins: remaining }));
      }
    };
    // oxlint-disable-next-line react/exhaustive-deps -- editor instance is stable for the lifetime of the view
  }, [has, docId]);

  useEffect(() => {
    if (!blockedClaim) {
      return;
    }

    const isStillClaimed = claims.some((claim) => claim.part === blockedClaim.part && claim.actor === blockedClaim.actor);
    if (!isStillClaimed) {
      window.clearTimeout(clearTimer.current);
      setBlockedClaim(null);
    }
    // oxlint-disable-next-line react/exhaustive-deps -- claimsSignature tracks active claim changes
  }, [claimsSignature, blockedClaim]);

  const doc = editor.prosemirrorView?.state.doc;
  const lockedBlockIds = doc && claims.length ? findLockedBlockIds(doc, claims) : new Set<string>();

  return { isPageLocked, lockedBlockIds, blockedClaim };
}
