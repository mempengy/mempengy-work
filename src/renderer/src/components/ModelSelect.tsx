import { Check, ChevronDown, ChevronRight } from 'lucide-preact';
import type { HelperRole } from '../../../shared/ipc';
import { useMemo, useState } from 'preact/hooks';
import { providerLabel, selectModelVariant, settings, settingsOpen, settingsTab, updateSettings } from '@/state';
import { Button } from './ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from './ui/command';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { copy } from '../../../themes/active';
import { findModel, formatModelRef } from '../../../shared/model-ref';

/**
 * Searchable model dropdown shared by the chat composer, Settings → Models, and Settings → Experts. Models with variants expand inline so each choice is directly clickable.
 * With `helper` or controlled `value`/`onChange`, it picks a plain model (default setting, no variant) and offers an entry to go back to the chat's own model.
 */
export function ModelSelect({
  variant,
  helper,
  value,
  onChange,
  emptyLabel = copy.model.sameAsChat
}: {
  variant: 'toolbar' | 'field';
  helper?: HelperRole;
  value?: string | null;
  onChange?: (value: string | null) => void;
  emptyLabel?: string;
}) {
  const s = settings.value;
  const [open, setOpen] = useState(false);
  const [expandedModel, setExpandedModel] = useState<string | null>(null);
  const models = s?.models ?? [];
  const grouped = useMemo(() => {
    const byProvider = new Map<string, typeof models>();
    for (const m of models) {
      const arr = byProvider.get(m.provider) ?? [];
      arr.push(m);
      byProvider.set(m.provider, arr);
    }

    return [...byProvider.entries()].map(([provider, items]) => ({ provider, items }));
  }, [models]);
  if (!s) {
    return null;
  }

  const controlled = onChange !== undefined;
  const plain = Boolean(helper) || controlled;
  // A blank helper or controlled model means "same as the chat model".
  const current = controlled ? (value ?? '') : helper ? s.helperModels[helper] : s.activeModel;
  const active = findModel(models, current);
  const label = (m: typeof active) => {
    if (!m) {
      return plain ? current || emptyLabel : copy.model.choose;
    }

    const v = s.activeVariants?.[formatModelRef(m)] ?? '';

    return m.variants?.length && !plain ? `${m.id} · ${v || copy.model.default}` : m.id;
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setExpandedModel(null);
        }
      }}
    >
      <PopoverTrigger asChild>
        {variant === 'toolbar' ? (
          <Button type="button" variant="ghost" size="sm" class="min-w-0 max-w-52 shrink @max-md:max-w-28">
            <span class="truncate">{label(active)}</span> <ChevronDown size={12} />
          </Button>
        ) : (
          <Button type="button" variant="outline" class="w-full justify-between font-normal">
            <span class="min-w-0 truncate text-xs">{active ? `${providerLabel(active.provider)} · ${label(active)}` : label(undefined)}</span>
            <ChevronDown size={13} class="shrink-0 text-muted-foreground" />
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align={variant === 'field' ? 'end' : 'start'} class={variant === 'field' ? 'min-w-72 w-(--radix-popover-trigger-width)' : 'w-80'}>
        <Command>
          <CommandInput placeholder={copy.model.searchPlaceholder} aria-label={copy.model.search} autoFocus />
          <CommandList>
            {s.models.length === 0 && <div class="px-2 py-2 text-xs text-muted-foreground">{copy.model.none}</div>}
            {s.models.length > 0 && <CommandEmpty>{copy.model.noMatch}</CommandEmpty>}
            {grouped.map(({ provider: p, items }) => (
              <CommandGroup key={p} heading={providerLabel(p)}>
                {items.map((m) => {
                  const key = formatModelRef(m);
                  const selected = key === current;
                  const v = s.activeVariants?.[key] ?? '';
                  const search = `${providerLabel(p)} ${m.id}`;
                  if (plain || !m.variants?.length) {
                    return (
                      <CommandItem
                        key={key}
                        value={search}
                        onSelect={() => {
                          if (onChange) {
                            onChange(key);
                          } else {
                            updateSettings(helper ? { helperModels: { [helper]: key } } : { activeModel: key });
                          }

                          setOpen(false);
                        }}
                      >
                        <div class="min-w-0 flex-1 truncate text-xs">{m.id}</div>
                        {selected && <Check size={13} class="text-primary" />}
                      </CommandItem>
                    );
                  }

                  const pick = (variant: string) => {
                    void selectModelVariant(key, variant);
                    setOpen(false);
                  };

                  const expanded = expandedModel === key;

                  return (
                    <div key={key}>
                      <CommandItem value={search} onSelect={() => setExpandedModel(expanded ? null : key)} aria-expanded={expanded}>
                        <span class="min-w-0 flex-1 truncate text-xs">
                          {m.id}
                          <span class="text-muted-foreground"> {v || copy.model.default}</span>
                        </span>
                        {selected && <Check size={13} class="text-primary" />}
                        <ChevronRight size={12} class={`shrink-0 text-muted-foreground transition-transform ${expanded ? 'rotate-90' : ''}`} />
                      </CommandItem>
                      {expanded && (
                        <div class="ml-3 border-l border-border/70 py-0.5 pl-2">
                          {['', ...m.variants].map((x) => (
                            <CommandItem key={x || 'default'} value={`${search} ${x || copy.model.default}`} class="text-[12px]" onSelect={() => pick(x)}>
                              <span class="flex-1">{x || copy.model.default}</span>
                              {v === x && <Check size={13} class="text-primary" />}
                            </CommandItem>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </CommandGroup>
            ))}
            <CommandSeparator />
            {plain && current && (
              <CommandItem
                forceMount
                value={copy.model.sameAsChatShort}
                onSelect={() => {
                  if (onChange) {
                    onChange(null);
                  } else {
                    updateSettings({ helperModels: { [helper!]: '' } });
                  }

                  setOpen(false);
                }}
              >
                {copy.model.useChat}
              </CommandItem>
            )}
            <CommandItem
              forceMount
              value={copy.model.connectShort}
              onSelect={() => {
                settingsTab.value = 'providers';
                settingsOpen.value = true;

                return setOpen(false);
              }}
            >
              {copy.model.connect}
            </CommandItem>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
