import * as RadixDialog from '@radix-ui/react-dialog';
import { ArrowRight, ChevronRight, Copy, ExternalLink, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { GitCredentialInfo, GitOAuthFlowStart } from '@mempengy/shared/ipc/settings';
import { errorMessage } from '@mempengy/shared/errors';
import { apiAtPlace } from '@/api';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';
import { Button } from '../ui/button';
import { DialogFrame } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { AnimatedCheck, Collapse } from '../ui/motion';
import { onGitCredentialEvent } from './git-events';
import { GitProviderIcon } from './GitProviderIcon';

export type GitProviderKind = GitCredentialInfo['kind'];
type AuthMethodTab = 'oauth' | 'pat';

const EMPTY_HOSTS: readonly string[] = [];

export interface GitAuthModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Target host place (`null` = local Desktop or Web host; string = connected Cloud place ID). */
  placeId: string | null;
  initialKind?: GitProviderKind;
  initialHost?: string;
  /** When true, hides the 3-provider picker and locks the modal to `initialKind` (e.g. from Code Review). */
  isProviderLocked?: boolean;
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

function DeviceCodeCells({ code }: { code: string }) {
  return (
    <div className="flex items-center justify-center gap-1.5 font-mono text-lg font-bold tracking-wider text-foreground">
      {[...code].map((char, index) =>
        char === '-' ? (
          <span key={`${index}-dash`} className="px-0.5 text-muted-foreground">
            –
          </span>
        ) : (
          <span key={`${index}-${char}`} className="grid h-10 w-8 place-items-center rounded-lg border bg-card shadow-card">
            {char}
          </span>
        )
      )}
    </div>
  );
}

export function GitAuthModal({
  open,
  onOpenChange,
  placeId,
  initialKind = 'github',
  initialHost,
  isProviderLocked = false,
  reconnectCredential,
  allowedHosts = EMPTY_HOSTS,
  gitlabRedirectUri = 'http://127.0.0.1:43821/callback',
  isApprovalRequired = false,
  onConnected
}: GitAuthModalProps) {
  const text = copy.settings.advanced.git;
  const scopedApi = apiAtPlace(placeId);
  const isReconnect = Boolean(reconnectCredential);
  const isLocked = isReconnect || isProviderLocked;

  const [kind, setKind] = useState<GitProviderKind>(reconnectCredential?.kind ?? initialKind);
  const [method, setMethod] = useState<AuthMethodTab>(initialKind === 'password' ? 'pat' : 'oauth');
  const [useCustomApp, setUseCustomApp] = useState(false);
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
  const wasOpenRef = useRef(false);

  // Initialize form state strictly on closed -> open transitions so user tab switches never reset.
  useEffect(() => {
    const isOpening = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!isOpening) {
      return;
    }

    const nextKind = reconnectCredential?.kind ?? initialKind;
    const nextHost = reconnectCredential?.host ?? initialHost ?? (allowedHosts.length === 1 ? allowedHosts[0] : DEFAULT_HOSTS[nextKind]);
    setKind(nextKind);
    setMethod(nextKind === 'password' ? 'pat' : 'oauth');
    setUseCustomApp(Boolean(reconnectCredential?.clientId));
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
    setMethod(next === 'password' ? 'pat' : 'oauth');
    setUseCustomApp(false);
    setErrorText(null);
    setPatReason(null);
    if (!isReconnect) {
      setHost(allowedHosts.length === 1 ? allowedHosts[0] : DEFAULT_HOSTS[next]);
    }
  };

  const isSelfHostedGitLab = kind === 'gitlab' && host.trim().toLowerCase() !== 'gitlab.com' && host.trim().length > 0;
  const isOAuth = kind !== 'password' && method === 'oauth';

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
        clientId: useCustomApp && clientId.trim() ? clientId.trim() : undefined,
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
        const effectiveLabel = label.trim() || (kind === 'github' ? 'GitHub' : normalizedHost);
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
    ? !isBusy && Boolean(host.trim() || kind === 'github') && (!useCustomApp || Boolean(clientId.trim()))
    : !isBusy && Boolean(host.trim()) && Boolean(secret.trim()) && (kind !== 'password' || Boolean(username.trim()));

  const createLink = tokenCreationUrl(kind, host);
  const primaryLabel = isOAuth ? text.continueWith(kind === 'gitlab' ? 'gitlab' : 'github') : kind === 'password' ? text.add : text.verifyAndSave;

  return (
    <RadixDialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleClose();
        }
      }}
    >
      <DialogFrame className="w-[400px] max-w-[92vw] overflow-hidden">
        <div className="flex items-start gap-3 px-5 pb-3.5 pt-4">
          <div className="grid size-9 shrink-0 place-items-center rounded-lg border bg-secondary text-foreground">
            <GitProviderIcon kind={kind} size={17} />
          </div>
          <div className="min-w-0 flex-1 pt-0.5">
            <RadixDialog.Title className="text-[14px] font-semibold leading-tight tracking-tight text-foreground">
              {text.modalTitle(kind, isReconnect, isLocked)}
            </RadixDialog.Title>
            <RadixDialog.Description className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{text.modalDescription}</RadixDialog.Description>
          </div>
          <RadixDialog.Close asChild>
            <Button type="button" variant="ghost" size="icon" className="-mr-1 -mt-0.5 size-7 shrink-0" aria-label={copy.common.close}>
              <X size={15} />
            </Button>
          </RadixDialog.Close>
        </div>

        <div className="space-y-3.5 px-5 pb-4 text-xs">
          {!isLocked && !flow && (
            <div className="grid grid-cols-3 gap-1.5">
              {(['github', 'gitlab', 'password'] as const).map((option) => {
                const isActive = kind === option;

                return (
                  <button
                    key={option}
                    type="button"
                    className={cn(
                      'flex items-center justify-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium transition-colors',
                      isActive
                        ? 'border border-primary bg-primary/[0.07] text-foreground'
                        : 'border bg-background/50 text-muted-foreground hover:border-foreground/25 hover:text-foreground'
                    )}
                    onClick={() => selectKind(option)}
                  >
                    <GitProviderIcon kind={option} size={14} />
                    <span className="truncate">{text.kind[option]}</span>
                  </button>
                );
              })}
            </div>
          )}

          {!flow && kind !== 'password' && (
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-secondary p-1">
              {(['oauth', 'pat'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  className={cn(
                    'rounded-md py-1.5 text-xs font-medium transition-colors',
                    method === tab ? 'bg-card text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground'
                  )}
                  onClick={() => {
                    setMethod(tab);
                    setErrorText(null);
                    if (tab === 'oauth') {
                      setPatReason(null);
                    }
                  }}
                >
                  {text.methodChoice[tab]}
                </button>
              ))}
            </div>
          )}

          {!flow && (kind !== 'github' || isReconnect) && (
            <div className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-2">
                <Label>{text.host}</Label>
                {isSelfHostedGitLab && isOAuth && (
                  <button type="button" className="text-xs font-medium text-primary hover:underline" onClick={() => setUseCustomApp((prev) => !prev)}>
                    {useCustomApp ? text.useAutomaticOAuth : text.useCustomOAuthApp}
                  </button>
                )}
              </div>
              <Input
                value={host}
                disabled={isReconnect}
                placeholder={kind === 'gitlab' ? text.gitlabHostPlaceholder : text.hostPlaceholder}
                className="h-9 text-xs"
                onChange={(e) => setHost((e.target as HTMLInputElement).value)}
              />
            </div>
          )}

          {!flow && isOAuth && (
            <div className="space-y-3">
              <p className="leading-relaxed text-muted-foreground">{kind === 'gitlab' ? text.oauthIntro.gitlab : text.oauthIntro.github}</p>

              {isSelfHostedGitLab && useCustomApp && (
                <div className="space-y-3 rounded-lg border bg-background/60 p-3">
                  <div className="space-y-1.5">
                    <Label>{text.clientIdLabel}</Label>
                    <Input
                      value={clientId}
                      placeholder={text.clientIdPlaceholder}
                      className="h-9 text-xs"
                      onChange={(e) => setClientId((e.target as HTMLInputElement).value)}
                    />
                    <p className="text-xs text-muted-foreground">{text.clientIdHint}</p>
                  </div>
                  <div className="space-y-1.5">
                    <div className="text-xs text-muted-foreground">{text.redirectUriLabel}</div>
                    <div className="flex items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5">
                      <code className="min-w-0 flex-1 truncate font-mono text-xs">{gitlabRedirectUri}</code>
                      <Button type="button" variant="outline" size="xs" onClick={() => copyText(gitlabRedirectUri, 'url')}>
                        {copiedTarget === 'url' ? <AnimatedCheck size={12} className="text-success" /> : <Copy size={12} />}
                        {copiedTarget === 'url' ? text.copied : text.copyUrl}
                      </Button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {!flow && !isOAuth && (
            <div className="space-y-3.5">
              {patReason && <div className="rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">{patReason}</div>}
              {kind === 'password' && (
                <div className="space-y-1.5">
                  <Label>{text.username}</Label>
                  <Input
                    value={username}
                    placeholder={text.username}
                    className="h-9 text-xs"
                    onChange={(e) => setUsername((e.target as HTMLInputElement).value)}
                  />
                </div>
              )}
              <div className="space-y-1.5">
                <div className="flex items-baseline justify-between gap-2">
                  <Label>{text.secret[kind]}</Label>
                  {createLink && (
                    <a
                      href={createLink}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                    >
                      {text.createTokenLink}
                      <ExternalLink size={11} />
                    </a>
                  )}
                </div>
                <Input
                  type="password"
                  autoComplete="off"
                  value={secret}
                  placeholder={text.secretPlaceholder[kind]}
                  className="h-9 text-xs"
                  onChange={(e) => setSecret((e.target as HTMLInputElement).value)}
                />
                <p className="text-xs text-muted-foreground">{text.tokenHint[kind]}</p>
              </div>
              <div className="space-y-1.5">
                <Label>{text.label}</Label>
                <Input
                  value={label}
                  placeholder={text.labelPlaceholder}
                  className="h-9 text-xs"
                  onChange={(e) => setLabel((e.target as HTMLInputElement).value)}
                />
              </div>
            </div>
          )}

          {!flow && (
            <div className="pt-0.5">
              <button
                type="button"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
                onClick={() => setScopeOpen((prev) => !prev)}
              >
                <ChevronRight size={13} className={cn('transition-transform duration-150', isScopeOpen && 'rotate-90')} />
                <span>{text.scopeDisclosure}</span>
              </button>
              <Collapse open={isScopeOpen}>
                <div className="space-y-3 pt-3">
                  <div className="space-y-1.5">
                    <Label className="text-muted-foreground">{text.path}</Label>
                    <Input
                      value={pathPrefix}
                      placeholder={text.pathPlaceholder}
                      className="h-9 text-xs"
                      onChange={(e) => setPathPrefix((e.target as HTMLInputElement).value)}
                    />
                  </div>
                  {isApprovalRequired && (
                    <label className="flex cursor-pointer items-center gap-2.5 text-xs text-muted-foreground">
                      <input type="checkbox" checked={!isAutoApproved} onChange={(e) => setAutoApproved(!(e.target as HTMLInputElement).checked)} />
                      <span>{text.askFirst}</span>
                    </label>
                  )}
                </div>
              </Collapse>
            </div>
          )}

          {flow && (
            <div className="space-y-4 rounded-xl border border-primary/30 bg-primary/[0.04] px-5 py-6 text-center">
              {flow.userCode && (
                <div className="space-y-3.5">
                  <div className="text-xs font-medium text-foreground">{text.enterCode}</div>
                  <DeviceCodeCells code={flow.userCode} />
                  <div className="flex justify-center gap-2">
                    <Button type="button" variant="outline" size="sm" onClick={() => copyText(flow.userCode!, 'code')}>
                      {copiedTarget === 'code' ? <AnimatedCheck size={12} className="text-success" /> : <Copy size={12} />}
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
              <div className="flex items-center justify-center gap-2 pt-1 text-xs text-muted-foreground">
                <Loader2 size={13} className="animate-spin" />
                <span>{text.waitingBrowser}</span>
              </div>
            </div>
          )}

          {errorText && <div className="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">{errorText}</div>}
        </div>

        <div className="flex items-center justify-end gap-2 border-t bg-secondary/30 px-5 py-3">
          <Button type="button" variant="ghost" size="sm" onClick={handleClose}>
            {copy.common.cancel}
          </Button>
          {!flow && (
            <Button type="button" size="sm" disabled={!canSubmit} onClick={() => void (isOAuth ? startOAuth() : submitToken())}>
              {isBusy && <Loader2 size={13} className="animate-spin" />}
              <span>{primaryLabel}</span>
              {isOAuth && !isBusy && <ArrowRight size={12} />}
            </Button>
          )}
        </div>
      </DialogFrame>
    </RadixDialog.Root>
  );
}
