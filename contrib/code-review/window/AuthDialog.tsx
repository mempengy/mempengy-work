import { Check, Copy, ExternalLink, Loader2 } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { ipcErrorMessage } from '../../../src/feature-api/renderer';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { copy } from '../copy';
import { activeAuthFlow, authFlowError, refreshConfig, reviewApi, reviewConfig } from './state';

export interface AuthDialogProps {
  mode: null | { kind: 'github' } | { kind: 'gitlab'; serverId?: string; isAddingServer?: boolean };
  onClose: () => void;
}

export function AuthDialog({ mode, onClose }: AuthDialogProps) {
  const config = reviewConfig.value;
  const existingServer = mode?.kind === 'gitlab' && mode.serverId ? config?.gitlabServers.find((server) => server.id === mode.serverId) : undefined;

  const [serverUrl, setServerUrl] = useState(existingServer?.baseUrl ?? '');
  const [serverLabel, setServerLabel] = useState(existingServer?.label ?? '');
  const [gitlabClientId, setGitlabClientId] = useState(existingServer?.clientId ?? '');
  const [authMethod, setAuthMethod] = useState<'oauth' | 'pat' | 'client_id'>('oauth');
  const [patToken, setPatToken] = useState('');
  const [patReason, setPatReason] = useState<string | null>(null);
  const [resolvedServerId, setResolvedServerId] = useState<string | undefined>(existingServer?.id);
  const [isBusy, setIsBusy] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setServerUrl(existingServer?.baseUrl ?? '');
    setServerLabel(existingServer?.label ?? '');
    setGitlabClientId(existingServer?.clientId ?? '');
    setResolvedServerId(existingServer?.id);
    setAuthMethod('oauth');
    setPatToken('');
    setPatReason(null);
    setLocalError(null);
  }, [mode?.kind, mode?.kind === 'gitlab' ? mode.serverId : undefined, mode?.kind === 'gitlab' ? mode.isAddingServer : undefined]);

  if (!mode || !config) {
    return null;
  }

  const flow = activeAuthFlow.value;
  const errorText = localError || authFlowError.value;
  const isGitHub = mode.kind === 'github';
  const isSelfHostedGitLab = !isGitHub && (Boolean(mode.isAddingServer) || (existingServer !== undefined && existingServer.id !== 'gitlab.com'));
  const usePat = authMethod === 'pat';
  const useClientId = isSelfHostedGitLab && authMethod === 'client_id';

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

  const copyText = (value: string) => {
    void navigator.clipboard.writeText(value);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 1500);
  };

  const ensureGitLabServerSaved = async (explicitClientId?: string): Promise<string | undefined> => {
    if (mode.kind !== 'gitlab') {
      return undefined;
    }

    let targetServerId = resolvedServerId ?? existingServer?.id;
    if (mode.isAddingServer || serverUrl.trim() || explicitClientId !== undefined) {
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
      if (mode.kind === 'github') {
        await reviewApi.signOutGitHub();
      } else if (existingServer) {
        await reviewApi.signOutGitLab(existingServer.id);
      }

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

  return (
    <Modal
      open
      onOpenChange={(open) => !open && handleClose()}
      title={isGitHub ? copy.remote.connectGitHubTitle : copy.remote.connectGitLabTitle}
      description={isGitHub ? copy.remote.connectGitHubBody : copy.remote.connectGitLabBody}
    >
      <div class="space-y-4 text-xs">
        <div class="space-y-3.5">
          {isConnected && !flow && (
            <div class="flex items-center justify-between rounded-lg border bg-muted/40 px-3 py-2.5">
              <div>
                <div class="font-medium text-foreground">{account ?? copy.remote.account}</div>
                <div class="text-muted-foreground">{isGitHub ? copy.sources.github : existingServer?.baseUrl}</div>
              </div>
              <Button variant="outline" size="sm" disabled={isBusy} onClick={() => void handleSignOut()}>
                {copy.remote.signOut}
              </Button>
            </div>
          )}

          {isSelfHostedGitLab && !flow && (
            <>
              <div class="space-y-1">
                <Label>{copy.remote.serverUrlLabel}</Label>
                <Input
                  value={serverUrl}
                  onInput={(e) => setServerUrl((e.target as HTMLInputElement).value)}
                  placeholder={copy.remote.serverUrlPlaceholder}
                />
              </div>
              <div class="space-y-1">
                <Label>{copy.remote.serverNameLabel}</Label>
                <Input
                  value={serverLabel}
                  onInput={(e) => setServerLabel((e.target as HTMLInputElement).value)}
                  placeholder={copy.sources.gitlab}
                />
              </div>
            </>
          )}

          {useClientId && !flow && (
            <>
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
              <div class="space-y-1 rounded-lg border bg-muted/40 p-2.5">
                <div class="font-medium text-muted-foreground">{copy.remote.redirectUriLabel}</div>
                <div class="flex items-center gap-2">
                  <code class="min-w-0 flex-1 truncate font-mono text-xs">{config.gitlabRedirectUri}</code>
                  <Button variant="outline" size="sm" onClick={() => copyText(config.gitlabRedirectUri)}>
                    {isCopied ? <Check size={12} /> : <Copy size={12} />}
                    {isCopied ? copy.remote.copied : copy.remote.copyCode}
                  </Button>
                </div>
              </div>
            </>
          )}

          {usePat && !flow && (
            <div class="space-y-2">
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
          )}

          {!flow && (
            <div class="flex flex-wrap gap-x-3 gap-y-1">
              {authMethod !== 'oauth' && (
                <button
                  type="button"
                  class="text-muted-foreground underline hover:text-foreground"
                  onClick={() => {
                    setAuthMethod('oauth');
                    setPatReason(null);
                    setLocalError(null);
                  }}
                >
                  {copy.remote.useOAuthInstead}
                </button>
              )}
              {authMethod !== 'pat' && (
                <button
                  type="button"
                  class="text-muted-foreground underline hover:text-foreground"
                  onClick={() => {
                    setAuthMethod('pat');
                    setPatReason(null);
                    setLocalError(null);
                  }}
                >
                  {copy.remote.usePatInstead}
                </button>
              )}
              {isSelfHostedGitLab && authMethod !== 'client_id' && (
                <button
                  type="button"
                  class="text-muted-foreground underline hover:text-foreground"
                  onClick={() => {
                    setAuthMethod('client_id');
                    setPatReason(null);
                    setLocalError(null);
                  }}
                >
                  {copy.remote.useClientIdInstead}
                </button>
              )}
            </div>
          )}

          {flow && (
            <div class="space-y-3 rounded-xl border border-primary/40 bg-primary/5 p-4 text-center">
              {flow.flow.userCode && (
                <div class="space-y-2">
                  <div class="font-mono text-xl font-bold tracking-widest text-foreground">{flow.flow.userCode}</div>
                  <div class="flex justify-center gap-2">
                    <Button variant="outline" size="sm" onClick={() => copyText(flow.flow.userCode!)}>
                      {isCopied ? <Check size={12} /> : <Copy size={12} />}
                      {isCopied ? copy.remote.copied : copy.remote.copyCode}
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
                <Loader2 size={14} class="animate-spin" />
                <span>{copy.remote.waitingAuth}</span>
              </div>
            </div>
          )}

          {errorText && <div class="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-danger">{errorText}</div>}
        </div>

        <div class="flex items-center justify-end gap-2 border-t pt-3">
          <Button variant="outline" onClick={handleClose}>
            {copy.remote.cancel}
          </Button>
          {!flow && isGitHub && (
            <Button disabled={isBusy || (usePat && !patToken.trim())} onClick={() => void (usePat ? submitGitHubToken() : startGitHub())}>
              {usePat ? copy.remote.signInWithToken : isConnected ? copy.remote.reconnect : copy.remote.signIn}
            </Button>
          )}
          {!flow && !isGitHub && (
            <>
              {mode.isAddingServer && !usePat && (
                <Button variant="outline" disabled={isBusy || !serverUrl.trim()} onClick={() => void saveAndSignInGitLab(false)}>
                  {copy.remote.saveServer}
                </Button>
              )}
              <Button
                disabled={isBusy || (!existingServer && !serverUrl.trim()) || (usePat && !patToken.trim()) || (useClientId && !gitlabClientId.trim())}
                onClick={() => void (usePat ? submitGitLabToken() : saveAndSignInGitLab(true))}
              >
                {usePat ? copy.remote.signInWithToken : isConnected ? copy.remote.reconnect : copy.remote.signIn}
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
