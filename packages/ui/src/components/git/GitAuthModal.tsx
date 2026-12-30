import { ChevronDown, Copy, ExternalLink, Loader2 } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import type { GitCredentialInfo, GitOAuthFlowStart } from '@mempengy/shared/ipc/settings';
import { errorMessage } from '@mempengy/shared/errors';
import { apiAtPlace } from '@/api';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';
import { Button } from '../ui/button';
import { Modal } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { AnimatedCheck, Collapse } from '../ui/motion';
import { onGitCredentialEvent } from './git-events';

export type GitProviderKind = GitCredentialInfo['kind'];
type AuthMethodTab = 'oauth' | 'pat' | 'client_id';

export interface GitAuthModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Target host place (`null` = local Desktop or Web host; string = connected Cloud place ID). */
  placeId: string | null;
  initialKind?: GitProviderKind;
  initialHost?: string;
  /** Existing credential to reconnect / rotate in place. */
  reconnectCredential?: GitCredentialInfo | null;
  allowedHosts?: readonly string[];
  gitlabRedirectUri?: string;
  isApprovalRequired?: boolean;
  onConnected?: (credential?: GitCredentialInfo) => void;
}

const DEFAULT_HOSTS: Record<GitProviderKind, string> = {
  github: 'github.com',
  gitlab: 'gitlab.com',
  password: ''
};

function tokenCreationUrl(kind: GitProviderKind, host: string): string | null {
  const cleanHost = host
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');
  if (kind === 'github') {
    return `https://${cleanHost || 'github.com'}/settings/personal-access-tokens/new`;
  }

  if (kind === 'gitlab') {
    return `https://${cleanHost || 'gitlab.com'}/-/user_settings/personal_access_tokens`;
  }

  return null;
}

export function GitAuthModal({
  open,
  onOpenChange,
  placeId,
  initialKind = 'github',
  initialHost,
  reconnectCredential,
  allowedHosts = [],
  gitlabRedirectUri = 'http://127.0.0.1:43821/callback',
  isApprovalRequired = false,
  onConnected
}: GitAuthModalProps) {
  const text = copy.settings.advanced.git;
  const scopedApi = apiAtPlace(placeId);
  const isReconnect = Boolean(reconnectCredential);

  const [kind, setKind] = useState<GitProviderKind>(reconnectCredential?.kind ?? initialKind);
  const [method, setMethod] = useState<AuthMethodTab>(initialKind === 'password' ? 'pat' : 'oauth');
  const [host, setHost] = useState(reconnectCredential?.host ?? initialHost ?? DEFAULT_HOSTS[initialKind]);
  const [label, setLabel] = useState(reconnectCredential?.label ?? '');
  const [pathPrefix, setPathPrefix] = useState(reconnectCredential?.pathPrefix?.replace(/\/+$/, '') ?? '');
  const [username, setUsername] = useState(reconnectCredential?.username ?? '');
  const [secret, setSecret] = useState('');
  const [clientId, setClientId] = useState(reconnectCredential?.clientId ?? '');
  const [isAutoApproved, setAutoApproved] = useState(reconnectCredential?.isAutoApproved ?? false);
  const [isScopeOpen, setScopeOpen] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [patReason, setPatReason] = useState<string | null>(null);
  const [flow, setFlow] = useState<GitOAuthFlowStart | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<'code' | 'url' | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }

    const nextKind = reconnectCredential?.kind ?? initialKind;
    const nextHost = reconnectCredential?.host ?? initialHost ?? (allowedHosts.length === 1 ? allowedHosts[0] : DEFAULT_HOSTS[nextKind]);
    setKind(nextKind);
    setMethod(nextKind === 'password' ? 'pat' : 'oauth');
    setHost(nextHost);
    setLabel(reconnectCredential?.label ?? '');
    setPathPrefix(reconnectCredential?.pathPrefix?.replace(/\/+$/, '') ?? '');
    setUsername(reconnectCredential?.username ?? '');
    setSecret('');
    setClientId(reconnectCredential?.clientId ?? '');
    setAutoApproved(reconnectCredential?.isAutoApproved ?? false);
    setScopeOpen(Boolean(reconnectCredential?.pathPrefix));
    setErrorText(null);
    setPatReason(null);
    setFlow(null);
  }, [open, initialKind, initialHost, reconnectCredential, allowedHosts]);

  useEffect(() => {
    if (!open || !flow?.flowId) {
      return;
    }

    return onGitCredentialEvent(placeId, {
      onFlow: (event) => {
        if (event.flowId !== flow.flowId) {
          return;
        }

        if (event.status === 'completed') {
          setFlow(null);
          onConnected?.(event.credential);
          onOpenChange(false);
        } else {
          setFlow(null);
          setErrorText(event.error || 'Sign-in failed.');
        }
      }
    });
  }, [open, flow?.flowId, placeId, onConnected, onOpenChange]);

  const handleClose = () => {
    if (flow?.flowId) {
      void scopedApi.gitCredentials.cancelOAuth(flow.flowId).catch(() => undefined);
    }

    setFlow(null);
    onOpenChange(false);
  };

  const selectKind = (next: GitProviderKind) => {
    setKind(next);
    setErrorText(null);
    setPatReason(null);
    if (next === 'password') {
      setMethod('pat');
    } else if (method === 'client_id' && next !== 'gitlab') {
      setMethod('oauth');
    }

    if (!isReconnect) {
      setHost(allowedHosts.length === 1 ? allowedHosts[0] : DEFAULT_HOSTS[next]);
    }
  };

  const isSelfHostedGitLab = kind === 'gitlab' && host.trim().toLowerCase() !== 'gitlab.com' && host.trim().length > 0;
  const isOAuth = kind !== 'password' && (method === 'oauth' || method === 'client_id');

  const copyText = (value: string, target: 'code' | 'url') => {
    void navigator.clipboard.writeText(value);
    setCopiedTarget(target);
    setTimeout(() => setCopiedTarget(null), 1500);
  };

  const startOAuth = async () => {
    setBusy(true);
    setErrorText(null);
    setPatReason(null);
    try {
      const normalizedHost = host.trim() || DEFAULT_HOSTS[kind];
      const started = await scopedApi.gitCredentials.startOAuth({
        kind: kind === 'gitlab' ? 'gitlab' : 'github',
        host: normalizedHost,
        baseUrl: kind === 'gitlab' && normalizedHost ? (normalizedHost.includes('://') ? normalizedHost : `https://${normalizedHost}`) : undefined,
        label: label.trim() || undefined,
        pathPrefix: pathPrefix.trim() || undefined,
        clientId: method === 'client_id' && clientId.trim() ? clientId.trim() : undefined,
        credentialId: reconnectCredential?.id
      });
      if (started.kind === 'pat_required') {
        setMethod('pat');
        setPatReason(started.reason ?? null);
      } else {
        setFlow(started);
      }
    } catch (e) {
      setErrorText(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const submitToken = async () => {
    setBusy(true);
    setErrorText(null);
    try {
      const normalizedHost = host.trim() || DEFAULT_HOSTS[kind];
      let saved: GitCredentialInfo;
      if (reconnectCredential) {
        saved = await scopedApi.gitCredentials.update(reconnectCredential.id, {
          label: label.trim() || reconnectCredential.label,
          pathPrefix: pathPrefix.trim(),
          username: kind === 'password' ? username.trim() : undefined,
          secret: secret.trim(),
          isAutoApproved,
          shouldVerify: kind !== 'password'
        });
      } else {
        const effectiveLabel = label.trim() || (kind === 'github' ? 'GitHub' : kind === 'gitlab' ? normalizedHost : normalizedHost);
        saved = await scopedApi.gitCredentials.add({
          label: effectiveLabel,
          kind,
          host: normalizedHost,
          baseUrl: kind === 'gitlab' && normalizedHost ? (normalizedHost.includes('://') ? normalizedHost : `https://${normalizedHost}`) : undefined,
          pathPrefix: pathPrefix.trim(),
          username: kind === 'password' ? username.trim() : undefined,
          secret: secret.trim(),
          isAutoApproved,
          shouldVerify: kind !== 'password'
        });
      }

      onConnected?.(saved);
      onOpenChange(false);
    } catch (e) {
      setErrorText(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = isOAuth
    ? !isBusy && Boolean(host.trim() || kind === 'github') && (method !== 'client_id' || Boolean(clientId.trim()))
    : !isBusy && Boolean(host.trim()) && Boolean(secret.trim()) && (kind !== 'password' || Boolean(username.trim()));

  const createLink = tokenCreationUrl(kind, host);

  return (
    <Modal
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleClose();
        }
      }}
      title={text.modalTitle(kind, isReconnect)}
      description={text.modalDescription}
      class="w-[460px]"
      footer={
        <>
          <span class="flex-1" />
          <Button type="button" variant="outline" onClick={handleClose}>
            {copy.common.cancel}
          </Button>
          {!flow && (
            <Button type="button" disabled={!canSubmit} onClick={() => void (isOAuth ? startOAuth() : submitToken())}>
              {isBusy && <Loader2 size={13} class="animate-spin" />}
              {isOAuth ? text.continueBrowser : kind === 'password' ? text.add : text.verifyAndSave}
            </Button>
          )}
        </>
      }
    >
      <div class="space-y-3.5 text-[13px]">
        {!isReconnect && !flow && (
          <div class="grid grid-cols-3 gap-1 rounded-lg bg-secondary p-1">
            {(['github', 'gitlab', 'password'] as const).map((option) => (
              <button
                key={option}
                type="button"
                class={cn(
                  'rounded-md py-1.5 text-xs font-medium transition-colors',
                  kind === option ? 'bg-card text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground'
                )}
                onClick={() => selectKind(option)}
              >
                {text.kind[option]}
              </button>
            ))}
          </div>
        )}

        <Collapse open={!flow && kind !== 'password'}>
          <div class="flex flex-wrap items-center gap-1.5 border-b pb-3">
            <button
              type="button"
              class={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                method === 'oauth' ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground'
              )}
              onClick={() => {
                setMethod('oauth');
                setPatReason(null);
                setErrorText(null);
              }}
            >
              {text.methodChoice.oauth}
            </button>
            <button
              type="button"
              class={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                method === 'pat' ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground'
              )}
              onClick={() => {
                setMethod('pat');
                setErrorText(null);
              }}
            >
              {text.methodChoice.pat}
            </button>
            {isSelfHostedGitLab && (
              <button
                type="button"
                class={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  method === 'client_id' ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground'
                )}
                onClick={() => {
                  setMethod('client_id');
                  setPatReason(null);
                  setErrorText(null);
                }}
              >
                {text.methodChoice.clientId}
              </button>
            )}
          </div>
        </Collapse>

        <Collapse open={!flow && (kind !== 'github' || isReconnect)}>
          <div class="space-y-1">
            <Label>{text.host}</Label>
            <Input
              value={host}
              disabled={isReconnect}
              placeholder={kind === 'gitlab' ? text.gitlabHostPlaceholder : text.hostPlaceholder}
              class="font-mono text-xs"
              onInput={(e) => setHost((e.target as HTMLInputElement).value)}
            />
          </div>
        </Collapse>

        <Collapse open={!flow && isOAuth}>
          <div class="space-y-3">
            <div class="rounded-lg border bg-muted/40 px-3.5 py-3 text-xs text-muted-foreground">
              {kind === 'gitlab' ? text.oauthIntro.gitlab : text.oauthIntro.github}
            </div>
            {method === 'client_id' && (
              <div class="space-y-2.5">
                <div class="space-y-1">
                  <Label>{text.clientIdLabel}</Label>
                  <Input
                    value={clientId}
                    placeholder={text.clientIdPlaceholder}
                    class="font-mono text-xs"
                    onInput={(e) => setClientId((e.target as HTMLInputElement).value)}
                  />
                  <p class="text-xs text-muted-foreground">{text.clientIdHint}</p>
                </div>
                <div class="space-y-1.5 rounded-lg border bg-muted/40 p-2.5">
                  <div class="text-xs font-medium text-muted-foreground">{text.redirectUriLabel}</div>
                  <div class="flex items-center gap-2">
                    <code class="min-w-0 flex-1 truncate font-mono text-xs">{gitlabRedirectUri}</code>
                    <Button type="button" variant="outline" size="xs" onClick={() => copyText(gitlabRedirectUri, 'url')}>
                      {copiedTarget === 'url' ? <AnimatedCheck size={12} class="text-success" /> : <Copy size={12} />}
                      {copiedTarget === 'url' ? text.copied : text.copyUrl}
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </Collapse>

        <Collapse open={!flow && !isOAuth}>
          <div class="space-y-3">
            {patReason && <div class="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">{patReason}</div>}
            {kind === 'password' && (
              <div class="space-y-1">
                <Label>{text.username}</Label>
                <Input value={username} placeholder={text.username} onInput={(e) => setUsername((e.target as HTMLInputElement).value)} />
              </div>
            )}
            <div class="space-y-1">
              <div class="flex items-center justify-between gap-2">
                <Label>{text.secret[kind]}</Label>
                {createLink && (
                  <a href={createLink} target="_blank" rel="noreferrer" class="inline-flex items-center gap-1 text-xs text-primary hover:underline">
                    {text.createTokenLink}
                    <ExternalLink size={11} />
                  </a>
                )}
              </div>
              <Input
                type="password"
                autocomplete="off"
                value={secret}
                placeholder={text.secretPlaceholder[kind]}
                class="font-mono text-xs"
                onInput={(e) => setSecret((e.target as HTMLInputElement).value)}
              />
              <p class="text-xs text-muted-foreground">{text.tokenHint[kind]}</p>
            </div>
            <div class="space-y-1">
              <Label>{text.label}</Label>
              <Input value={label} placeholder={text.labelPlaceholder} onInput={(e) => setLabel((e.target as HTMLInputElement).value)} />
            </div>
          </div>
        </Collapse>

        <Collapse open={!flow}>
          <div class="rounded-lg border">
            <button
              type="button"
              class="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-medium text-muted-foreground hover:text-foreground"
              onClick={() => setScopeOpen((prev) => !prev)}
            >
              <span>{text.scopeDisclosure}</span>
              <ChevronDown size={13} class={cn('transition-transform duration-200', isScopeOpen && 'rotate-180')} />
            </button>
            <Collapse open={isScopeOpen}>
              <div class="space-y-2.5 border-t px-3 py-2.5">
                <Input
                  value={pathPrefix}
                  placeholder={text.pathPlaceholder}
                  class="font-mono text-xs"
                  onInput={(e) => setPathPrefix((e.target as HTMLInputElement).value)}
                />
                {isApprovalRequired && (
                  <label class="flex items-center gap-2 text-xs text-muted-foreground">
                    <input type="checkbox" checked={!isAutoApproved} onChange={(e) => setAutoApproved(!(e.target as HTMLInputElement).checked)} />
                    <span>{text.askFirst}</span>
                  </label>
                )}
              </div>
            </Collapse>
          </div>
        </Collapse>

        <Collapse open={Boolean(flow)}>
          {flow && (
            <div class="space-y-3 rounded-xl border border-primary/35 bg-primary/[0.04] p-4 text-center">
              {flow.userCode && (
                <div class="space-y-2">
                  <div class="text-xs text-muted-foreground">{text.enterCode}</div>
                  <div class="font-mono text-xl font-bold tracking-widest text-foreground">{flow.userCode}</div>
                  <div class="flex justify-center gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => copyText(flow.userCode!, 'code')}>
                      {copiedTarget === 'code' ? <AnimatedCheck size={12} class="text-success" /> : <Copy size={12} />}
                      {copiedTarget === 'code' ? text.copied : text.copyCode}
                    </Button>
                    {flow.verificationUri && (
                      <Button type="button" variant="outline" size="sm" asChild>
                        <a href={flow.verificationUri} target="_blank" rel="noreferrer">
                          <ExternalLink size={12} />
                          {text.openBrowser}
                        </a>
                      </Button>
                    )}
                  </div>
                </div>
              )}
              <div class="flex items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 size={14} class="animate-spin text-primary" />
                <span>{text.waitingBrowser}</span>
              </div>
            </div>
          )}
        </Collapse>

        <Collapse open={Boolean(errorText)}>
          {errorText && <div class="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">{errorText}</div>}
        </Collapse>
      </div>
    </Modal>
  );
}
