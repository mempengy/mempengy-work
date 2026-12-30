import { useSettingsScope, type SettingsScope } from '../state/settings-scope';
import { places } from '../state/library';
import { canLendKeyTo } from '../state/key-sharing';
import { DesktopKeyShare } from './DesktopKeyShare';
import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import type { HelperRole } from '@mempengy/shared/ipc';
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { filterModels, OrchestratorRows, pickRoleModel, RoleHeader, SameAsDesignItem, useOrchestratorView, type OrchestratorView } from './orchestrator-picker';
import { providerLabel, type settings, settingsOpen, settingsTab } from '@/state';
import { Button } from './ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList, CommandSeparator } from './ui/command';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { copy } from '@mempengy/themes/active';
import { findModel, formatModelRef, modelLabel } from '@mempengy/shared/model-ref';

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
  const { providerLabel, selectModelVariant } = useSettingsScope();
  const search = `${providerLabel(model.provider)} ${model.name ?? ''} ${model.id}`;
  if (isPlain || !model.variants?.length) {
    return (
      <CommandItem value={search} onSelect={() => onPickPlain(key)}>
        <div className="min-w-0 flex-1 truncate text-xs">{title}</div>
        {selected && <Check size={13} className="text-primary" />}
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
        <span className="min-w-0 flex-1 truncate text-xs">
          {title}
          <span className="text-muted-foreground"> {activeVariant || copy.model.default}</span>
        </span>
        {selected && <Check size={13} className="text-primary" />}
        <ChevronRight size={12} className={`shrink-0 text-muted-foreground transition-transform ${isExpanded ? 'rotate-90' : ''}`} />
      </CommandItem>
      {isExpanded && (
        <div className="ml-3 border-l border-border/70 py-0.5 pl-2">
          {['', ...model.variants].map((variant) => (
            <CommandItem key={variant || 'default'} value={`${search} ${variant || copy.model.default}`} className="text-[12px]" onSelect={() => pick(variant)}>
              <span className="flex-1">{variant || copy.model.default}</span>
              {activeVariant === variant && <Check size={13} className="text-primary" />}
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
function triggerButton(
  providerLabel: SettingsScope['providerLabel'],
  variant: 'toolbar' | 'field',
  active: Model | undefined,
  label: (model: Model | undefined) => string
) {
  if (variant === 'toolbar') {
    return (
      <Button type="button" variant="ghost" size="sm" className="min-w-0 max-w-52 shrink @max-md:max-w-28">
        <span className="truncate">{label(active)}</span> <ChevronDown size={12} />
      </Button>
    );
  }

  return (
    <Button type="button" variant="outline" className="w-full justify-between font-normal">
      <span className="min-w-0 truncate text-xs">{active ? `${providerLabel(active.provider)} · ${label(active)}` : label(undefined)}</span>
      <ChevronDown size={13} className="shrink-0 text-muted-foreground" />
    </Button>
  );
}

/** What the button says for a single model; `plain` lists show no variant and fall back to the chat's model. */
function modelTriggerLabel(
  appSettings: AppSettings,
  model: Model | undefined,
  { current, plain, emptyLabel }: { current: string; plain: boolean; emptyLabel: string }
) {
  if (!model) {
    if (!plain) {
      return copy.model.choose;
    }

    return current ? modelLabel(appSettings.models, current) : emptyLabel;
  }

  const variant = appSettings.activeVariants?.[formatModelRef(model)] ?? '';
  const title = modelLabel(appSettings.models, formatModelRef(model));

  return model.variants?.length && !plain ? `${title} · ${variant || copy.model.default}` : title;
}

interface PickerOptions {
  helper?: HelperRole;
  onChange?: (value: string | null) => void;
  close: () => void;
  updateSettings: SettingsScope['updateSettings'];
}

/** Saves a plain pick, or hands it to the caller of a controlled list. */
function createPickers({ helper, onChange, close, updateSettings }: PickerOptions) {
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
  /** Shown above the models. */
  header?: ReactNode;
  /** Takes the place of the last entries. */
  footer?: ReactNode;
}

function groupLabel(appSettings: AppSettings, provider: string) {
  const source = appSettings.providers.find((item) => item.id === provider)?.source;
  const label = providerLabel(provider, appSettings);
  if (source === 'server') {
    return `${label} · ${copy.model.managed}`;
  }

  return source === 'byok' ? `${label} · ${copy.model.personal}` : label;
}

function ModelList(props: ModelListProps) {
  const { settings: appSettings, grouped, current, isPlain, expandedModel, onToggle, onPickPlain, onUseChat, onClose, header, footer } = props;

  return (
    <CommandList>
      {appSettings.models.length === 0 && <div className="px-2 py-2 text-xs text-muted-foreground">{copy.model.none}</div>}
      {appSettings.models.length > 0 && <CommandEmpty>{copy.model.noMatch}</CommandEmpty>}
      {header}
      {grouped.map(({ provider, items }) => (
        <CommandGroup key={provider} heading={groupLabel(appSettings, provider)}>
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
      {footer ?? <ConnectItem onClose={onClose} />}
    </CommandList>
  );
}

interface PickerPanelProps {
  settings: AppSettings;
  view: OrchestratorView;
  canOrchestrate: boolean;
  /** The single model in effect, "" when there is none. */
  current: string;
  /** A list of plain models: no variants. */
  isPlain: boolean;
  onPickPlain: (key: string) => void;
  onUseChat: () => void;
  onClose: () => void;
}

/** What the dropdown holds: the search box and the models, or one Orchestrator role's own list. */
function PickerPanel({ settings: appSettings, view, canOrchestrate, current, isPlain, onPickPlain, onUseChat, onClose }: PickerPanelProps) {
  const [expandedModel, setExpandedModel] = useState<string | null>(null);
  const grouped = useMemo(() => groupByProvider(appSettings.models), [appSettings.models]);
  const role = canOrchestrate ? view.role : null;
  // With Orchestrator on no single model is the chosen one.
  const singleModel = canOrchestrate && view.orchestrator.isOn ? '' : current;

  const { placeId } = useSettingsScope();
  const isCloudByok = canLendKeyTo(places.value, placeId);
  let footer: ReactNode = undefined;
  if (role) {
    footer = role === 'design' ? <></> : <SameAsDesignItem view={view} role={role} />;
  } else if (isCloudByok) {
    footer = <DesktopKeyShare onClose={onClose} />;
  }

  return (
    <div ref={view.container}>
      {/* A list of its own for each role, so it starts with an empty search. The search box keeps its own text: handing it one
          makes the list lose its highlight as rows come and go. */}
      <Command key={role ?? 'models'} filter={filterModels}>
        {role && <RoleHeader view={view} role={role} />}
        <CommandInput onValueChange={view.setSearch} placeholder={copy.model.searchPlaceholder} aria-label={copy.model.search} autoFocus />
        <ModelList
          settings={appSettings}
          grouped={grouped}
          current={role ? view.orchestrator[role] : singleModel}
          isPlain={isPlain || !!role}
          expandedModel={expandedModel}
          onToggle={setExpandedModel}
          onPickPlain={role ? (model) => pickRoleModel(view, role, model) : onPickPlain}
          onUseChat={isPlain && current ? onUseChat : undefined}
          onClose={onClose}
          header={canOrchestrate && !role && <OrchestratorRows view={view} settings={appSettings} />}
          footer={footer}
        />
      </Command>
    </div>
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
  emptyLabel = copy.model.sameAsChat,
  canOrchestrate = false,
  popover
}: {
  variant: 'toolbar' | 'field';
  helper?: HelperRole;
  value?: string | null;
  onChange?: (value: string | null) => void;
  emptyLabel?: string;
  /** Offers Orchestrator: only the composer of a Code chat does. */
  canOrchestrate?: boolean;
  popover?: { open: boolean; onOpenChange: (open: boolean) => void };
}) {
  const { settings, providerLabel, updateSettings } = useSettingsScope();
  const currentSettings = settings.value;
  const [isOpen, setIsOpen] = useState(false);
  const { open, onOpenChange: setOpen } = popover ?? { open: isOpen, onOpenChange: setIsOpen };
  const models = useMemo(() => currentSettings?.models ?? [], [currentSettings?.models]);
  const view = useOrchestratorView(currentSettings);
  if (!currentSettings) {
    return null;
  }

  const controlled = onChange !== undefined;
  const plain = Boolean(helper) || controlled;
  // A blank helper or controlled model means "same as the chat model".
  const settingsModel = helper ? currentSettings.helperModels[helper] : currentSettings.activeModel;
  const isOrchestrating = canOrchestrate && view.orchestrator.isOn;
  const current = controlled ? (value ?? '') : settingsModel;
  const active = findModel(models, current);
  const label = (model: typeof active) =>
    isOrchestrating ? copy.model.orchestrator.name : modelTriggerLabel(currentSettings, model, { current, plain, emptyLabel });

  const { pickPlain, clearModel } = createPickers({ helper, onChange, updateSettings, close: () => setOpen(false) });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          view.open(null);
        }
      }}
    >
      <PopoverTrigger asChild>{triggerButton(providerLabel, variant, active, label)}</PopoverTrigger>
      <PopoverContent align={variant === 'field' ? 'end' : 'start'} className={variant === 'field' ? 'min-w-72 w-(--radix-popover-trigger-width)' : 'w-80'}>
        <PickerPanel
          settings={currentSettings}
          view={view}
          canOrchestrate={canOrchestrate}
          current={current}
          isPlain={plain}
          onPickPlain={pickPlain}
          onUseChat={clearModel}
          onClose={() => setOpen(false)}
        />
      </PopoverContent>
    </Popover>
  );
}
