import { Copy, ExternalLink, Loader2 } from 'lucide-preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ipcErrorMessage, Waiting } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { Modal } from '@mempengy/ui/components/ui/dialog';
import { Input } from '@mempengy/ui/components/ui/input';
import { Label } from '@mempengy/ui/components/ui/label';
import { AnimatedCheck, Collapse } from '@mempengy/ui/components/ui/motion';
import { copy } from '@mempengy/shared/features/code-review/copy';
import { SegmentedControl } from './SegmentedControl';
import { ConfirmPopover } from './ConfirmPopover';
import { activeAuthFlow, authFlowError, refreshConfig, reviewApi, reviewConfig } from './state';
import { forgetAsyncLists } from './useAsyncList';

export interface AuthDialogProps {
  mode: null | { kind: 'github' } | { kind: 'gitlab'; serverId?: string; isAddingServer?: boolean };
  onClose: () => void;
}

type AuthMethod = 'oauth' | 'pat' | 'client_id';

export function AuthDialog({ mode, onClose }: AuthDialogProps) {
  const config = reviewConfig.value;
  // Cache the last non-null mode so Radix Dialog plays its exit animation instead of returning null in 1 frame.
  const lastModeRef = useRef<NonNullable<AuthDialogProps['mode']> | null>(null);
  if (mode) {
    lastModeRef.current = mode;
  }

  const displayMode = mode ?? lastModeRef.current;
  const isOpen = Boolean(mode && config);

  const [resolvedServerId, setResolvedServerId] = useState<string | undefined>(undefined);

  const existingServer =
    displayMode?.kind === 'gitlab' && (displayMode.serverId || resolvedServerId)
      ? config?.gitlabServers.find((server) => server.id === (displayMode.serverId ?? resolvedServerId))
      : undefined;

  const [serverUrl, setServerUrl] = useState(existingServer?.baseUrl ?? '');
  const [serverLabel, setServerLabel] = useState(existingServer?.label ?? '');
  const [gitlabClientId, setGitlabClientId] = useState(existingServer?.clientId ?? '');
  const [authMethod, setAuthMethod] = useState<AuthMethod>('oauth');
  const [patToken, setPatToken] = useState('');
  const [patReason, setPatReason] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<'code' | 'url' | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const wasInFlowRef = useRef(false);

  const flow = activeAuthFlow.value;
  const isGitHubNow = displayMode?.kind === 'github';
  const isConnectedNow = Boolean(displayMode && config && (isGitHubNow ? config.githubAuth.isConnected : existingServer?.auth.isConnected));

  // Auto-dismiss once an OAuth / browser sign-in finishes while this dialog is open.
  useEffect(() => {
    if (!mode) {
      wasInFlowRef.current = false;

      return;
    }

    if (flow) {
      wasInFlowRef.current = true;

      return;
    }

    if (wasInFlowRef.current && isConnectedNow) {
      wasInFlowRef.current = false;
      onClose();
    }
  }, [mode, flow, isConnectedNow, onClose]);

  useEffect(() => {
    if (!mode) {
      return;
    }

    setServerUrl(existingServer?.baseUrl ?? '');
    setServerLabel(existingServer?.label ?? '');
    setGitlabClientId(existingServer?.clientId ?? '');
    setResolvedServerId(existingServer?.id);
    setAuthMethod('oauth');
    setPatToken('');
    setPatReason(null);
    setLocalError(null);
  }, [mode?.kind, mode?.kind === 'gitlab' ? mode.serverId : undefined, mode?.kind === 'gitlab' ? mode.isAddingServer : undefined]);

  if (!displayMode || !config) {
    return null;
  }

  const errorText = localError || authFlowError.value;
  const isGitHub = displayMode.kind === 'github';
  const isSelfHostedGitLab = !isGitHub && (Boolean(displayMode.isAddingServer) || (existingServer !== undefined && existingServer.id !== 'gitlab.com'));
  const usePat = authMethod === 'pat';
  const useClientId = isSelfHostedGitLab && authMethod === 'client_id';

  const methodOptions: ReadonlyArray<{ value: AuthMethod; label: string }> = isSelfHostedGitLab
    ? [
        { value: 'oauth', label: copy.remote.authBrowser },
        { value: 'pat', label: copy.remote.authToken },
        { value: 'client_id', label: copy.remote.authOAuthApp }
      ]
    : [
        { value: 'oauth', label: copy.remote.authBrowser },
        { value: 'pat', label: copy.remote.authToken }
      ];

  const handleClose = () => {
    if (flow) {
      void reviewApi.cancelSignIn(flow.flow.flowId);
      activeAuthFlow.value = null;
    }

    authFlowError.value = null;
    setLocalError(null);
    setAuthMethod('oauth');
    setPatToken('');
    setPatReason(null);
    onClose();
  };

  const copyText = (value: string, target: 'code' | 'url') => {
    void navigator.clipboard.writeText(value);
    setCopiedTarget(target);
    setTimeout(() => setCopiedTarget(null), 1500);
  };

  const ensureGitLabServerSaved = async (explicitClientId?: string): Promise<string | undefined> => {
    if (displayMode.kind !== 'gitlab') {
      return undefined;
    }

    let targetServerId = resolvedServerId ?? existingServer?.id;
    if (displayMode.isAddingServer || serverUrl.trim() || explicitClientId !== undefined) {
      const base = serverUrl.trim() || existingServer?.baseUrl || 'https://gitlab.com';
      const servers = await reviewApi.saveGitLabServer({
        id: targetServerId,
        baseUrl: base,
        label: serverLabel.trim() || undefined,
        ...(explicitClientId !== undefined ? { clientId: explicitClientId } : {})
      });
      await refreshConfig();
      targetServerId = targetServerId ?? servers[servers.length - 1]?.id;
      setResolvedServerId(targetServerId);
    }

    return targetServerId;
  };

  const startGitHub = async () => {
    setIsBusy(true);
    setLocalError(null);
    authFlowError.value = null;
    try {
      const started = await reviewApi.startGitHubSignIn();
      activeAuthFlow.value = { provider: 'github', flow: started };
    } catch (e) {
      setLocalError(ipcErrorMessage(e));
    } finally {
      setIsBusy(false);
    }
  };

  const submitGitHubToken = async () => {
    setIsBusy(true);
    setLocalError(null);
    authFlowError.value = null;
    try {
      await reviewApi.signInGitHubWithToken(patToken.trim());
      forgetAsyncLists();
      await refreshConfig();
      handleClose();
    } catch (e) {
      setLocalError(ipcErrorMessage(e));
    } finally {
      setIsBusy(false);
    }
  };

  const saveAndSignInGitLab = async (shouldSignIn: boolean) => {
    setIsBusy(true);
    setLocalError(null);
    authFlowError.value = null;
    try {
      const targetServerId = await ensureGitLabServerSaved(useClientId ? gitlabClientId.trim() : undefined);

      if (shouldSignIn && targetServerId) {
        const started = await reviewApi.startGitLabSignIn(targetServerId);
        if (started.kind === 'pat_required') {
          setAuthMethod('pat');
          setPatReason(started.reason ?? null);
        } else {
          activeAuthFlow.value = { provider: 'gitlab', serverId: targetServerId, flow: started };
        }
      } else {
        handleClose();
      }
    } catch (e) {
      setLocalError(ipcErrorMessage(e));
    } finally {
      setIsBusy(false);
    }
  };

  const submitGitLabToken = async () => {
    setIsBusy(true);
    setLocalError(null);
    authFlowError.value = null;
    try {
      const targetServerId = await ensureGitLabServerSaved();
      if (!targetServerId) {
        throw new Error('Enter a GitLab server URL first.');
      }

      await reviewApi.signInGitLabWithToken({ serverId: targetServerId, token: patToken.trim() });
      forgetAsyncLists();
      await refreshConfig();
      handleClose();
    } catch (e) {
      setLocalError(ipcErrorMessage(e));
    } finally {
      setIsBusy(false);
    }
  };

  const handleSignOut = async () => {
    setIsBusy(true);
    try {
      if (displayMode.kind === 'github') {
        await reviewApi.signOutGitHub();
      } else if (existingServer) {
        await reviewApi.signOutGitLab(existingServer.id);
      }

      forgetAsyncLists();
      await refreshConfig();
      handleClose();
    } catch (e) {
      setLocalError(ipcErrorMessage(e));
    } finally {
      setIsBusy(false);
    }
  };

  const isConnected = isGitHub ? config.githubAuth.isConnected : Boolean(existingServer?.auth.isConnected);
  const account = isGitHub ? config.githubAuth.account : existingServer?.auth.account;
  const canSubmit = isGitHub
    ? !isBusy && (!usePat || Boolean(patToken.trim()))
    : !isBusy &&
      (Boolean(existingServer) || Boolean(serverUrl.trim())) &&
      (!usePat || Boolean(patToken.trim())) &&
      (!useClientId || Boolean(gitlabClientId.trim()));

  const submitPrimary = () => {
    if (!canSubmit || flow) {
      return;
    }

    if (isGitHub) {
      void (usePat ? submitGitHubToken() : startGitHub());
    } else {
      void (usePat ? submitGitLabToken() : saveAndSignInGitLab(true));
    }
  };

  let primaryLabel: string = isConnected ? copy.remote.reconnect : copy.remote.signIn;
  if (isBusy) {
    primaryLabel = copy.remote.signingIn;
  } else if (usePat) {
    primaryLabel = copy.remote.signInWithToken;
  }

  return (
    <Modal
      open={isOpen}
      onOpenChange={(open) => !open && handleClose()}
      title={isGitHub ? copy.remote.connectGitHubTitle : copy.remote.connectGitLabTitle}
      description={isGitHub ? copy.remote.connectGitHubBody : copy.remote.connectGitLabBody}
      class="w-[460px]"
      footer={
        <>
          <span class="flex-1" />
          <Button variant="outline" onClick={handleClose}>
            {copy.remote.cancel}
          </Button>
          {!flow && !isGitHub && displayMode.isAddingServer && !usePat && (
            <Button variant="outline" disabled={isBusy || !serverUrl.trim()} onClick={() => void saveAndSignInGitLab(false)}>
              {copy.remote.saveServer}
            </Button>
          )}
          {!flow && (
            <Button disabled={!canSubmit} onClick={submitPrimary}>
              {isBusy && <Loader2 size={13} class="animate-spin" />}
              {primaryLabel}
            </Button>
          )}
        </>
      }
    >
      <div
        class="text-[13px]"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !flow) {
            e.preventDefault();
            submitPrimary();
          }
        }}
      >
        <Collapse open={isConnected && !flow}>
          <div class="pb-3.5">
            <div class="flex items-center justify-between rounded-lg border bg-muted/40 px-3 py-2.5">
              <div>
                <div class="font-medium text-foreground">{account ?? copy.remote.account}</div>
                <div class="text-muted-foreground">{isGitHub ? copy.sources.github : existingServer?.baseUrl}</div>
              </div>
              <ConfirmPopover title={copy.thread.signOutConfirm} confirmLabel={copy.remote.signOut} disabled={isBusy} onConfirm={() => void handleSignOut()}>
                <Button variant="outline" size="sm" disabled={isBusy}>
                  {copy.remote.signOut}
                </Button>
              </ConfirmPopover>
            </div>
          </div>
        </Collapse>

        <Collapse open={!flow}>
          <div class="flex items-center justify-between">
            <SegmentedControl
              label={copy.remote.authMethodLabel}
              value={authMethod}
              options={methodOptions}
              onChange={(next) => {
                setAuthMethod(next);
                setPatReason(null);
                setLocalError(null);
              }}
            />
          </div>
        </Collapse>

        <Collapse open={isSelfHostedGitLab && !flow}>
          <div class="space-y-3 pt-3.5">
            <div class="space-y-1">
              <Label>{copy.remote.serverUrlLabel}</Label>
              <Input value={serverUrl} onInput={(e) => setServerUrl((e.target as HTMLInputElement).value)} placeholder={copy.remote.serverUrlPlaceholder} />
            </div>
            <div class="space-y-1">
              <Label>{copy.remote.serverNameLabel}</Label>
              <Input value={serverLabel} onInput={(e) => setServerLabel((e.target as HTMLInputElement).value)} placeholder={copy.sources.gitlab} />
            </div>
          </div>
        </Collapse>

        <Collapse open={useClientId && !flow}>
          <div class="space-y-3 pt-3.5">
            <div class="space-y-1">
              <Label>{copy.remote.clientIdLabel}</Label>
              <Input
                value={gitlabClientId}
                onInput={(e) => setGitlabClientId((e.target as HTMLInputElement).value)}
                placeholder={copy.remote.clientIdPlaceholderGitLab}
                class="font-mono"
              />
              <p class="text-muted-foreground">{copy.remote.clientIdHint}</p>
            </div>
            <div class="space-y-1.5 rounded-lg border bg-muted/40 p-2.5">
              <div class="font-medium text-muted-foreground">{copy.remote.redirectUriLabel}</div>
              <div class="flex items-center gap-2">
                <code class="min-w-0 flex-1 truncate font-mono text-xs">{config.gitlabRedirectUri}</code>
                <Button variant="outline" size="sm" onClick={() => copyText(config.gitlabRedirectUri, 'url')}>
                  {copiedTarget === 'url' ? <AnimatedCheck size={12} class="text-success" /> : <Copy size={12} />}
                  {copiedTarget === 'url' ? copy.remote.copied : copy.remote.copyUrl}
                </Button>
              </div>
            </div>
          </div>
        </Collapse>

        <Collapse open={usePat && !flow}>
          <div class="space-y-2 pt-3.5">
            {patReason && <div class="rounded-lg border bg-muted/40 px-3 py-2 text-muted-foreground">{patReason}</div>}
            <div class="space-y-1">
              <Label>{copy.remote.patLabel}</Label>
              <Input
                type="password"
                value={patToken}
                onInput={(e) => setPatToken((e.target as HTMLInputElement).value)}
                placeholder={isGitHub ? copy.remote.patPlaceholderGitHub : copy.remote.patPlaceholderGitLab}
                class="font-mono"
              />
              <p class="text-muted-foreground">{isGitHub ? copy.remote.patHintGitHub : copy.remote.patHintGitLab}</p>
            </div>
          </div>
        </Collapse>

        <Collapse open={Boolean(flow)}>
          {flow && (
            <div class="space-y-3 rounded-xl border border-primary/35 bg-primary/[0.04] p-4 text-center">
              {flow.flow.userCode && (
                <div class="space-y-2">
                  <div class="font-mono text-xl font-bold tracking-widest text-foreground">{flow.flow.userCode}</div>
                  <div class="flex justify-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => copyText(flow.flow.userCode!, 'code')}>
                      {copiedTarget === 'code' ? <AnimatedCheck size={12} class="text-success" /> : <Copy size={12} />}
                      {copiedTarget === 'code' ? copy.remote.copied : copy.remote.copyCode}
                    </Button>
                    {flow.flow.verificationUri && (
                      <Button variant="outline" size="sm" asChild>
                        <a href={flow.flow.verificationUri} target="_blank" rel="noreferrer">
                          <ExternalLink size={12} />
                          {copy.remote.openBrowser}
                        </a>
                      </Button>
                    )}
                  </div>
                </div>
              )}
              <div class="flex items-center justify-center gap-2 text-muted-foreground">
                <Waiting size={16} />
                <span>{copy.remote.waitingAuth}</span>
              </div>
            </div>
          )}
        </Collapse>

        <Collapse open={Boolean(errorText)}>
          {errorText && <div class="mt-3.5 rounded-lg border border-danger/35 bg-danger/10 px-3 py-2 text-danger">{errorText}</div>}
        </Collapse>
      </div>
    </Modal>
  );
}
