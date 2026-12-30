import { KeyRound, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { invokeAtPlace } from '../../api';
import { placeOf } from '../../state/library';
import { guarded } from '../../state/notice';
import { copy } from '@mempengy/themes/active';
import { Button } from '../ui/button';

export function ConnectorSignIn({ id }: { id: string | null }) {
  const [names, setNames] = useState<string[]>([]);
  const [signing, setSigning] = useState<string | null>(null);
  const words = copy.sidebar.footer;
  useEffect(() => {
    setNames([]);
    if (!id) {
      return;
    }

    const changes = new Map<string, boolean>();
    const off = window.pengy?.on('mcp:waiting', ({ threadId, name, waiting }) => {
      if (threadId === id) {
        changes.set(name, waiting);
        setNames((current) => (waiting ? [...new Set([...current, name])] : current.filter((item) => item !== name)));
      }
    });
    let active = true;
    const restore = () => {
      changes.clear();
      void invokeAtPlace(placeOf(id), 'mcp:pending', id)
        .then((pending) => {
          if (active) {
            const current = new Set(pending);
            for (const [name, waiting] of changes) {
              if (waiting) {
                current.add(name);
              } else {
                current.delete(name);
              }
            }

            setNames([...current]);
          }
        })
        .catch(() => undefined);
    };

    const offStatus = window.pengy?.on('places:status', ({ placeId, status }) => {
      if (placeOf(id) === placeId && status === 'connected') {
        restore();
      }
    });
    restore();

    return () => {
      active = false;
      off?.();
      offStatus?.();
    };
  }, [id]);

  const signIn = async (name: string) => {
    setSigning(name);
    await guarded(invokeAtPlace(placeOf(id), 'mcp:signin', name));
    setSigning(null);
  };

  return (
    <>
      {names.map((name) => (
        <div key={name} className="enter mx-auto my-2 flex w-full max-w-3xl flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3 shadow-card">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg border bg-secondary text-warning">
            <KeyRound size={15} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] font-medium text-foreground">{words.connectorAuthTitle}</div>
            <div className="text-xs text-muted-foreground">{words.connectorAuthHint(name)}</div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => void guarded(invokeAtPlace(placeOf(id), 'mcp:cancelsignin', name))}>
              {copy.common.cancel}
            </Button>
            <Button size="sm" disabled={!!signing} onClick={() => void signIn(name)}>
              {signing === name ? (
                <>
                  <Loader2 size={13} className="animate-spin" />
                  {words.signingIn}
                </>
              ) : (
                words.signIn
              )}
            </Button>
          </div>
        </div>
      ))}
    </>
  );
}
