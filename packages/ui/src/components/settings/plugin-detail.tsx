import { AlertCircle, ChevronDown, ExternalLink } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CatalogPlugin, InstalledPlugin, PluginPreview, PluginsState } from '@mempengy/shared/ipc';
import { useSettingsScope } from '../../state/settings-scope';
import { Alert } from '../ui/alert';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import { Checkbox } from '../ui/checkbox';
import { errText } from './shared';
import { Mark, formatPluginTitle } from './plugin-row';
import { copy } from '@mempengy/themes/active';

/** One plugin's page: what it contains, and installing it. */

/** Downloads the plugin to look inside it; leaving the page throws the download away. */
function usePreview(key: string, onDone: (state: PluginsState) => void) {
  const { api } = useSettingsScope();
  const [preview, setPreview] = useState<PluginPreview | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let dead = false;
    api.plugins.inspect(key).then(
      (next) => !dead && setPreview(next),
      (e) => !dead && setErr(errText(e))
    );

    return () => {
      dead = true;
      void api.plugins.discard(key);
    };
  }, [key, api]);

  const install = async () => {
    if (!preview) {
      return;
    }

    setBusy(true);
    setErr('');
    try {
      onDone(await api.plugins.install(key, preview.fingerprint));
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  };

  return { preview, err, busy, install };
}

const HEADING = 'mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground';

function Skills({ skills }: { skills: PluginPreview['skills'] }) {
  return (
    <section>
      <h4 className={HEADING}>{copy.settings.plugins.skillCount(skills.length)}</h4>
      {skills.length === 0 ? (
        <div className="text-xs text-muted-foreground">{copy.common.noneDot}</div>
      ) : (
        <ul className="grid gap-2">
          {skills.map((skill) => (
            <li key={skill.name} className="flex flex-col gap-0.5 text-xs">
              <span className="font-medium">{skill.name}</span>
              {skill.description && <span className="text-muted-foreground">{skill.description}</span>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Connectors({ connectors }: { connectors: PluginPreview['connectors'] }) {
  return (
    <section>
      <h4 className={HEADING}>{copy.settings.plugins.connectorCount(connectors.length)}</h4>
      {connectors.length === 0 ? (
        <div className="text-xs text-muted-foreground">{copy.common.noneDot}</div>
      ) : (
        <ul className="grid gap-1.5">
          {connectors.map((connector) => (
            <li key={connector.name} className="text-xs">
              <span className="font-medium">{connector.name}</span>{' '}
              <span className="text-muted-foreground">
                {connector.kind === 'command' ? copy.settings.plugins.runsProgram : copy.settings.plugins.remoteServer}
              </span>
              <code className="mt-0.5 block select-text break-all rounded-sm bg-muted px-1.5 py-1 font-mono text-[11px]">{connector.target}</code>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Contents({ preview }: { preview: PluginPreview }) {
  return (
    <>
      <div className="grid gap-4 rounded-lg border bg-card p-3.5">
        <Skills skills={preview.skills} />
        <Connectors connectors={preview.connectors} />
        {preview.unsupported.length > 0 && (
          <section>
            <h4 className={HEADING}>{copy.settings.plugins.unused}</h4>
            <div className="flex flex-wrap gap-1">
              {preview.unsupported.map((item) => (
                <Badge key={item}>{item}</Badge>
              ))}
            </div>
          </section>
        )}
      </div>
      {preview.warnings.map((warning) => (
        <div key={warning} className="flex items-start gap-1.5 rounded-md bg-warning/10 px-2.5 py-2 text-xs">
          <AlertCircle size={13} className="mt-px shrink-0 text-warning" />
          <span>{warning}</span>
        </div>
      ))}
    </>
  );
}

/** The install button; a plugin that runs programs needs agreeing to first. */
function Install({ preview, isBusy, onInstall }: { preview: PluginPreview; isBusy: boolean; onInstall: () => void }) {
  const [agree, setAgree] = useState(false);
  const programs = preview.connectors.filter((connector) => connector.kind === 'command');
  const isEmpty = !preview.skills.length && !preview.connectors.length;
  const label = preview.installedVersion ? copy.settings.plugins.updateTo(preview.version) : copy.settings.plugins.install;

  return (
    <>
      {programs.length > 0 && (
        <label className="flex cursor-pointer items-start gap-2.5 rounded-md border border-warning/40 bg-warning/10 px-3 py-2.5 text-xs">
          <Checkbox className="mt-0.5" checked={agree} onChange={(e) => setAgree((e.target as HTMLInputElement).checked)} />
          <span>{copy.settings.plugins.programsWarning(programs.length)}</span>
        </label>
      )}
      <div className="flex items-center justify-end gap-2">
        <Button disabled={isBusy || isEmpty || (programs.length > 0 && !agree)} onClick={onInstall}>
          {isBusy ? copy.settings.plugins.installing : label}
        </Button>
      </div>
    </>
  );
}

function DetailHeader({ plugin, preview }: { plugin: CatalogPlugin | InstalledPlugin; preview: PluginPreview | null }) {
  const title = formatPluginTitle(plugin.name, (plugin as CatalogPlugin).displayName);
  const version = preview?.version && copy.common.version(preview.version);

  return (
    <div className="flex items-start gap-3">
      <Mark name={title} />
      <div className="min-w-0 flex-1">
        <h3 className="text-[15px] font-semibold">{title}</h3>
        <div className="text-xs text-muted-foreground">{[preview?.author ?? plugin.author, version, plugin.marketplace].filter(Boolean).join(' · ')}</div>
      </div>
      {preview?.homepage && (
        <a
          href={preview.homepage}
          target="_blank"
          rel="noreferrer"
          className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          {copy.settings.plugins.website}
          <ExternalLink size={12} />
        </a>
      )}
    </div>
  );
}

export function PluginDetail({ p, onBack, onDone }: { p: CatalogPlugin | InstalledPlugin; onBack: () => void; onDone: (state: PluginsState) => void }) {
  const { preview, err, busy, install } = usePreview(p.key, onDone);

  return (
    <div className="grid gap-4">
      <button className="flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={onBack}>
        <ChevronDown size={13} className="rotate-90" />
        {copy.settings.plugins.back}
      </button>
      <DetailHeader plugin={p} preview={preview} />
      <p className="text-[13px]">{preview?.description || p.description}</p>

      {!preview && !err && (
        <div className="animate-pulse rounded-lg border border-dashed px-4 py-8 text-center text-xs text-muted-foreground">
          {copy.settings.plugins.fetching}
        </div>
      )}
      {err && <Alert>{err}</Alert>}

      {preview && (
        <>
          <Contents preview={preview} />
          <Install preview={preview} isBusy={busy} onInstall={() => void install()} />
        </>
      )}
    </div>
  );
}
