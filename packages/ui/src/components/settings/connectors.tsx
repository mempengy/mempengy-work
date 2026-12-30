import { ChevronDown, Plug, Plus, RefreshCw, X } from 'lucide-react';
import { useState } from 'react';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Alert } from '../ui/alert';
import { useSettingsScope } from '../../state/settings-scope';
import { Input } from '../ui/input';
import { Field } from './shared';
import { ConnectorCard } from './connector-card';
import { useConnectorList } from './connector-list';
import { copy } from '@mempengy/themes/active';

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
    <div className="grid gap-1.5">
      {rows.map((row, i) => (
        <div key={i} className="flex gap-2">
          <Input
            className="w-44 font-mono text-xs"
            placeholder={placeholder}
            spellCheck={false}
            aria-label={copy.settings.connectors.rows.name}
            value={row.name}
            onChange={(e) => setRow(i, { name: (e.target as HTMLInputElement).value })}
          />
          <Input
            className="font-mono text-xs"
            type="password"
            autoComplete="off"
            placeholder={copy.settings.connectors.rows.valuePlaceholder}
            aria-label={copy.settings.connectors.rows.value}
            value={row.value}
            onChange={(e) => setRow(i, { value: (e.target as HTMLInputElement).value })}
          />
          <Button
            size="icon"
            variant="ghost"
            className="h-9 w-9"
            aria-label={copy.settings.connectors.rows.remove}
            onClick={() => setRows(rows.length > 1 ? rows.filter((_, j) => j !== i) : [{ name: '', value: '' }])}
          >
            <X size={13} />
          </Button>
        </div>
      ))}
      <button
        className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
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
    <div className="grid gap-2">
      <div className="grid grid-cols-2 gap-2">
        <Field text={copy.settings.connectors.form.clientId}>
          <Input autoComplete="off" spellCheck={false} value={form.cid} onChange={(e) => form.setCid((e.target as HTMLInputElement).value)} />
        </Field>
        <Field text={copy.settings.connectors.form.clientSecret}>
          <Input type="password" autoComplete="off" value={form.secret} onChange={(e) => form.setSecret((e.target as HTMLInputElement).value)} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Field text={copy.settings.connectors.form.scope} hint={copy.common.optional}>
          <Input spellCheck={false} value={form.scope} onChange={(e) => form.setScope((e.target as HTMLInputElement).value)} />
        </Field>
        <Field text={copy.settings.connectors.form.authServer} hint={copy.common.recommended}>
          <Input
            spellCheck={false}
            placeholder="https://auth.example.com"
            value={form.issuer}
            onChange={(e) => form.setIssuer((e.target as HTMLInputElement).value)}
          />
        </Field>
      </div>
      <p className="text-xs text-muted-foreground">{copy.settings.connectors.form.authServerHint}</p>
    </div>
  );
}

function OAuthClientFields({ form }: { form: ConnectorForm }) {
  return (
    <details className="group text-xs">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground">
        <ChevronDown size={12} className="-rotate-90 transition-transform group-open:rotate-0" />
        {copy.settings.connectors.form.ownClient}
      </summary>
      <div className="mt-2 grid gap-2">
        <p className="text-muted-foreground">
          {copy.settings.connectors.form.ownClientHint}
          <code className="rounded-sm bg-muted px-1">http://127.0.0.1:47617/callback</code>.
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Field text={copy.settings.connectors.form.clientId}>
            <Input autoComplete="off" spellCheck={false} value={form.cid} onChange={(e) => form.setCid((e.target as HTMLInputElement).value)} />
          </Field>
          <Field text={copy.settings.connectors.form.clientSecret} hint={copy.settings.connectors.form.ifAny}>
            <Input type="password" autoComplete="off" value={form.secret} onChange={(e) => form.setSecret((e.target as HTMLInputElement).value)} />
          </Field>
        </div>
        <Field text={copy.settings.connectors.form.scope} hint={copy.common.optional}>
          <Input spellCheck={false} value={form.scope} onChange={(e) => form.setScope((e.target as HTMLInputElement).value)} />
        </Field>
      </div>
    </details>
  );
}

function AuthFields({ form }: { form: ConnectorForm }) {
  const { mode } = form;

  return (
    <div className="enter-soft grid gap-2.5">
      <div className="grid gap-1.5">
        <div className="text-xs font-medium">{copy.settings.connectors.form.auth}</div>
        <div role="radiogroup" aria-label={copy.settings.connectors.form.auth} className="flex flex-wrap gap-1.5">
          {AUTH_MODES.map((option) => (
            <button
              key={option.id}
              role="radio"
              aria-checked={mode === option.id}
              className={cn(
                'h-7 rounded-md border px-2.5 text-xs transition-colors',
                mode === option.id ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent'
              )}
              onClick={() => form.chooseMode(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{AUTH_MODES.find((option) => option.id === mode)?.hint}</p>
      </div>
      {mode === 'bearer' && (
        <Field text={copy.settings.connectors.auth.token}>
          <Input
            className="font-mono text-xs"
            type="password"
            autoComplete="off"
            placeholder="ghp_…"
            value={form.token}
            onChange={(e) => form.setToken((e.target as HTMLInputElement).value)}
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
    <div className="enter-soft grid gap-3 rounded-lg border bg-card p-3.5">
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-[9rem_1fr]">
        <Field text={copy.settings.connectors.form.name}>
          <Input
            placeholder={copy.settings.connectors.form.nameExample}
            spellCheck={false}
            value={form.name}
            onChange={(e) => form.setName((e.target as HTMLInputElement).value)}
          />
        </Field>
        <Field text={copy.settings.connectors.form.target}>
          <Input
            placeholder={copy.settings.connectors.form.targetExample}
            spellCheck={false}
            value={form.target}
            onChange={(e) => form.setTarget((e.target as HTMLInputElement).value)}
          />
        </Field>
      </div>

      {isUrl ? (
        <AuthFields form={form} />
      ) : (
        target.trim() && (
          <div className="grid gap-1.5">
            <div className="text-xs font-medium">
              {copy.settings.connectors.form.env}
              <span className="font-normal text-muted-foreground">{copy.settings.connectors.form.envHint}</span>
            </div>
            <PairRows form={form} placeholder={ENV_NAME_EXAMPLE} />
          </div>
        )
      )}

      {((isUrl && mode !== 'none') || (!isUrl && target.trim())) && (
        <p className="text-xs text-muted-foreground">
          {copy.settings.connectors.form.secretsNote(mode === 'oauth' && isUrl ? 'Sign-in tokens are encrypted with the macOS Keychain. ' : '')}
        </p>
      )}
      <div className="flex items-center justify-end gap-2">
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
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
      <Plug size={22} className="text-muted-foreground" />
      <div>
        <div className="text-[13px] font-medium">{copy.settings.connectors.empty}</div>
        <div className="mx-auto mt-0.5 max-w-xs text-xs text-muted-foreground">{copy.settings.connectors.emptyDetail(personaName())}</div>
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
    <div className="grid gap-2">
      {list === null && busy && <div className="py-6 text-center text-xs text-muted-foreground">{copy.settings.connectors.connectingAll}</div>}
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
        <div className="mt-1 flex items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
            <Plus size={13} />
            {copy.settings.connectors.add}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(api.mcp.reload())}>
            <RefreshCw size={13} className={cn(busy && 'animate-spin')} />
            {copy.settings.connectors.reconnectAll}
          </Button>
        </div>
      )}
    </div>
  );
}
