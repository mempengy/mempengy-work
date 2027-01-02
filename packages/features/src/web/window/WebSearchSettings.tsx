import { useEffect, useMemo, useState } from 'react';
import { cn, contribClient, useSettingsScope, Dot, notice } from '@mempengy/feature-api/renderer';
import { copy as sharedCopy, errorMessage } from '@mempengy/shared/feature-api/shared';
import { Button } from '@mempengy/ui/components/ui/button';
import { Input } from '@mempengy/ui/components/ui/input';
import { SEARCH_PROVIDERS, type SearchProviderId, type SearchProviderInfo, type SearchSettingsView } from '@mempengy/shared/features/web/common/providers';
import { copy } from '@mempengy/shared/features/web/copy';
import { webContract } from '@mempengy/shared/features/web/shared';

interface SearchKeyFieldsProps {
  provider: SearchProviderInfo;
  isSaved: boolean;
  draft: string;
  onDraft: (draft: string) => void;
  isBusy: boolean;
  onSave: () => void;
  onClear: () => void;
}

function SearchKeyFields({ provider, isSaved, draft, onDraft, isBusy, onSave, onClear }: SearchKeyFieldsProps) {
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Dot on={isSaved} />
        <span>{isSaved ? copy.settings.keySaved : copy.settings.noKey}</span>
        {isSaved && (
          <Button size="sm" variant="ghost" className="ml-auto h-6 px-2 text-xs" onClick={onClear}>
            {copy.settings.removeKey}
          </Button>
        )}
      </div>
      <div className="flex gap-2">
        <Input
          className="h-8 text-xs"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={copy.settings.keyHint(provider.hint)}
          value={draft}
          onChange={(e) => onDraft((e.target as HTMLInputElement).value)}
          onKeyDown={(e) => e.key === 'Enter' && onSave()}
        />
        <Button size="sm" disabled={!draft.trim() || isBusy} onClick={onSave}>
          {isSaved ? copy.settings.replace : sharedCopy.common.save}
        </Button>
      </div>
    </div>
  );
}

function SearchUrlFields({ hint, draft, onDraft, onSave }: { hint: string; draft: string; onDraft: (draft: string) => void; onSave: () => void }) {
  return (
    <div className="flex gap-2">
      <Input
        className="h-8 text-xs"
        type="url"
        spellCheck={false}
        placeholder={hint}
        value={draft}
        onChange={(e) => onDraft((e.target as HTMLInputElement).value)}
        onBlur={onSave}
        onKeyDown={(e) => e.key === 'Enter' && onSave()}
      />
      <Button size="sm" variant="outline" onClick={onSave}>
        {copy.settings.saveUrl}
      </Button>
    </div>
  );
}

/** The Web search page in Settings: which service web_search asks, and its key or address. */
export function WebSearchSettings() {
  const { placeId, personaName } = useSettingsScope();
  const webClient = useMemo(() => contribClient(webContract, placeId), [placeId]);
  const [current, setCurrent] = useState<SearchSettingsView | null>(null);
  const [keyDraft, setKeyDraft] = useState('');
  const [urlDraft, setUrlDraft] = useState('');
  const [isBusy, setBusy] = useState(false);
  useEffect(() => {
    void webClient.settings().then(setCurrent);
  }, [webClient]);
  useEffect(() => setUrlDraft(current?.searxngUrl ?? ''), [current?.searxngUrl]);
  if (!current) {
    return <div className="py-6 text-center text-xs text-muted-foreground">{sharedCopy.common.loading}</div>;
  }

  const chosen = SEARCH_PROVIDERS.find((provider) => provider.id === current.provider) ?? SEARCH_PROVIDERS[0];
  const select = (provider: SearchProviderId) => void webClient.setSearch({ provider }).then(setCurrent);
  const saveKey = async () => {
    if (!keyDraft.trim() || isBusy) {
      return;
    }

    setBusy(true);
    try {
      setCurrent(await webClient.setKey(chosen.id, keyDraft));
      setKeyDraft('');
      notice.value = null;
    } catch (e) {
      notice.value = errorMessage(e);
    } finally {
      setBusy(false);
    }
  };

  const clearKey = async () => {
    setCurrent(await webClient.clearKey(chosen.id));
  };

  const saveUrl = async () => {
    setCurrent(await webClient.setSearch({ searxngUrl: urlDraft }));
  };

  return (
    <section>
      <p className="text-xs text-muted-foreground">{copy.settings.detail(personaName())}</p>
      <div className="mt-3 space-y-3 rounded-lg border bg-card p-3.5">
        <div className="flex flex-wrap gap-1.5">
          {SEARCH_PROVIDERS.map((provider) => (
            <button
              key={provider.id}
              className={cn(
                'h-7 rounded-md border px-2.5 text-xs transition-colors',
                chosen.id === provider.id ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-accent'
              )}
              aria-pressed={chosen.id === provider.id}
              onClick={() => select(provider.id)}
            >
              {provider.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">{chosen.docs}</p>
        {chosen.needsKey && (
          <SearchKeyFields
            provider={chosen}
            isSaved={!!current.keys[chosen.id]}
            draft={keyDraft}
            onDraft={setKeyDraft}
            isBusy={isBusy}
            onSave={() => void saveKey()}
            onClear={() => void clearKey()}
          />
        )}
        {chosen.needsUrl && <SearchUrlFields hint={chosen.hint} draft={urlDraft} onDraft={setUrlDraft} onSave={() => void saveUrl()} />}
      </div>
    </section>
  );
}
