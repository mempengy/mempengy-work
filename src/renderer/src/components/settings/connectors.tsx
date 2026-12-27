import { ChevronDown, Plug, Plus, RefreshCw, X } from 'lucide-preact';
import { useState } from 'preact/hooks';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Alert } from '../ui/alert';
import { useSettingsScope } from '../../state/settings-scope';
import { Input } from '../ui/input';
import { Field } from './shared';
import { ConnectorCard } from './connector-card';
import { useConnectorList } from './connector-list';
import { copy } from '../../../../themes/active';

/** Example names, the same in every language. */
const HEADER_NAME_EXAMPLE = 'X-API-Key';
const ENV_NAME_EXAMPLE = 'API_KEY';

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

function authConfig(mode: AuthMode, fields: { token: string; clientId: string; clientSecret: string; scope: string; issuer: string }) {
  const { token, clientId, clientSecret, scope, issuer } = fields;
  switch (mode) {
    case 'bearer':
      return { type: 'bearer' as const, token };
    case 'oauth':
      return { type: 'oauth' as const, clientId, clientSecret, scope };
    case 'client_credentials':
      return { type: 'client_credentials' as const, clientId, clientSecret, scope, issuer };
    default:
      return undefined;
  }
}

/** What the "add a connector" form holds. It lives as long as the list, so closing the form does not lose it. */
function useConnectorForm() {
  const [name, setName] = useState('');
  const [target, setTarget] = useState('');
  const [mode, setMode] = useState<AuthMode>('none');
  const [rows, setRows] = useState([{ name: '', value: '' }]);
  const [token, setToken] = useState('');
  const [cid, setCid] = useState('');
  const [secret, setSecret] = useState('');
  const [scope, setScope] = useState('');
  const [issuer, setIssuer] = useState('');
  const isUrl = /^https?:\/\//.test(target.trim());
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

  const chooseMode = (next: AuthMode) => {
    setMode(next);
    setCid('');
    setSecret('');
    setScope('');
    setIssuer('');

    return setToken('');
  };

  const needsFields = isUrl && ((mode === 'bearer' && !token.trim()) || (mode === 'client_credentials' && (!cid.trim() || !secret.trim())));
  const values = { name, target, mode, rows, token, cid, secret, scope, issuer };
  const setters = { setName, setTarget, setRows, setToken, setCid, setSecret, setScope, setIssuer };

  return { ...values, ...setters, isUrl, needsFields, reset, chooseMode };
}

type ConnectorForm = ReturnType<typeof useConnectorForm>;

function PairRows({ form, placeholder }: { form: ConnectorForm; placeholder: string }) {
  const { rows, setRows } = form;
  const setRow = (i: number, patch: Partial<{ name: string; value: string }>) => setRows(rows.map((row, j) => (j === i ? { ...row, ...patch } : row)));

  return (
    <div class="grid gap-1.5">
      {rows.map((row, i) => (
        <div key={i} class="flex gap-2">
          <Input
            class="w-44 font-mono text-xs"
            placeholder={placeholder}
            spellcheck={false}
            aria-label={copy.settings.connectors.rows.name}
            value={row.name}
            onInput={(e) => setRow(i, { name: (e.target as HTMLInputElement).value })}
          />
          <Input
            class="font-mono text-xs"
            type="password"
            autocomplete="off"
            placeholder={copy.settings.connectors.rows.valuePlaceholder}
            aria-label={copy.settings.connectors.rows.value}
            value={row.value}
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
}

function ClientCredentialsFields({ form }: { form: ConnectorForm }) {
  return (
    <div class="grid gap-2">
      <div class="grid grid-cols-2 gap-2">
        <Field text={copy.settings.connectors.form.clientId}>
          <Input autocomplete="off" spellcheck={false} value={form.cid} onInput={(e) => form.setCid((e.target as HTMLInputElement).value)} />
        </Field>
        <Field text={copy.settings.connectors.form.clientSecret}>
          <Input type="password" autocomplete="off" value={form.secret} onInput={(e) => form.setSecret((e.target as HTMLInputElement).value)} />
        </Field>
      </div>
      <div class="grid grid-cols-2 gap-2">
        <Field text={copy.settings.connectors.form.scope} hint={copy.common.optional}>
          <Input spellcheck={false} value={form.scope} onInput={(e) => form.setScope((e.target as HTMLInputElement).value)} />
        </Field>
        <Field text={copy.settings.connectors.form.authServer} hint={copy.common.recommended}>
          <Input
            spellcheck={false}
            placeholder="https://auth.example.com"
            value={form.issuer}
            onInput={(e) => form.setIssuer((e.target as HTMLInputElement).value)}
          />
        </Field>
      </div>
      <p class="text-xs text-muted-foreground">{copy.settings.connectors.form.authServerHint}</p>
    </div>
  );
}

function OAuthClientFields({ form }: { form: ConnectorForm }) {
  return (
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
            <Input autocomplete="off" spellcheck={false} value={form.cid} onInput={(e) => form.setCid((e.target as HTMLInputElement).value)} />
          </Field>
          <Field text={copy.settings.connectors.form.clientSecret} hint={copy.settings.connectors.form.ifAny}>
            <Input type="password" autocomplete="off" value={form.secret} onInput={(e) => form.setSecret((e.target as HTMLInputElement).value)} />
          </Field>
        </div>
        <Field text={copy.settings.connectors.form.scope} hint={copy.common.optional}>
          <Input spellcheck={false} value={form.scope} onInput={(e) => form.setScope((e.target as HTMLInputElement).value)} />
        </Field>
      </div>
    </details>
  );
}

function AuthFields({ form }: { form: ConnectorForm }) {
  const { mode } = form;

  return (
    <div class="enter-soft grid gap-2.5">
      <div class="grid gap-1.5">
        <div class="text-xs font-medium">{copy.settings.connectors.form.auth}</div>
        <div role="radiogroup" aria-label={copy.settings.connectors.form.auth} class="flex flex-wrap gap-1.5">
          {AUTH_MODES.map((option) => (
            <button
              key={option.id}
              role="radio"
              aria-checked={mode === option.id}
              class={cn(
                'h-7 rounded-md border px-2.5 text-xs transition-colors',
                mode === option.id ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent'
              )}
              onClick={() => form.chooseMode(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <p class="text-xs text-muted-foreground">{AUTH_MODES.find((option) => option.id === mode)?.hint}</p>
      </div>
      {mode === 'bearer' && (
        <Field text={copy.settings.connectors.auth.token}>
          <Input
            class="font-mono text-xs"
            type="password"
            autocomplete="off"
            placeholder="ghp_…"
            value={form.token}
            onInput={(e) => form.setToken((e.target as HTMLInputElement).value)}
          />
        </Field>
      )}
      {mode === 'headers' && <PairRows form={form} placeholder={HEADER_NAME_EXAMPLE} />}
      {mode === 'client_credentials' && <ClientCredentialsFields form={form} />}
      {mode === 'oauth' && <OAuthClientFields form={form} />}
    </div>
  );
}

interface AddConnectorFormProps {
  form: ConnectorForm;
  isBusy: boolean;
  onCancel: () => void;
  onAdd: () => void;
}

function AddConnectorForm({ form, isBusy, onCancel, onAdd }: AddConnectorFormProps) {
  const { name, target, mode, isUrl, needsFields } = form;
  const addLabel = mode === 'oauth' && isUrl ? copy.settings.connectors.form.addAndSignIn : copy.settings.connectors.form.addConnector;

  return (
    <div class="enter-soft grid gap-3 rounded-lg border bg-card p-3.5">
      <div class="grid grid-cols-1 gap-2 sm:grid-cols-[9rem_1fr]">
        <Field text={copy.settings.connectors.form.name}>
          <Input
            placeholder={copy.settings.connectors.form.nameExample}
            spellcheck={false}
            value={form.name}
            onInput={(e) => form.setName((e.target as HTMLInputElement).value)}
          />
        </Field>
        <Field text={copy.settings.connectors.form.target}>
          <Input
            placeholder={copy.settings.connectors.form.targetExample}
            spellcheck={false}
            value={form.target}
            onInput={(e) => form.setTarget((e.target as HTMLInputElement).value)}
          />
        </Field>
      </div>

      {isUrl ? (
        <AuthFields form={form} />
      ) : (
        target.trim() && (
          <div class="grid gap-1.5">
            <div class="text-xs font-medium">
              {copy.settings.connectors.form.env}
              <span class="font-normal text-muted-foreground">{copy.settings.connectors.form.envHint}</span>
            </div>
            <PairRows form={form} placeholder={ENV_NAME_EXAMPLE} />
          </div>
        )
      )}

      {((isUrl && mode !== 'none') || (!isUrl && target.trim())) && (
        <p class="text-xs text-muted-foreground">
          {copy.settings.connectors.form.secretsNote(mode === 'oauth' && isUrl ? 'Sign-in tokens are encrypted with the macOS Keychain. ' : '')}
        </p>
      )}
      <div class="flex items-center justify-end gap-2">
        <Button variant="ghost" onClick={onCancel}>
          {copy.common.cancel}
        </Button>
        <Button disabled={isBusy || !name.trim() || !target.trim() || needsFields} onClick={onAdd}>
          {isBusy ? copy.common.connecting : addLabel}
        </Button>
      </div>
    </div>
  );
}

function NoConnectors({ onAdd }: { onAdd: () => void }) {
  const { personaName } = useSettingsScope();

  return (
    <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
      <Plug size={22} class="text-muted-foreground" />
      <div>
        <div class="text-[13px] font-medium">{copy.settings.connectors.empty}</div>
        <div class="mx-auto mt-0.5 max-w-xs text-xs text-muted-foreground">{copy.settings.connectors.emptyDetail(personaName())}</div>
      </div>
      <Button size="sm" variant="outline" onClick={onAdd}>
        <Plus size={13} />
        {copy.settings.connectors.add}
      </Button>
    </div>
  );
}

export function Connectors() {
  const { api, placeId } = useSettingsScope();
  const { list, busy, err, setErr, signing, run, signIn } = useConnectorList(placeId);
  const [adding, setAdding] = useState(false);
  const form = useConnectorForm();
  const [openTools, setOpenTools] = useState<string | null>(null);
  const add = async () => {
    const { mode, isUrl, target, token, cid, secret, scope, issuer } = form;
    const secrets = (mode === 'headers' || !isUrl ? form.rows : []).filter((row) => row.name.trim());
    const auth = isUrl ? authConfig(mode, { token, clientId: cid, clientSecret: secret, scope, issuer }) : undefined;
    const trimmedName = form.name.trim();
    if (await run(api.mcp.add(trimmedName, { target, secrets, auth }))) {
      const wantsSignIn = mode === 'oauth' && isUrl;
      form.reset();
      setAdding(false);
      if (wantsSignIn) {
        void signIn(trimmedName);
      } // the next step is always signing in, so start it
    }
  };

  const cancel = () => {
    setAdding(false);
    setErr('');

    return form.reset();
  };

  return (
    <div class="grid gap-2">
      {list === null && busy && <div class="py-6 text-center text-xs text-muted-foreground">{copy.settings.connectors.connectingAll}</div>}
      {list?.length === 0 && !adding && <NoConnectors onAdd={() => setAdding(true)} />}
      {list?.map((server) => (
        <ConnectorCard
          key={server.name}
          server={server}
          authLabel={AUTH_LABEL[server.auth]}
          signing={signing}
          isBusy={busy}
          isToolsOpen={openTools === server.name}
          onToggleTools={() => setOpenTools(openTools === server.name ? null : server.name)}
          onSignIn={() => void signIn(server.name)}
          onSignOut={() => void run(api.mcp.signout(server.name))}
          onRemove={() => void run(api.mcp.remove(server.name))}
        />
      ))}
      {adding && <AddConnectorForm form={form} isBusy={busy} onCancel={cancel} onAdd={add} />}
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
