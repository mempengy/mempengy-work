import { AlertCircle, ChevronDown, ExternalLink, LogOut, Plug, Plus, RefreshCw, X } from 'lucide-preact';
import { useEffect, useState } from 'preact/hooks';
import { type McpServerInfo } from '../../../../shared/ipc';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Badge } from '../ui/badge';
import { Alert } from '../ui/alert';
import { api } from '@/api';
import { Input } from '../ui/input';
import { Card, ConfirmRemove, Field, errText } from './shared';
import { personaName } from '../../state';
import { copy } from '../../../../themes/active';

export const AUTH_MODES: { id: AuthMode; label: string; hint: string }[] = [
  { id: 'none', label: copy.settings.connectors.auth.none, hint: copy.settings.connectors.auth.noneDetail },
  { id: 'oauth', label: 'OAuth', hint: copy.settings.connectors.auth.oauthDetail },
  { id: 'bearer', label: copy.settings.connectors.auth.token, hint: copy.settings.connectors.auth.tokenDetail },
  { id: 'client_credentials', label: copy.settings.connectors.auth.client, hint: copy.settings.connectors.auth.clientDetail },
  { id: 'headers', label: copy.settings.connectors.auth.headers, hint: copy.settings.connectors.auth.headersDetail }
];

export const AUTH_LABEL: Record<string, string> = {
  none: '',
  header: copy.settings.connectors.auth.tokenOrHeaders,
  oauth: 'OAuth',
  client_credentials: copy.settings.connectors.auth.clientCredentials
};

export type AuthMode = 'none' | 'oauth' | 'bearer' | 'client_credentials' | 'headers';

export function Connectors() {
  const [list, setList] = useState<McpServerInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [adding, setAdding] = useState(false);
  const [signing, setSigning] = useState<string | null>(null); // connector waiting for the browser
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [mode, setMode] = useState<AuthMode>('none');
  const [rows, setRows] = useState([{ name: '', value: '' }]);
  const [token, setToken] = useState('');
  const [cid, setCid] = useState('');
  const [secret, setSecret] = useState('');
  const [scope, setScope] = useState('');
  const [issuer, setIssuer] = useState('');
  const [openTools, setOpenTools] = useState<string | null>(null);
  const run = async (p: Promise<McpServerInfo[]>) => {
    setBusy(true);
    setErr('');
    try {
      setList(await p);

      return true;
    } catch (e) {
      setErr(errText(e));

      return false;
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => void run(api.mcp.list()), []);
  const isUrl = /^https?:\/\//.test(target.trim());
  const modes = isUrl ? AUTH_MODES : [];
  const reset = () => {
    setName('');
    setTarget('');
    setMode('none');
    setRows([{ name: '', value: '' }]);
    setToken('');
    setCid('');
    setSecret('');
    setScope('');

    return setIssuer('');
  };

  const needsFields = isUrl && ((mode === 'bearer' && !token.trim()) || (mode === 'client_credentials' && (!cid.trim() || !secret.trim())));

  const signIn = async (n: string) => {
    setSigning(n);
    setErr('');
    try {
      setList(await api.mcp.signin(n));
    } catch (e) {
      const m = errText(e);
      if (!/cancelled/i.test(m)) {
        setErr(m);
      }

      setList(await api.mcp.list().catch(() => list));
    } finally {
      setSigning(null);
    }
  };

  const add = async () => {
    const secrets = (mode === 'headers' || !isUrl ? rows : []).filter((r) => r.name.trim());
    const auth = !isUrl
      ? undefined
      : mode === 'bearer'
        ? { type: 'bearer' as const, token }
        : mode === 'oauth'
          ? { type: 'oauth' as const, clientId: cid, clientSecret: secret, scope }
          : mode === 'client_credentials'
            ? { type: 'client_credentials' as const, clientId: cid, clientSecret: secret, scope, issuer }
            : undefined;
    const n = name.trim();
    if (await run(api.mcp.add(n, { target, secrets, auth }))) {
      const wantsSignIn = mode === 'oauth' && isUrl;
      reset();
      setAdding(false);
      if (wantsSignIn) {
        void signIn(n);
      } // the next step is always signing in, so start it
    }
  };

  const setRow = (i: number, patch: Partial<{ name: string; value: string }>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const pairRows = (placeholder: string) => (
    <div class="grid gap-1.5">
      {rows.map((r, i) => (
        <div key={i} class="flex gap-2">
          <Input
            class="w-44 font-mono text-xs"
            placeholder={placeholder}
            spellcheck={false}
            aria-label={copy.settings.connectors.rows.name}
            value={r.name}
            onInput={(e) => setRow(i, { name: (e.target as HTMLInputElement).value })}
          />
          <Input
            class="font-mono text-xs"
            type="password"
            autocomplete="off"
            placeholder={copy.settings.connectors.rows.valuePlaceholder}
            aria-label={copy.settings.connectors.rows.value}
            value={r.value}
            onInput={(e) => setRow(i, { value: (e.target as HTMLInputElement).value })}
          />
          <Button
            size="icon"
            variant="ghost"
            class="h-9 w-9"
            aria-label={copy.settings.connectors.rows.remove}
            onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : [{ name: '', value: '' }])}
          >
            <X size={13} />
          </Button>
        </div>
      ))}
      <button
        class="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        onClick={() => setRows([...rows, { name: '', value: '' }])}
      >
        <Plus size={12} />
        {copy.settings.connectors.rows.add}
      </button>
    </div>
  );

  return (
    <div class="grid gap-2">
      {list === null && busy && <div class="py-6 text-center text-xs text-muted-foreground">{copy.settings.connectors.connectingAll}</div>}
      {list?.length === 0 && !adding && (
        <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Plug size={22} class="text-muted-foreground" />
          <div>
            <div class="text-[13px] font-medium">{copy.settings.connectors.empty}</div>
            <div class="mx-auto mt-0.5 max-w-xs text-xs text-muted-foreground">{copy.settings.connectors.emptyDetail(personaName())}</div>
          </div>
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus size={13} />
            {copy.settings.connectors.add}
          </Button>
        </div>
      )}
      {list?.map((m) => {
        const waiting = signing === m.name;
        const label = AUTH_LABEL[m.auth];

        return (
          <Card
            key={m.name}
            avatar={m.name[0].toUpperCase()}
            title={m.name}
            on={!!m.ok}
            status={
              waiting ? (
                <span class="animate-pulse">{copy.settings.connectors.status.waiting}</span>
              ) : m.ok ? (
                copy.settings.connectors.status.connected(m.tools.length, label)
              ) : m.needsSignIn ? (
                <span class="text-warning">{copy.settings.connectors.status.needsSignIn}</span>
              ) : (
                <span class="text-danger">{copy.settings.connectors.status.failed}</span>
              )
            }
            actions={
              <>
                {waiting ? (
                  <Button size="sm" variant="outline" onClick={() => void api.mcp.cancelsignin(m.name)}>
                    {copy.common.cancel}
                  </Button>
                ) : m.needsSignIn || (m.auth === 'oauth' && !m.ok) ? (
                  <Button size="sm" disabled={busy || signing !== null} onClick={() => void signIn(m.name)}>
                    <ExternalLink size={13} />
                    {copy.settings.connectors.signIn}
                  </Button>
                ) : m.auth === 'oauth' && m.signedIn ? (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(api.mcp.signout(m.name))}>
                    <LogOut size={13} />
                    {copy.settings.connectors.signOut}
                  </Button>
                ) : null}
                {m.plugin ? (
                  <Badge title={copy.settings.connectors.manageInPlugins}>{copy.settings.connectors.fromPlugin(m.plugin)}</Badge>
                ) : (
                  <ConfirmRemove
                    label={copy.settings.connectors.remove(m.name)}
                    disabled={busy || waiting}
                    onConfirm={() => void run(api.mcp.remove(m.name))}
                  />
                )}
              </>
            }
          >
            <div class="grid gap-1.5">
              <div class="truncate font-mono text-xs text-muted-foreground" title={m.target}>
                {m.target}
              </div>
              {m.secretNames.length > 0 && <div class="text-xs text-muted-foreground">{copy.settings.connectors.secretsSet(m.secretNames.join(', '))}</div>}
              {m.needsSignIn && !waiting && <div class="text-xs text-muted-foreground">{copy.settings.connectors.signInHint}</div>}
              {m.error && (
                <div class="flex items-start gap-1.5 rounded-md bg-danger/10 px-2 py-1.5 text-xs text-danger">
                  <AlertCircle size={13} class="mt-px shrink-0" />
                  <span class="select-text break-words">{m.error}</span>
                </div>
              )}
              {m.tools.length > 0 && (
                <>
                  <button
                    class="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    aria-expanded={openTools === m.name}
                    onClick={() => setOpenTools(openTools === m.name ? null : m.name)}
                  >
                    <ChevronDown size={12} class={cn('transition-transform', openTools !== m.name && '-rotate-90')} />
                    {copy.settings.connectors.tools}
                  </button>
                  {openTools === m.name && (
                    <div class="enter-soft flex flex-wrap gap-1">
                      {m.tools.map((t) => (
                        <code class="rounded-sm bg-muted px-1.5 py-0.5 text-[11px]">{t}</code>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </Card>
        );
      })}
      {adding && (
        <div class="enter-soft grid gap-3 rounded-lg border bg-card p-3.5">
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-[9rem_1fr]">
            <Field text={copy.settings.connectors.form.name}>
              <Input
                placeholder={copy.settings.connectors.form.nameExample}
                spellcheck={false}
                value={name}
                onInput={(e) => setName((e.target as HTMLInputElement).value)}
              />
            </Field>
            <Field text={copy.settings.connectors.form.target}>
              <Input
                placeholder={copy.settings.connectors.form.targetExample}
                spellcheck={false}
                value={target}
                onInput={(e) => setTarget((e.target as HTMLInputElement).value)}
              />
            </Field>
          </div>

          {isUrl ? (
            <div class="enter-soft grid gap-2.5">
              <div class="grid gap-1.5">
                <div class="text-xs font-medium">{copy.settings.connectors.form.auth}</div>
                <div role="radiogroup" aria-label={copy.settings.connectors.form.auth} class="flex flex-wrap gap-1.5">
                  {modes.map((m) => (
                    <button
                      key={m.id}
                      role="radio"
                      aria-checked={mode === m.id}
                      class={cn(
                        'h-7 rounded-md border px-2.5 text-xs transition-colors',
                        mode === m.id ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent'
                      )}
                      onClick={() => {
                        setMode(m.id);
                        setCid('');
                        setSecret('');
                        setScope('');
                        setIssuer('');

                        return setToken('');
                      }}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                <p class="text-xs text-muted-foreground">{modes.find((m) => m.id === mode)?.hint}</p>
              </div>
              {mode === 'bearer' && (
                <Field text={copy.settings.connectors.auth.token}>
                  <Input
                    class="font-mono text-xs"
                    type="password"
                    autocomplete="off"
                    placeholder="ghp_…"
                    value={token}
                    onInput={(e) => setToken((e.target as HTMLInputElement).value)}
                  />
                </Field>
              )}
              {mode === 'headers' && pairRows('X-API-Key')}
              {mode === 'client_credentials' && (
                <div class="grid gap-2">
                  <div class="grid grid-cols-2 gap-2">
                    <Field text={copy.settings.connectors.form.clientId}>
                      <Input autocomplete="off" spellcheck={false} value={cid} onInput={(e) => setCid((e.target as HTMLInputElement).value)} />
                    </Field>
                    <Field text={copy.settings.connectors.form.clientSecret}>
                      <Input type="password" autocomplete="off" value={secret} onInput={(e) => setSecret((e.target as HTMLInputElement).value)} />
                    </Field>
                  </div>
                  <div class="grid grid-cols-2 gap-2">
                    <Field text={copy.settings.connectors.form.scope} hint={copy.common.optional}>
                      <Input spellcheck={false} value={scope} onInput={(e) => setScope((e.target as HTMLInputElement).value)} />
                    </Field>
                    <Field text={copy.settings.connectors.form.authServer} hint={copy.common.recommended}>
                      <Input
                        spellcheck={false}
                        placeholder="https://auth.example.com"
                        value={issuer}
                        onInput={(e) => setIssuer((e.target as HTMLInputElement).value)}
                      />
                    </Field>
                  </div>
                  <p class="text-xs text-muted-foreground">{copy.settings.connectors.form.authServerHint}</p>
                </div>
              )}
              {mode === 'oauth' && (
                <details class="group text-xs">
                  <summary class="flex w-fit cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground">
                    <ChevronDown size={12} class="-rotate-90 transition-transform group-open:rotate-0" />
                    {copy.settings.connectors.form.ownClient}
                  </summary>
                  <div class="mt-2 grid gap-2">
                    <p class="text-muted-foreground">
                      {copy.settings.connectors.form.ownClientHint}
                      <code class="rounded-sm bg-muted px-1">http://127.0.0.1:47617/callback</code>.
                    </p>
                    <div class="grid grid-cols-2 gap-2">
                      <Field text={copy.settings.connectors.form.clientId}>
                        <Input autocomplete="off" spellcheck={false} value={cid} onInput={(e) => setCid((e.target as HTMLInputElement).value)} />
                      </Field>
                      <Field text={copy.settings.connectors.form.clientSecret} hint={copy.settings.connectors.form.ifAny}>
                        <Input type="password" autocomplete="off" value={secret} onInput={(e) => setSecret((e.target as HTMLInputElement).value)} />
                      </Field>
                    </div>
                    <Field text={copy.settings.connectors.form.scope} hint={copy.common.optional}>
                      <Input spellcheck={false} value={scope} onInput={(e) => setScope((e.target as HTMLInputElement).value)} />
                    </Field>
                  </div>
                </details>
              )}
            </div>
          ) : (
            target.trim() && (
              <div class="grid gap-1.5">
                <div class="text-xs font-medium">
                  {copy.settings.connectors.form.env}
                  <span class="font-normal text-muted-foreground">{copy.settings.connectors.form.envHint}</span>
                </div>
                {pairRows('API_KEY')}
              </div>
            )
          )}

          {((isUrl && mode !== 'none') || (!isUrl && target.trim())) && (
            <p class="text-xs text-muted-foreground">
              {copy.settings.connectors.form.secretsNote(mode === 'oauth' && isUrl ? 'Sign-in tokens are encrypted with the macOS Keychain. ' : '')}
            </p>
          )}
          <div class="flex items-center justify-end gap-2">
            <Button
              variant="ghost"
              onClick={() => {
                setAdding(false);
                setErr('');

                return reset();
              }}
            >
              {copy.common.cancel}
            </Button>
            <Button disabled={busy || !name.trim() || !target.trim() || needsFields} onClick={add}>
              {busy
                ? copy.common.connecting
                : mode === 'oauth' && isUrl
                  ? copy.settings.connectors.form.addAndSignIn
                  : copy.settings.connectors.form.addConnector}
            </Button>
          </div>
        </div>
      )}
      {err && <Alert>{err}</Alert>}
      {!!list?.length && !adding && (
        <div class="mt-1 flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus size={13} />
            {copy.settings.connectors.add}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(api.mcp.reload())}>
            <RefreshCw size={13} class={cn(busy && 'animate-spin')} />
            {copy.settings.connectors.reconnectAll}
          </Button>
        </div>
      )}
    </div>
  );
}
