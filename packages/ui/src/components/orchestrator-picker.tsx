import { ArrowLeft, Check, ChevronRight, Workflow } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { defaultFilter } from 'cmdk';
import { updateSettings } from '@/state';
import { Badge } from './ui/badge';
import { CommandGroup, CommandItem, CommandSeparator } from './ui/command';
import { copy } from '@mempengy/themes/active';
import { modelLabel } from '@mempengy/shared/model-ref';
import { ORCHESTRATOR_OFF, ORCHESTRATOR_ROLES, type Orchestrator, type OrchestratorRole, type PublicSettings } from '@mempengy/shared/ipc/settings';

/** Whether the search is part of Orchestrator's name, which is when its rows stay. */
const matchesName = (search: string) => copy.model.orchestrator.name.toLowerCase().includes(search.trim().toLowerCase());

/**
 * The list's filter. Orchestrator's rows go by their name alone; everything else as usual. Filtering them, rather than taking them
 * away, keeps the highlight on the best match.
 */
export function filterModels(value: string, search: string, keywords?: string[]) {
  if (value.startsWith(copy.model.orchestrator.name)) {
    return matchesName(search) ? 1 : 0;
  }

  return defaultFilter(value, search, keywords);
}

/** What the picker is showing: the model list, or one role's own list. */
export interface OrchestratorView {
  orchestrator: Orchestrator;
  role: OrchestratorRole | null;
  search: string;
  setSearch: (search: string) => void;
  /** Goes to a role's list, or with null back to the main one, with an empty search. */
  open: (role: OrchestratorRole | null) => void;
  /** Wraps the search box, which is focused when the list behind it changes. */
  container: { current: HTMLDivElement | null };
}

export function useOrchestratorView(settings: PublicSettings | null | undefined): OrchestratorView {
  const [role, setRole] = useState<OrchestratorRole | null>(null);
  const [search, setSearch] = useState('');
  const container = useRef<HTMLDivElement>(null);

  const open = (next: OrchestratorRole | null) => {
    setRole(next);
    setSearch('');
  };

  useEffect(() => {
    container.current?.querySelector('input')?.focus();
  }, [role]);

  return { orchestrator: settings?.orchestrator ?? ORCHESTRATOR_OFF, role, search, setSearch, open, container };
}

const roleModel = (settings: PublicSettings, model: string) => (model ? modelLabel(settings.models, model) : copy.model.orchestrator.sameAsDesign);

/** The Orchestrator row above the model list and, while it is on, a row for each role. */
export function OrchestratorRows({ view, settings }: { view: OrchestratorView; settings: PublicSettings }) {
  const { orchestrator, search, open } = view;
  const text = copy.model.orchestrator;
  if (settings.models.length === 0 && !orchestrator.isOn) {
    return null;
  }

  return (
    <>
      <CommandGroup>
        <CommandItem value={text.name} onSelect={() => void updateSettings({ orchestrator: { isOn: true } })}>
          <Workflow size={14} className="shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5 text-xs font-medium">
              {text.name}
              <Badge>{text.tag}</Badge>
            </span>
            <span className="block text-[11px] text-muted-foreground">{text.about}</span>
          </span>
          {orchestrator.isOn && <Check size={13} className="text-primary" />}
        </CommandItem>
        {orchestrator.isOn &&
          ORCHESTRATOR_ROLES.map((role) => (
            <CommandItem key={role} value={`${text.name} ${role}`} className="pl-7" onSelect={() => open(role)}>
              <span className="min-w-0 flex-1">
                <span className="block text-xs">{text.roles[role].name}</span>
                <span className="block text-[11px] text-muted-foreground">{text.roles[role].does}</span>
              </span>
              <span className={`max-w-32 truncate text-[11px] ${orchestrator[role] ? '' : 'text-muted-foreground'}`}>
                {roleModel(settings, orchestrator[role])}
              </span>
              <ChevronRight size={12} className="shrink-0 text-muted-foreground" />
            </CommandItem>
          ))}
      </CommandGroup>
      {/* Until Build has a model of its own, there is no one to hand the edits to. */}
      {orchestrator.isOn && matchesName(search) && (!orchestrator.build || orchestrator.build === orchestrator.design) && (
        <p className="px-2 py-1 text-[11px] text-muted-foreground">{text.pickBuild}</p>
      )}
      {settings.models.length > 0 && <CommandSeparator />}
    </>
  );
}

/** The top of a role's list: the way back, what is being chosen and a line of advice. */
export function RoleHeader({ view, role }: { view: OrchestratorView; role: OrchestratorRole }) {
  const text = copy.model.orchestrator;

  return (
    <div className="px-1 pb-1.5">
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label={text.back}
          className="grid size-6 place-items-center rounded-md text-muted-foreground hover:bg-accent"
          // The list takes Enter for its highlighted row unless the key stops here.
          onKeyDown={(e) => e.key === 'Enter' && e.stopPropagation()}
          onClick={() => view.open(null)}
        >
          <ArrowLeft size={13} />
        </button>
        <span className="text-xs font-medium">{text.roles[role].title}</span>
      </div>
      <p className="px-1 pt-0.5 text-[11px] text-muted-foreground">{text.roles[role].advice}</p>
    </div>
  );
}

/** The last entry of the Build and Explore lists. */
export function SameAsDesignItem({ view, role }: { view: OrchestratorView; role: OrchestratorRole }) {
  return (
    <CommandItem forceMount value={copy.model.orchestrator.sameAsDesign} onSelect={() => pickRoleModel(view, role, '')}>
      <span className="flex-1">{copy.model.orchestrator.sameAsDesign}</span>
      {!view.orchestrator[role] && <Check size={13} className="text-primary" />}
    </CommandItem>
  );
}

export function pickRoleModel(view: OrchestratorView, role: OrchestratorRole, model: string) {
  void updateSettings({ orchestrator: { [role]: model } });
  view.open(null);
}
