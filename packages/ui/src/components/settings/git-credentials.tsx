import { ChevronDown, Plus, RefreshCw, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { GitCredentialInfo, GitCredentialsView } from '@mempengy/shared/ipc/settings';
import { errorMessage } from '@mempengy/shared/errors';
import { notice } from '@/state';
import { useSettingsScope } from '@/state/settings-scope';
import { hasRepositoryProjects } from '@/state/project-source';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Collapse } from '../ui/motion';
import { Switch } from '../ui/switch';
import { Card, ConfirmRemove } from './shared';
import { GitAuthModal, type GitProviderKind } from '../git/GitAuthModal';
import { GitProviderIcon } from '../git/GitProviderIcon';
import { formatGitUseActivity, onGitCredentialEvent } from '../git/git-events';

function CredentialCard({
  credential,
  view,
  isCloudScope,
  isBusy,
  onReconnect,
  onUpdate,
  onVerify,
  onRemove,
  onToggleApproval
}: {
  credential: GitCredentialInfo;
  view: GitCredentialsView;
  isCloudScope: boolean;
  isBusy: boolean;
  onReconnect: () => void;
  onUpdate: (patch: { label: string; pathPrefix: string }) => Promise<void>;
  onVerify: () => Promise<string>;
  onRemove: () => Promise<void>;
  onToggleApproval: (isAutoApproved: boolean) => Promise<void>;
}) {
  const text = copy.settings.advanced.git;
  const [isOpen, setOpen] = useState(false);
  const [label, setLabel] = useState(credential.label);
  const [pathPrefix, setPathPrefix] = useState(credential.pathPrefix.replace(/\/+$/, ''));
  const [verifyMessage, setVerifyMessage] = useState<string | null>(null);
  const [isVerifying, setVerifying] = useState(false);
  const isDirty = label.trim() !== credential.label || pathPrefix.trim() !== credential.pathPrefix.replace(/\/+$/, '');

  useEffect(() => {
    setLabel(credential.label);
    setPathPrefix(credential.pathPrefix.replace(/\/+$/, ''));
  }, [credential.label, credential.pathPrefix]);

  const scopeSummary = credential.pathPrefix ? text.forPaths(credential.pathPrefix.replace(/\/+$/, '')) : text.allRepos;
  const statusLine = [credential.account, credential.host, scopeSummary].filter(Boolean).join(' · ');

  return (
    <Card
      avatar={<GitProviderIcon kind={credential.kind} size={15} />}
      on={!credential.needsSignIn}
      isFaulty={credential.needsSignIn}
      title={
        <span className="flex flex-wrap items-center gap-1.5">
          <span className="truncate">{credential.label}</span>
          <Badge variant={credential.needsSignIn ? 'warning' : 'success'}>{credential.needsSignIn ? text.reconnectRequired : text.connected}</Badge>
          <Badge variant="muted">{text.authMethod[credential.authMethod] ?? credential.authMethod}</Badge>
        </span>
      }
      status={<span className="truncate">{credential.needsSignIn ? text.needsSignIn : statusLine}</span>}
      actions={
        <div className="flex items-center gap-1.5">
          {credential.needsSignIn && (
            <Button size="sm" disabled={isBusy} onClick={onReconnect}>
              <RefreshCw size={12} />
              {text.reconnect}
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={isBusy} onClick={() => setOpen((prev) => !prev)}>
            {isOpen ? copy.common.close : text.manage}
          </Button>
        </div>
      }
    >
      {isOpen && (
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label>{text.label}</Label>
              <Input value={label} onChange={(e) => setLabel((e.target as HTMLInputElement).value)} />
            </div>
            <div className="space-y-1">
              <Label>{text.path}</Label>
              <Input
                value={pathPrefix}
                placeholder={text.pathPlaceholder}
                className="text-xs"
                onChange={(e) => setPathPrefix((e.target as HTMLInputElement).value)}
              />
            </div>
          </div>

          {isCloudScope && view.isApprovalRequired && (
            <div className="flex items-center justify-between gap-3 rounded-lg border bg-background px-3 py-2.5">
              <div className="min-w-0">
                <div className="font-medium text-foreground">{text.askFirst}</div>
                <div className="text-muted-foreground">{text.askFirstDetail}</div>
              </div>
              <Switch on={!credential.isAutoApproved} disabled={isBusy} label={text.askFirst} onChange={(shouldAsk) => void onToggleApproval(!shouldAsk)} />
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              {isDirty && (
                <Button size="xs" disabled={isBusy || !label.trim()} onClick={() => void onUpdate({ label: label.trim(), pathPrefix: pathPrefix.trim() })}>
                  {text.saveChanges}
                </Button>
              )}
              <Button
                size="xs"
                variant="outline"
                disabled={isBusy || isVerifying}
                onClick={() => {
                  setVerifying(true);
                  setVerifyMessage(null);
                  void onVerify()
                    .then((message) => setVerifyMessage(message))
                    .finally(() => setVerifying(false));
                }}
              >
                {text.testConnection}
              </Button>
              <Button size="xs" variant="outline" disabled={isBusy} onClick={onReconnect}>
                {text.reconnect}
              </Button>
              {verifyMessage && <span className="text-xs text-muted-foreground">{verifyMessage}</span>}
            </div>

            <ConfirmRemove label={text.disconnect} disabled={isBusy} onConfirm={() => void onRemove()} />
          </div>
        </div>
      )}
    </Card>
  );
}

function RecentActivity({ uses, credentials }: { uses: GitCredentialsView['uses']; credentials: readonly GitCredentialInfo[] }) {
  const text = copy.settings.advanced.git;
  const [isOpen, setOpen] = useState(false);
  const labelOf = (credentialId: string) => credentials.find((credential) => credential.id === credentialId)?.label ?? '';

  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <button
        type="button"
        className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent/40"
        onClick={() => setOpen((prev) => !prev)}
      >
        <span>
          {text.recent} {uses.length > 0 ? `(${uses.length})` : ''}
        </span>
        <ChevronDown size={14} className={cn('text-muted-foreground transition-transform duration-200', isOpen && 'rotate-180')} />
      </button>
      <Collapse open={isOpen}>
        <div className="border-t">
          {uses.length === 0 ? (
            <p className="px-4 py-3 text-xs text-muted-foreground">{text.noUses}</p>
          ) : (
            <ul className="divide-y text-xs">
              {uses.slice(0, 12).map((use) => {
                const { verb, repoPath } = formatGitUseActivity(use.method, use.host, use.path);
                const credLabel = labelOf(use.credentialId);

                return (
                  <li key={`${use.at}-${use.path}-${use.method}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Badge variant="muted">{verb}</Badge>
                      <span className="truncate text-foreground">{repoPath}</span>
                      {credLabel && <span className="truncate text-muted-foreground">· {credLabel}</span>}
                    </div>
                    <span className={cn(use.outcome === 'rejected' || use.outcome === 'failed' ? 'text-danger' : 'text-muted-foreground')}>
                      {text.outcome[use.outcome] ?? use.outcome}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </Collapse>
    </div>
  );
}

/** Settings → Connections → Git: unified Git providers & credentials scoped to the active Place. */
export function GitCredentialsSection() {
  const text = copy.settings.advanced.git;
  const { api: scopedApi, placeId } = useSettingsScope();
  const isCloudScope = hasRepositoryProjects(placeId);
  const [view, setView] = useState<GitCredentialsView | null>(null);
  const [isBusy, setBusy] = useState(false);
  const [modalState, setModalState] = useState<{ open: boolean; kind: GitProviderKind; isLocked?: boolean; reconnect?: GitCredentialInfo | null }>({
    open: false,
    kind: 'github',
    isLocked: false,
    reconnect: null
  });

  const refresh = useCallback(async () => {
    setView(await scopedApi.gitCredentials.list());
  }, [scopedApi]);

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

  useEffect(() => {
    void attempt(refresh);

    return onGitCredentialEvent(placeId, { onChanged: () => void refresh().catch(() => undefined) });
  }, [placeId, refresh]);

  if (!view) {
    return null;
  }

  const hasPolicy = view.allowedHosts.length > 0 || Boolean(view.pushBranchPrefix) || (!view.isApprovalRequired && isCloudScope);

  return (
    <div className="space-y-5">
      {hasPolicy && (
        <div className="space-y-1 rounded-lg border bg-muted/40 px-3.5 py-2.5 text-xs">
          <div className="flex items-center gap-1.5 font-medium text-foreground">
            <ShieldCheck size={14} className="text-primary" />
            <span>{text.policyHeading}</span>
          </div>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
            {view.allowedHosts.length > 0 && <span>{text.onlyHosts(view.allowedHosts.join(', '))}</span>}
            {view.pushBranchPrefix && <span>{text.pushPrefix(view.pushBranchPrefix)}</span>}
            {isCloudScope && !view.isApprovalRequired && <span>{text.approvalOffByAdmin}</span>}
          </div>
        </div>
      )}

      {!view.canAdd && view.reason && <div className="rounded-lg border border-warning/35 bg-warning/10 px-3.5 py-2.5 text-xs text-warning">{view.reason}</div>}

      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <h4 className="px-0.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{text.connectedAccounts}</h4>
          {view.canAdd && (
            <Button size="sm" variant="outline" onClick={() => setModalState({ open: true, kind: 'github', isLocked: false, reconnect: null })}>
              <Plus size={13} />
              {text.addConnection}
            </Button>
          )}
        </div>

        {view.credentials.length === 0 ? (
          <div className="rounded-xl border bg-card px-4 py-6 text-center text-xs text-muted-foreground">{text.none}</div>
        ) : (
          <div className="grid gap-2.5">
            {view.credentials.map((credential) => (
              <CredentialCard
                key={credential.id}
                credential={credential}
                view={view}
                isCloudScope={isCloudScope}
                isBusy={isBusy}
                onReconnect={() => setModalState({ open: true, kind: credential.kind, reconnect: credential })}
                onUpdate={(patch) =>
                  attempt(async () => {
                    await scopedApi.gitCredentials.update(credential.id, patch);
                    await refresh();
                  })
                }
                onVerify={async () => {
                  const result = await scopedApi.gitCredentials.verify(credential.id);
                  await refresh();

                  return result.isValid ? text.verifiedAs(result.account) : (result.error ?? text.needsSignIn);
                }}
                onRemove={() =>
                  attempt(async () => {
                    await scopedApi.gitCredentials.remove(credential.id);
                    await refresh();
                  })
                }
                onToggleApproval={(isAutoApproved) =>
                  attempt(async () => {
                    await scopedApi.gitCredentials.setAutoApproved(credential.id, isAutoApproved);
                    await refresh();
                  })
                }
              />
            ))}
          </div>
        )}
      </section>

      {view.canAdd && (
        <section className="space-y-2">
          <h4 className="px-0.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{text.connectAnother}</h4>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            {(['github', 'gitlab', 'password'] as const).map((provider) => (
              <button
                key={provider}
                type="button"
                className="flex items-center gap-2.5 rounded-xl border bg-card p-3 text-left transition-colors hover:border-primary/40 hover:bg-accent/40"
                onClick={() => setModalState({ open: true, kind: provider, isLocked: true, reconnect: null })}
              >
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-secondary text-foreground">
                  <GitProviderIcon kind={provider} size={15} />
                </span>
                <span className="min-w-0">
                  <span className="block text-xs font-medium text-foreground">{text.kind[provider]}</span>
                  <span className="block truncate text-xs text-muted-foreground">{text.providerBlurb[provider]}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}

      {isCloudScope && <RecentActivity uses={view.uses} credentials={view.credentials} />}

      <GitAuthModal
        open={modalState.open}
        onOpenChange={(open) => setModalState((prev) => ({ ...prev, open }))}
        placeId={placeId}
        initialKind={modalState.kind}
        isProviderLocked={modalState.isLocked}
        reconnectCredential={modalState.reconnect}
        allowedHosts={view.allowedHosts}
        gitlabRedirectUri={view.gitlabRedirectUri}
        isApprovalRequired={view.isApprovalRequired && isCloudScope}
        onConnected={() => void refresh()}
      />
    </div>
  );
}
