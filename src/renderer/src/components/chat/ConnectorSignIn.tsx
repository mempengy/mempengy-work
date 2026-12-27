import { useEffect, useState } from 'preact/hooks';
import { invokeAtPlace } from '../../api';
import { placeOf } from '../../state/library';
import { guarded } from '../../state/notice';
import { copy } from '../../../../themes/active';
import { Button } from '../ui/button';

export function ConnectorSignIn({ id }: { id: string | null }) {
  const [names, setNames] = useState<string[]>([]);
  const [signing, setSigning] = useState<string | null>(null);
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
        <div key={name} class="enter mx-auto my-2 flex items-center gap-3 rounded-lg border bg-card p-3 text-sm">
          {copy.sidebar.footer.resumeConnector(name)}
          <Button size="sm" disabled={!!signing} onClick={() => void signIn(name)}>
            {signing === name ? copy.sidebar.footer.signingIn : copy.sidebar.footer.signIn}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void guarded(invokeAtPlace(placeOf(id), 'mcp:cancelsignin', name))}>
            {copy.common.cancel}
          </Button>
        </div>
      ))}
    </>
  );
}
