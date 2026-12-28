import { useEffect, useState } from 'preact/hooks';
import type { GitCredentialDraft, GitCredentialInfo, GitCredentialsView } from '@mempengy/shared/ipc/settings';
import { errorMessage } from '@mempengy/shared/errors';
import { api } from '@/api';
import { notice } from '@/state';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { copy } from '@mempengy/themes/active';

type Kind = GitCredentialInfo['kind'];

const DEFAULT_HOSTS: Record<Kind, string> = { github: 'github.com', gitlab: 'gitlab.com', password: '' };

function CredentialRow({
  credential,
  view,
  isBusy,
  onRemove,
  onToggle
}: {
  credential: GitCredentialInfo;
  view: GitCredentialsView;
  isBusy: boolean;
  onRemove: () => void;
  onToggle: () => void;
}) {
  const text = copy.settings.advanced.git;

  return (
    <div class="enter rounded-lg border bg-card px-3.5 py-3">
      <div class="flex items-center gap-3">
        <span class="min-w-0 flex-1 break-words text-xs">
          {credential.label}
          <span class="ml-2 text-muted-foreground">
            {credential.host}
            {credential.pathPrefix ? `/${text.forPaths(credential.pathPrefix.replace(/\/+$/, ''))}` : ''}
          </span>
        </span>
        <Button size="sm" variant="outline" disabled={isBusy} onClick={onRemove}>
          {text.remove}
        </Button>
      </div>
      {credential.needsSignIn && <p class="mt-1.5 text-xs text-destructive">{text.needsSignIn}</p>}
      {view.isApprovalRequired && (
        <label class="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          <input type="checkbox" checked={!credential.isAutoApproved} disabled={isBusy} onChange={onToggle} />
          {text.askFirst}
        </label>
      )}
    </div>
  );
}

/** The form that saves a credential. The secret goes to the server and is cleared from the page. */
function AddCredentialForm({ isBusy, onAdd }: { isBusy: boolean; onAdd: (draft: GitCredentialDraft) => Promise<void> }) {
  const text = copy.settings.advanced.git;
  const [kind, setKind] = useState<Kind>('github');
  const [label, setLabel] = useState('');
  const [host, setHost] = useState(DEFAULT_HOSTS.github);
  const [pathPrefix, setPathPrefix] = useState('');
  const [username, setUsername] = useState('');
  const [secret, setSecret] = useState('');
  const read = (e: Event) => (e.target as HTMLInputElement).value;
  const chooseKind = (next: Kind) => {
    setKind(next);
    setHost(DEFAULT_HOSTS[next]);
  };

  return (
    <div class="space-y-2 rounded-lg border bg-card px-3.5 py-3">
      <select
        class="h-8 w-full rounded-md border bg-background px-2 text-xs"
        value={kind}
        onChange={(e) => chooseKind((e.target as HTMLSelectElement).value as Kind)}
      >
        {(Object.keys(text.kind) as Kind[]).map((option) => (
          <option key={option} value={option}>
            {text.kind[option]}
          </option>
        ))}
      </select>
      <Input value={label} placeholder={text.labelPlaceholder} aria-label={text.label} onInput={(e) => setLabel(read(e))} />
      <Input value={host} placeholder={text.hostPlaceholder} aria-label={text.host} onInput={(e) => setHost(read(e))} />
      <Input value={pathPrefix} placeholder={text.pathPlaceholder} aria-label={text.path} onInput={(e) => setPathPrefix(read(e))} />
      {kind === 'password' && <Input value={username} placeholder={text.username} aria-label={text.username} onInput={(e) => setUsername(read(e))} />}
      <Input
        type="password"
        autocomplete="off"
        value={secret}
        placeholder={text.secret[kind]}
        aria-label={text.secret[kind]}
        onInput={(e) => setSecret(read(e))}
      />
      <Button
        size="sm"
        disabled={isBusy || !label.trim() || !host.trim() || !secret}
        onClick={() =>
          void onAdd({ label: label.trim(), kind, host: host.trim(), pathPrefix: pathPrefix.trim(), username: username.trim(), secret }).then(() => {
            setLabel('');
            setPathPrefix('');
            setUsername('');
            setSecret('');
          })
        }
      >
        {text.add}
      </Button>
    </div>
  );
}

/** What used the credentials lately, newest first. */
function RecentUses({ uses }: { uses: GitCredentialsView['uses'] }) {
  const text = copy.settings.advanced.git;
  if (uses.length === 0) {
    return <p class="text-xs text-muted-foreground">{text.noUses}</p>;
  }

  return (
    <ul class="space-y-1 text-xs text-muted-foreground">
      {uses.slice(0, 8).map((use) => (
        <li key={`${use.at}-${use.path}`} class="break-all">
          {text.outcome[use.outcome] ?? use.outcome}: {use.method} {use.host}
          {use.path}
        </li>
      ))}
    </ul>
  );
}

/** The person's saved git credentials: add, remove, whether chats must ask first, and what used them lately. */
export function GitCredentialsSection() {
  const text = copy.settings.advanced.git;
  const [view, setView] = useState<GitCredentialsView | null>(null);
  const [isBusy, setBusy] = useState(false);
  const attempt = async (work: () => Promise<void>) => {
    setBusy(true);
    try {
      await work();
      notice.value = null;
    } catch (e) {
      notice.value = errorMessage(e);
    } finally {
      setBusy(false);
    }
  };

  const refresh = async () => setView(await api.gitCredentials.list());

  useEffect(() => {
    void attempt(refresh);
  }, []);

  if (!view) {
    return null;
  }

  return (
    <section>
      <h4 class="text-[13px] font-medium">{text.title}</h4>
      <p class="mt-0.5 text-xs text-muted-foreground">{text.detail}</p>
      {!view.isApprovalRequired && <p class="mt-1 text-xs text-muted-foreground">{text.approvalOffByAdmin}</p>}
      {view.allowedHosts.length > 0 && <p class="mt-1 text-xs text-muted-foreground">{text.onlyHosts(view.allowedHosts.join(', '))}</p>}
      <div class="mt-3 space-y-2">
        {view.credentials.length === 0 && <p class="text-xs text-muted-foreground">{text.none}</p>}
        {view.credentials.map((credential) => (
          <CredentialRow
            key={credential.id}
            credential={credential}
            view={view}
            isBusy={isBusy}
            onRemove={() =>
              void attempt(async () => {
                await api.gitCredentials.remove(credential.id);
                await refresh();
              })
            }
            onToggle={() =>
              void attempt(async () => {
                await api.gitCredentials.setAutoApproved(credential.id, !credential.isAutoApproved);
                await refresh();
              })
            }
          />
        ))}
        {view.canAdd ? (
          <AddCredentialForm
            isBusy={isBusy}
            onAdd={(draft) =>
              attempt(async () => {
                await api.gitCredentials.add(draft);
                await refresh();
              })
            }
          />
        ) : (
          <p class="text-xs text-muted-foreground">{view.reason}</p>
        )}
        <h5 class="pt-2 text-xs font-medium">{text.recent}</h5>
        <RecentUses uses={view.uses} />
      </div>
    </section>
  );
}
