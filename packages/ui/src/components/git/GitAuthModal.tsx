import * as RadixDialog from '@radix-ui/react-dialog';
import { ArrowRight, ChevronLeft, ChevronRight, Copy, ExternalLink, Loader2, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { GitAccountInfo, GitAuthMethod, GitHostingView, GitOAuthFlowStart, GitServerInfo } from '@mempengy/shared/git-hosting/types';
import { errorMessage } from '@mempengy/shared/errors';
import { apiAtPlace } from '@/api';
import { gitProviderView, gitProviderViews } from '@/contrib-host/registry';
import { cn } from '@/lib/utils';
import { copy } from '@mempengy/themes/active';
import { Button } from '../ui/button';
import { DialogFrame } from '../ui/dialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { AnimatedCheck, Collapse } from '../ui/motion';
import { Select } from '../ui/select';
import { onGitHostingEvent } from './git-events';
import { GitServerIcon } from './GitServerIcon';

export interface GitAuthModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Target host place (`null` = local Desktop or Web host; string = connected Cloud place ID). */
  placeId: string | null;
  /** The server to sign in to. Without one, the person picks one, or adds one. */
  serverId?: string;
  /** Only servers of these providers are offered (code review offers only servers it can review on). */
  providerIds?: readonly string[];
  /** An account to sign in again or give a new secret, in place. */
  reconnectAccount?: GitAccountInfo | null;
  /** Open directly to the add-server form. */
  initialAddServer?: boolean;
  onConnected?: (account?: GitAccountInfo) => void;
}

const text = () => copy.settings.advanced.git;

/** What a server is called in the dialog: its own label, which the provider or the administrator gave. */
function nameOf(server: GitServerInfo): string {
  return server.label || gitProviderView(server.providerId)?.name || server.host;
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

function useCopied() {
  const [copiedTarget, setCopiedTarget] = useState<'code' | 'url' | null>(null);
  const copyText = (value: string, target: 'code' | 'url') => {
    void navigator.clipboard.writeText(value);
    setCopiedTarget(target);
    setTimeout(() => setCopiedTarget(null), 1500);
  };

  return { copiedTarget, copyText };
}

function ServerPicker({ servers, canAdd, onPick, onAdd }: { servers: GitServerInfo[]; canAdd: boolean; onPick: (id: string) => void; onAdd: () => void }) {
  return (
    <div className="space-y-1.5">
      {servers.map((server) => (
        <button
          key={server.id}
          type="button"
          className="flex w-full items-center gap-2.5 rounded-lg border bg-background/50 px-3 py-2 text-left text-xs transition-colors hover:border-foreground/25"
          onClick={() => onPick(server.id)}
        >
          <GitServerIcon providerId={server.providerId} size={15} />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium text-foreground">{nameOf(server)}</span>
            <span className="block truncate text-muted-foreground">{server.host}</span>
          </span>
          <ChevronRight size={13} className="text-muted-foreground" />
        </button>
      ))}
      {canAdd && (
        <button
          type="button"
          className="flex w-full items-center gap-2.5 rounded-lg border border-dashed px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:border-foreground/25 hover:text-foreground"
          onClick={onAdd}
        >
          <Plus size={15} />
          <span>{text().addServer}</span>
        </button>
      )}
    </div>
  );
}

/** A self-hosted server of a provider: its address, a name, and for one that signs in in the browser, the OAuth app registered there. */
function AddServerForm({
  view,
  placeId,
  providerIds,
  onAdded,
  onBack
}: {
  view: GitHostingView;
  placeId: string | null;
  providerIds?: readonly string[];
  onAdded: (server: GitServerInfo) => void;
  onBack: () => void;
}) {
  const choices = view.providers.filter((provider) => provider.canSelfHost && (!providerIds || providerIds.includes(provider.id)));
  const [providerId, setProviderId] = useState(choices[0]?.id ?? '');
  const [baseUrl, setBaseUrl] = useState('');
  const [label, setLabel] = useState('');
  const [clientId, setClientId] = useState('');
  const [isBusy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const { copiedTarget, copyText } = useCopied();
  const hasOAuth = choices.find((provider) => provider.id === providerId)?.hasOAuth ?? false;
  const providerName = (id: string) => gitProviderView(id)?.selfHostedName ?? gitProviderView(id)?.name ?? id;

  const submit = async () => {
    setBusy(true);
    setErrorText(null);
    try {
      const address = baseUrl.trim().includes('://') ? baseUrl.trim() : `https://${baseUrl.trim()}`;
      const added = await apiAtPlace(placeId).gitHosting.addServer({
        providerId,
        baseUrl: address,
        label: label.trim() || undefined,
        clientId: clientId.trim() || undefined
      });
      onAdded(added);
    } catch (e) {
      setErrorText(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3.5">
      <p className="leading-relaxed text-muted-foreground">{text().addServerDetail}</p>
      <div className="space-y-1.5">
        <Label>{text().provider}</Label>
        <Select value={providerId} onChange={(e) => setProviderId((e.target as HTMLSelectElement).value)}>
          {choices.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {providerName(provider.id)}
            </option>
          ))}
        </Select>
      </div>
      <div className="space-y-1.5">
        <Label>{text().baseUrl}</Label>
        <Input
          value={baseUrl}
          placeholder={gitProviderView(providerId)?.baseUrlExample ?? 'https://git.example.com'}
          className="h-9 text-xs"
          onChange={(e) => setBaseUrl((e.target as HTMLInputElement).value)}
        />
      </div>
      <div className="space-y-1.5">
        <Label>{text().serverLabel}</Label>
        <Input value={label} className="h-9 text-xs" onChange={(e) => setLabel((e.target as HTMLInputElement).value)} />
      </div>
      <Collapse open={hasOAuth}>
        <div className="space-y-3 rounded-lg border bg-background/60 p-3">
          <div className="space-y-1.5">
            <Label>{text().clientIdOptional}</Label>
            <Input
              value={clientId}
              placeholder={text().clientIdPlaceholder}
              className="h-9 text-xs"
              onChange={(e) => setClientId((e.target as HTMLInputElement).value)}
            />
            <p className="text-xs text-muted-foreground">{text().clientIdHint}</p>
          </div>
          <div className="space-y-1.5">
            <div className="text-xs text-muted-foreground">{text().redirectUriLabel}</div>
            <div className="flex items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5">
              <code className="min-w-0 flex-1 truncate font-mono text-xs">{view.oauthRedirectUri}</code>
              <Button type="button" variant="outline" size="xs" onClick={() => copyText(view.oauthRedirectUri, 'url')}>
                {copiedTarget === 'url' ? <AnimatedCheck size={12} className="text-success" /> : <Copy size={12} />}
                {copiedTarget === 'url' ? text().copied : text().copyUrl}
              </Button>
            </div>
          </div>
        </div>
      </Collapse>
      {errorText && <div className="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">{errorText}</div>}
      <div className="flex items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onBack}>
          <ChevronLeft size={13} />
          {copy.common.back}
        </Button>
        <Button type="button" size="sm" disabled={isBusy || !providerId || !baseUrl.trim()} onClick={() => void submit()}>
          {isBusy && <Loader2 size={13} className="animate-spin" />}
          <span>{text().addServer}</span>
        </Button>
      </div>
    </div>
  );
}

interface SignInProps {
  server: GitServerInfo;
  view: GitHostingView;
  placeId: string | null;
  reconnectAccount?: GitAccountInfo | null;
  onFlow: (flow: GitOAuthFlowStart) => void;
  onSaved: (account: GitAccountInfo) => void;
}

/** Signing in to one server, by the methods it offers: in the browser, or with a token or password pasted here. */
function SignInForm({ server, view, placeId, reconnectAccount, onFlow, onSaved }: SignInProps) {
  const scopedApi = apiAtPlace(placeId);
  const providerView = gitProviderView(server.providerId);
  const [method, setMethod] = useState<GitAuthMethod>(reconnectAccount?.method ?? server.methods[0] ?? 'token');
  const [label, setLabel] = useState(reconnectAccount?.label ?? '');
  const [pathPrefix, setPathPrefix] = useState(reconnectAccount?.pathPrefix?.replace(/\/+$/, '') ?? '');
  const [username, setUsername] = useState(reconnectAccount?.username ?? '');
  const [secret, setSecret] = useState('');
  const [isAutoApproved, setAutoApproved] = useState(reconnectAccount?.isAutoApproved ?? false);
  const [isScopeOpen, setScopeOpen] = useState(Boolean(reconnectAccount?.pathPrefix));
  const [isBusy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [tokenReason, setTokenReason] = useState<string | null>(null);
  const isOAuth = method === 'oauth';

  const startOAuth = async () => {
    const started = await scopedApi.gitHosting.startOAuth({
      serverId: server.id,
      label: label.trim() || undefined,
      pathPrefix: pathPrefix.trim() || undefined,
      accountId: reconnectAccount?.id
    });
    if (started.kind === 'token_required') {
      setMethod(server.methods.find((candidate) => candidate !== 'oauth') ?? 'token');
      setTokenReason(started.reason ?? null);
    } else {
      onFlow(started);
    }
  };

  const saveSecret = async () => {
    const saved = reconnectAccount
      ? await scopedApi.gitHosting.updateAccount(reconnectAccount.id, {
          label: label.trim() || reconnectAccount.label,
          pathPrefix: pathPrefix.trim(),
          username: method === 'password' ? username.trim() : undefined,
          secret: secret.trim(),
          isAutoApproved
        })
      : await scopedApi.gitHosting.addAccount({
          serverId: server.id,
          method: method === 'password' ? 'password' : 'token',
          label: label.trim() || undefined,
          pathPrefix: pathPrefix.trim(),
          username: method === 'password' ? username.trim() : undefined,
          secret: secret.trim(),
          isAutoApproved
        });
    onSaved(saved);
  };

  const submit = async () => {
    setBusy(true);
    setErrorText(null);
    try {
      await (isOAuth ? startOAuth() : saveSecret());
    } catch (e) {
      setErrorText(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = !isBusy && !server.problem && (isOAuth || (Boolean(secret.trim()) && (method !== 'password' || Boolean(username.trim()))));
  const primaryLabel = isOAuth ? text().continueWith(nameOf(server)) : method === 'password' ? text().add : text().verifyAndSave;
  const tokenHelp = method === 'password' ? text().passwordHint : (providerView?.tokenHint ?? '');

  return (
    <div className="space-y-3.5">
      {server.problem && (
        <div className="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">
          {text().serverProblem} {server.problem}
        </div>
      )}

      {server.methods.length > 1 && (
        <div className="grid gap-1 rounded-lg bg-secondary p-1" style={{ gridTemplateColumns: `repeat(${server.methods.length}, minmax(0, 1fr))` }}>
          {server.methods.map((tab) => (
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
                setTokenReason(null);
              }}
            >
              {text().methodChoice[tab]}
            </button>
          ))}
        </div>
      )}

      {isOAuth && <p className="leading-relaxed text-muted-foreground">{text().oauthIntro(nameOf(server))}</p>}

      {!isOAuth && (
        <div className="space-y-3.5">
          {tokenReason && (
            <div className="space-y-1.5 rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              <p>{tokenReason}</p>
              {server.appRegistrationUrl && (
                <p className="flex flex-wrap items-center gap-1.5">
                  <a
                    href={server.appRegistrationUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-primary hover:underline"
                  >
                    {server.appRegistrationUrl}
                    <ExternalLink size={11} />
                  </a>
                </p>
              )}
              {view.oauthRedirectUri && <p className="break-all font-mono text-[11px]">{view.oauthRedirectUri}</p>}
            </div>
          )}
          {method === 'password' && (
            <div className="space-y-1.5">
              <Label>{text().username}</Label>
              <Input
                value={username}
                placeholder={text().username}
                className="h-9 text-xs"
                onChange={(e) => setUsername((e.target as HTMLInputElement).value)}
              />
            </div>
          )}
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <Label>{text().secret[method]}</Label>
              {method === 'token' && server.tokenUrl && (
                <a
                  href={server.tokenUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  {text().createTokenLink}
                  <ExternalLink size={11} />
                </a>
              )}
            </div>
            <Input
              type="password"
              autoComplete="off"
              value={secret}
              placeholder={text().secretPlaceholder[method]}
              className="h-9 text-xs"
              onChange={(e) => setSecret((e.target as HTMLInputElement).value)}
            />
            {tokenHelp && <p className="text-xs text-muted-foreground">{tokenHelp}</p>}
          </div>
          <div className="space-y-1.5">
            <Label>{text().label}</Label>
            <Input
              value={label}
              placeholder={text().labelPlaceholder}
              className="h-9 text-xs"
              onChange={(e) => setLabel((e.target as HTMLInputElement).value)}
            />
          </div>
        </div>
      )}

      <div className="pt-0.5">
        <button
          type="button"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
          onClick={() => setScopeOpen((previous) => !previous)}
        >
          <ChevronRight size={13} className={cn('transition-transform duration-150', isScopeOpen && 'rotate-90')} />
          <span>{text().scopeDisclosure}</span>
        </button>
        <Collapse open={isScopeOpen}>
          <div className="space-y-3 pt-3">
            <div className="space-y-1.5">
              <Label className="text-muted-foreground">{text().path}</Label>
              <Input
                value={pathPrefix}
                placeholder={text().pathPlaceholder}
                className="h-9 text-xs"
                onChange={(e) => setPathPrefix((e.target as HTMLInputElement).value)}
              />
            </div>
            {view.isApprovalRequired && (
              <label className="flex cursor-pointer items-center gap-2.5 text-xs text-muted-foreground">
                <input type="checkbox" checked={!isAutoApproved} onChange={(e) => setAutoApproved(!(e.target as HTMLInputElement).checked)} />
                <span>{text().askFirst}</span>
              </label>
            )}
          </div>
        </Collapse>
      </div>

      {errorText && <div className="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">{errorText}</div>}

      <div className="flex justify-end">
        <Button type="button" size="sm" disabled={!canSubmit} onClick={() => void submit()}>
          {isBusy && <Loader2 size={13} className="animate-spin" />}
          <span>{primaryLabel}</span>
          {isOAuth && !isBusy && <ArrowRight size={12} />}
        </Button>
      </div>
    </div>
  );
}

function FlowPanel({ flow }: { flow: GitOAuthFlowStart }) {
  const { copiedTarget, copyText } = useCopied();

  return (
    <div className="space-y-4 rounded-xl border border-primary/30 bg-primary/[0.04] px-5 py-6 text-center">
      {flow.userCode && (
        <div className="space-y-3.5">
          <div className="text-xs font-medium text-foreground">{text().enterCode}</div>
          <DeviceCodeCells code={flow.userCode} />
          <div className="flex justify-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => copyText(flow.userCode!, 'code')}>
              {copiedTarget === 'code' ? <AnimatedCheck size={12} className="text-success" /> : <Copy size={12} />}
              {copiedTarget === 'code' ? text().copied : text().copyCode}
            </Button>
            {flow.verificationUri && (
              <Button type="button" variant="outline" size="sm" asChild>
                <a href={flow.verificationUri} target="_blank" rel="noreferrer">
                  <ExternalLink size={12} />
                  {text().openBrowser}
                </a>
              </Button>
            )}
          </div>
        </div>
      )}
      <div className="flex items-center justify-center gap-2 pt-1 text-xs text-muted-foreground">
        <Loader2 size={13} className="animate-spin" />
        <span>{text().waitingBrowser}</span>
      </div>
    </div>
  );
}

/** Which step the dialog is on: picking a server, adding one, or signing in to one. */
type Step = { kind: 'pick' } | { kind: 'add' } | { kind: 'sign-in'; serverId: string };

export function GitAuthModal({ open, onOpenChange, placeId, serverId, providerIds, reconnectAccount, initialAddServer, onConnected }: GitAuthModalProps) {
  const scopedApi = apiAtPlace(placeId);
  const [view, setView] = useState<GitHostingView | null>(null);
  const [step, setStep] = useState<Step>({ kind: 'pick' });
  const [flow, setFlow] = useState<GitOAuthFlowStart | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const wasOpenRef = useRef(false);
  const fixedServerId = reconnectAccount?.serverId ?? serverId;

  // The view is read and the step chosen only as the dialog opens, so a server added meanwhile does not move the person elsewhere.
  useEffect(() => {
    const isOpening = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!isOpening) {
      return;
    }

    setFlow(null);
    setErrorText(null);
    setStep(fixedServerId ? { kind: 'sign-in', serverId: fixedServerId } : initialAddServer ? { kind: 'add' } : { kind: 'pick' });
    void scopedApi.gitHosting
      .view()
      .then(setView)
      .catch((e: unknown) => setErrorText(errorMessage(e)));
  }, [open, fixedServerId, initialAddServer, scopedApi]);

  useEffect(() => {
    if (!open || !flow?.flowId) {
      return;
    }

    return onGitHostingEvent(placeId, {
      onFlow: (event) => {
        if (event.flowId !== flow.flowId) {
          return;
        }

        setFlow(null);
        if (event.status === 'completed') {
          onConnected?.(event.account);
          onOpenChange(false);
        } else {
          setErrorText(event.error || 'Sign-in failed.');
        }
      }
    });
  }, [open, flow?.flowId, placeId, onConnected, onOpenChange]);

  const handleClose = () => {
    if (flow?.flowId) {
      void scopedApi.gitHosting.cancelOAuth(flow.flowId).catch(() => undefined);
    }

    setFlow(null);
    onOpenChange(false);
  };

  const servers = (view?.servers ?? []).filter((server) => !providerIds || providerIds.includes(server.providerId));
  const server = step.kind === 'sign-in' ? view?.servers.find((candidate) => candidate.id === step.serverId) : undefined;
  const providerView = gitProviderView(server?.providerId ?? '');
  const canAddServers = Boolean(view?.canAddServers) && gitProviderViews().length > 0;
  const title = server ? text().modalTitle(nameOf(server), Boolean(reconnectAccount)) : step.kind === 'add' ? text().addServerTitle : text().connectAnother;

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
            {server ? <GitServerIcon providerId={server.providerId} size={17} /> : <Plus size={17} />}
          </div>
          <div className="min-w-0 flex-1 pt-0.5">
            <RadixDialog.Title className="text-[14px] font-semibold leading-tight tracking-tight text-foreground">{title}</RadixDialog.Title>
            <RadixDialog.Description className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              {server && providerView && server.host !== providerView.name ? server.host : text().modalDescription}
            </RadixDialog.Description>
          </div>
          <RadixDialog.Close asChild>
            <Button type="button" variant="ghost" size="icon" className="-mr-1 -mt-0.5 size-7 shrink-0" aria-label={copy.common.close}>
              <X size={15} />
            </Button>
          </RadixDialog.Close>
        </div>

        <div className="space-y-3.5 px-5 pb-4 text-xs">
          {!view && !errorText && (
            <div className="flex justify-center py-6 text-muted-foreground">
              <Loader2 size={15} className="animate-spin" />
            </div>
          )}
          {view && !flow && step.kind === 'pick' && (
            <ServerPicker
              servers={servers}
              canAdd={canAddServers}
              onPick={(id) => setStep({ kind: 'sign-in', serverId: id })}
              onAdd={() => setStep({ kind: 'add' })}
            />
          )}
          {view && !flow && step.kind === 'add' && (
            <AddServerForm
              view={view}
              placeId={placeId}
              providerIds={providerIds}
              onBack={() => setStep({ kind: 'pick' })}
              onAdded={(added) => {
                setView({ ...view, servers: [...view.servers, added] });
                setStep({ kind: 'sign-in', serverId: added.id });
              }}
            />
          )}
          {view && !flow && server && (
            <SignInForm
              key={server.id}
              server={server}
              view={view}
              placeId={placeId}
              reconnectAccount={reconnectAccount}
              onFlow={setFlow}
              onSaved={(saved) => {
                onConnected?.(saved);
                onOpenChange(false);
              }}
            />
          )}
          {flow && <FlowPanel flow={flow} />}
          {errorText && <div className="rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-xs text-danger">{errorText}</div>}
        </div>

        <div className="flex items-center justify-between gap-2 border-t bg-secondary/30 px-5 py-3">
          {step.kind === 'sign-in' && !fixedServerId && !flow ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => setStep({ kind: 'pick' })}>
              <ChevronLeft size={13} />
              {copy.common.back}
            </Button>
          ) : (
            <span />
          )}
          <Button type="button" variant="ghost" size="sm" onClick={handleClose}>
            {copy.common.cancel}
          </Button>
        </div>
      </DialogFrame>
    </RadixDialog.Root>
  );
}
