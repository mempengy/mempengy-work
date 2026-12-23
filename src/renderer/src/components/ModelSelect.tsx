import { Check, ChevronDown, ChevronRight } from 'lucide-preact';
import type { HelperRole } from '../../../shared/ipc';
import { useMemo, useState } from 'preact/hooks';
import { providerLabel, selectModelVariant, settings, settingsOpen, settingsTab, updateSettings } from '@/state';
import { Button } from './ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from './ui/command';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { copy } from '../../../themes/active';
import { findModel, formatModelRef, modelLabel } from '../../../shared/model-ref';

type AppSettings = NonNullable<typeof settings.value>;
type Model = AppSettings['models'][number];

function groupByProvider(models: Model[]) {
  const byProvider = new Map<string, Model[]>();
  for (const model of models) {
    const group = byProvider.get(model.provider) ?? [];
    group.push(model);
    byProvider.set(model.provider, group);
  }

  return [...byProvider.entries()].map(([provider, items]) => ({ provider, items }));
}

interface ModelOptionProps {
  model: Model;
  /** What the model is called on screen. */
  title: string;
  current: string | null;
  activeVariants: Record<string, string> | undefined;
  /** Picks the model alone, with no variant. */
  isPlain: boolean;
  isExpanded: boolean;
  onToggle: (key: string | null) => void;
  onPickPlain: (key: string) => void;
  onClose: () => void;
}

/** One model in the list; with variants it opens in place so each can be picked. */
function ModelOption({ model, title, current, activeVariants, isPlain, isExpanded, onToggle, onPickPlain, onClose }: ModelOptionProps) {
  const key = formatModelRef(model);
  const selected = key === current;
  const activeVariant = activeVariants?.[key] ?? '';
  const search = `${providerLabel(model.provider)} ${model.name ?? ''} ${model.id}`;
  if (isPlain || !model.variants?.length) {
    return (
      <CommandItem value={search} onSelect={() => onPickPlain(key)}>
        <div class="min-w-0 flex-1 truncate text-xs">{title}</div>
        {selected && <Check size={13} class="text-primary" />}
      </CommandItem>
    );
  }

  const pick = (variant: string) => {
    void selectModelVariant(key, variant);
    onClose();
  };

  return (
    <div>
      <CommandItem value={search} onSelect={() => onToggle(isExpanded ? null : key)} aria-expanded={isExpanded}>
        <span class="min-w-0 flex-1 truncate text-xs">
          {title}
          <span class="text-muted-foreground"> {activeVariant || copy.model.default}</span>
        </span>
        {selected && <Check size={13} class="text-primary" />}
        <ChevronRight size={12} class={`shrink-0 text-muted-foreground transition-transform ${isExpanded ? 'rotate-90' : ''}`} />
      </CommandItem>
      {isExpanded && (
        <div class="ml-3 border-l border-border/70 py-0.5 pl-2">
          {['', ...model.variants].map((variant) => (
            <CommandItem key={variant || 'default'} value={`${search} ${variant || copy.model.default}`} class="text-[12px]" onSelect={() => pick(variant)}>
              <span class="flex-1">{variant || copy.model.default}</span>
              {activeVariant === variant && <Check size={13} class="text-primary" />}
            </CommandItem>
          ))}
        </div>
      )}
    </div>
  );
}

function ConnectItem({ onClose }: { onClose: () => void }) {
  return (
    <CommandItem
      forceMount
      value={copy.model.connectShort}
      onSelect={() => {
        settingsTab.value = 'providers';
        settingsOpen.value = true;

        return onClose();
      }}
    >
      {copy.model.connect}
    </CommandItem>
  );
}

/** A plain function, not a component: the popover's trigger takes the button itself. */
function triggerButton(variant: 'toolbar' | 'field', active: Model | undefined, label: (model: Model | undefined) => string) {
  if (variant === 'toolbar') {
    return (
      <Button type="button" variant="ghost" size="sm" class="min-w-0 max-w-52 shrink @max-md:max-w-28">
        <span class="truncate">{label(active)}</span> <ChevronDown size={12} />
      </Button>
    );
  }

  return (
    <Button type="button" variant="outline" class="w-full justify-between font-normal">
      <span class="min-w-0 truncate text-xs">{active ? `${providerLabel(active.provider)} · ${label(active)}` : label(undefined)}</span>
      <ChevronDown size={13} class="shrink-0 text-muted-foreground" />
    </Button>
  );
}

interface PickerOptions {
  helper?: HelperRole;
  onChange?: (value: string | null) => void;
  close: () => void;
}

/** Saves a plain pick, or hands it to the caller of a controlled list. */
function createPickers({ helper, onChange, close }: PickerOptions) {
  const pickPlain = (key: string) => {
    if (onChange) {
      onChange(key);
    } else {
      updateSettings(helper ? { helperModels: { [helper]: key } } : { activeModel: key });
    }

    close();
  };

  const clearModel = () => {
    if (onChange) {
      onChange(null);
    } else {
      updateSettings({ helperModels: { [helper!]: '' } });
    }

    close();
  };

  return { pickPlain, clearModel };
}

interface ModelListProps extends Pick<ModelOptionProps, 'current' | 'isPlain' | 'onToggle' | 'onPickPlain' | 'onClose'> {
  settings: AppSettings;
  grouped: ReturnType<typeof groupByProvider>;
  expandedModel: string | null;
  /** Given when the pick can go back to the chat's own model. */
  onUseChat?: () => void;
}

function ModelList(props: ModelListProps) {
  const { settings: appSettings, grouped, current, isPlain, expandedModel, onToggle, onPickPlain, onUseChat, onClose } = props;

  return (
    <CommandList>
      {appSettings.models.length === 0 && <div class="px-2 py-2 text-xs text-muted-foreground">{copy.model.none}</div>}
      {appSettings.models.length > 0 && <CommandEmpty>{copy.model.noMatch}</CommandEmpty>}
      {grouped.map(({ provider, items }) => (
        <CommandGroup key={provider} heading={providerLabel(provider)}>
          {items.map((model) => (
            <ModelOption
              key={formatModelRef(model)}
              model={model}
              title={modelLabel(appSettings.models, formatModelRef(model))}
              current={current}
              activeVariants={appSettings.activeVariants}
              isPlain={isPlain}
              isExpanded={expandedModel === formatModelRef(model)}
              onToggle={onToggle}
              onPickPlain={onPickPlain}
              onClose={onClose}
            />
          ))}
        </CommandGroup>
      ))}
      <CommandSeparator />
      {onUseChat && (
        <CommandItem forceMount value={copy.model.sameAsChatShort} onSelect={onUseChat}>
          {copy.model.useChat}
        </CommandItem>
      )}
      <ConnectItem onClose={onClose} />
    </CommandList>
  );
}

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
  const currentSettings = settings.value;
  const [open, setOpen] = useState(false);
  const [expandedModel, setExpandedModel] = useState<string | null>(null);
  const models = useMemo(() => currentSettings?.models ?? [], [currentSettings?.models]);
  const grouped = useMemo(() => groupByProvider(models), [models]);
  if (!currentSettings) {
    return null;
  }

  const controlled = onChange !== undefined;
  const plain = Boolean(helper) || controlled;
  // A blank helper or controlled model means "same as the chat model".
  const settingsModel = helper ? currentSettings.helperModels[helper] : currentSettings.activeModel;
  const current = controlled ? (value ?? '') : settingsModel;
  const active = findModel(models, current);
  const label = (model: typeof active) => {
    if (!model) {
      if (!plain) {
        return copy.model.choose;
      }

      return current ? modelLabel(models, current) : emptyLabel;
    }

    const variant = currentSettings.activeVariants?.[formatModelRef(model)] ?? '';

    const title = modelLabel(models, formatModelRef(model));

    return model.variants?.length && !plain ? `${title} · ${variant || copy.model.default}` : title;
  };

  const { pickPlain, clearModel } = createPickers({ helper, onChange, close: () => setOpen(false) });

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
      <PopoverTrigger asChild>{triggerButton(variant, active, label)}</PopoverTrigger>
      <PopoverContent align={variant === 'field' ? 'end' : 'start'} class={variant === 'field' ? 'min-w-72 w-(--radix-popover-trigger-width)' : 'w-80'}>
        <Command>
          <CommandInput placeholder={copy.model.searchPlaceholder} aria-label={copy.model.search} autoFocus />
          <ModelList
            settings={currentSettings}
            grouped={grouped}
            current={current}
            isPlain={plain}
            expandedModel={expandedModel}
            onToggle={setExpandedModel}
            onPickPlain={pickPlain}
            onUseChat={plain && current ? clearModel : undefined}
            onClose={() => setOpen(false)}
          />
        </Command>
      </PopoverContent>
    </Popover>
  );
}
