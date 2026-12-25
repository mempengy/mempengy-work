import { Check, Copy, ExternalLink, Loader2 } from 'lucide-preact';
import { useState } from 'preact/hooks';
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

  const [githubClientId, setGithubClientId] = useState(config?.githubClientId ?? '');
  const [serverUrl, setServerUrl] = useState(existingServer?.baseUrl ?? '');
  const [serverLabel, setServerLabel] = useState(existingServer?.label ?? '');
  const [gitlabClientId, setGitlabClientId] = useState(existingServer?.clientId ?? '');
  const [isBusy, setIsBusy] = useState(false);
  const [isCopied, setIsCopied] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  if (!mode || !config) {
    return null;
  }

  const flow = activeAuthFlow.value;
  const errorText = localError || authFlowError.value;

  const handleClose = () => {
    if (flow) {
      void reviewApi.cancelSignIn(flow.flow.flowId);
      activeAuthFlow.value = null;
    }

    authFlowError.value = null;
    setLocalError(null);
    onClose();
  };

  const copyText = (value: string) => {
    void navigator.clipboard.writeText(value);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 1500);
  };

  const startGitHub = async () => {
    setIsBusy(true);
    setLocalError(null);
    authFlowError.value = null;
    try {
      const started = await reviewApi.startGitHubSignIn({ clientId: githubClientId.trim() || undefined });
      activeAuthFlow.value = { provider: 'github', flow: started };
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
      let targetServerId = existingServer?.id;
      if (mode.kind === 'gitlab' && (mode.isAddingServer || serverUrl.trim() || gitlabClientId.trim())) {
        const base = serverUrl.trim() || existingServer?.baseUrl || 'https://gitlab.com';
        const servers = await reviewApi.saveGitLabServer({
          id: existingServer?.id,
          baseUrl: base,
          label: serverLabel.trim() || undefined,
          clientId: gitlabClientId.trim() || undefined
        });
        await refreshConfig();
        targetServerId = existingServer?.id ?? servers[servers.length - 1]?.id;
      }

      if (shouldSignIn && targetServerId) {
        const started = await reviewApi.startGitLabSignIn(targetServerId);
        activeAuthFlow.value = { provider: 'gitlab', serverId: targetServerId, flow: started };
      } else {
        handleClose();
      }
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

  const isGitHub = mode.kind === 'github';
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

          {!isGitHub && (mode.isAddingServer || existingServer) && !flow && (
            <>
              <div class="space-y-1">
                <Label>{copy.remote.serverUrlLabel}</Label>
                <Input
                  value={serverUrl}
                  onInput={(e) => setServerUrl((e.target as HTMLInputElement).value)}
                  placeholder={copy.remote.serverUrlPlaceholder}
                  disabled={existingServer?.id === 'gitlab.com'}
                />
              </div>
              <div class="space-y-1">
                <Label>{copy.remote.serverNameLabel}</Label>
                <Input
                  value={serverLabel}
                  onInput={(e) => setServerLabel((e.target as HTMLInputElement).value)}
                  placeholder={copy.sources.gitlab}
                  disabled={existingServer?.id === 'gitlab.com'}
                />
              </div>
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

          {isGitHub && !flow && (
            <div class="space-y-1">
              <Label>{copy.remote.clientIdLabel}</Label>
              <Input
                value={githubClientId}
                onInput={(e) => setGithubClientId((e.target as HTMLInputElement).value)}
                placeholder={copy.remote.clientIdPlaceholderGitHub}
                class="font-mono"
              />
              <p class="text-muted-foreground">{copy.remote.clientIdHint}</p>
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
            <Button disabled={isBusy} onClick={() => void startGitHub()}>
              {isConnected ? copy.remote.reconnect : copy.remote.signIn}
            </Button>
          )}
          {!flow && !isGitHub && (
            <>
              {mode.isAddingServer && (
                <Button variant="outline" disabled={isBusy || !serverUrl.trim()} onClick={() => void saveAndSignInGitLab(false)}>
                  {copy.remote.saveServer}
                </Button>
              )}
              <Button disabled={isBusy || (!existingServer && !serverUrl.trim())} onClick={() => void saveAndSignInGitLab(true)}>
                {isConnected ? copy.remote.reconnect : copy.remote.signIn}
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
