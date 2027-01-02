import { useEffect, useMemo, useState } from 'react';
import { Plus, Search, UserPlus } from 'lucide-react';
import { PRESET_HATS, type Hat } from '@mempengy/shared/features/huddle/common/hats';
import { copy, type HatInput } from '@mempengy/shared/feature-api/shared';
import { colorOf, ipcErrorMessage, MemberAvatar, notice, contribClient, useSettingsScope } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { Input } from '@mempengy/ui/components/ui/input';
import { HatEditor, HatView, NEW_LOOK, useModelName } from './HatEditor';
import { huddleContract } from '@mempengy/shared/features/huddle/common/ipc';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';

const blank = (): HatInput => ({ name: '', color: 2, short: '', prompt: '', avatar: { headwear: 'none', outfit: 'none' }, model: null });

const toInput = (hat: Hat): HatInput => ({
  id: hat.id,
  name: hat.name,
  initials: hat.initials,
  color: hat.color,
  short: hat.short,
  prompt: hat.prompt,
  avatar: hat.avatar ?? NEW_LOOK,
  model: hat.model ?? null
});

/** The experts, and saving and deleting one. `onDone` closes the editor. */
function useHats(onDone: () => void) {
  const { placeId } = useSettingsScope();
  const huddleClient = useMemo(() => contribClient(huddleContract, placeId), [placeId]);
  const [list, setList] = useState<Hat[]>([]);
  const [busy, setBusy] = useState(false);
  // A reply that is not a list shows the presets alone, so the page always renders.
  const load = () =>
    void huddleClient.listHats().then(
      (listed) => setList(Array.isArray(listed) ? listed : PRESET_HATS),
      (e) => (notice.value = ipcErrorMessage(e))
    );
  useEffect(load, [huddleClient]);

  const save = async (hat: HatInput) => {
    setBusy(true);
    try {
      const saved = await huddleClient.saveHat(hat);
      onDone();
      load();
      notice.value = huddleCopy.hats.saved(saved.name);
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await huddleClient.removeHat(id);
      onDone();
      load();
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  return { list, busy, save, remove };
}

/** The experts: a gallery of cards (presets are read only, the user's own can be edited), and a page for the one picked. */
export function Hats({ header }: { header?: React.ReactNode }) {
  const modelName = useModelName();
  const [editing, setEditing] = useState<HatInput | null>(null);
  const [viewing, setViewing] = useState<Hat | null>(null);
  const [query, setQuery] = useState('');
  const { list, busy, save, remove } = useHats(() => setEditing(null));
  const presetIds = new Set(PRESET_HATS.map((hat) => hat.id));
  const needle = query.trim().toLowerCase();
  const match = (hat: Hat) => !needle || `${hat.name} ${hat.short}`.toLowerCase().includes(needle);
  const presets = list.filter((hat) => presetIds.has(hat.id) && match(hat));
  const custom = list.filter((hat) => !presetIds.has(hat.id) && match(hat));
  const open = (hat: Hat) => (presetIds.has(hat.id) ? setViewing(hat) : setEditing(toInput(hat)));
  const duplicate = (hat: Hat) => {
    const { id: _id, initials: _initials, ...rest } = toInput(hat);
    setViewing(null);
    setEditing({ ...rest, name: huddleCopy.hats.copyName(hat.name) });
  };

  const back = () => {
    setEditing(null);

    return setViewing(null);
  };

  if (viewing) {
    return <HatView hat={viewing} onBack={back} onDuplicate={duplicate} />;
  }

  if (editing) {
    return <HatEditor editing={editing} busy={busy} onChange={setEditing} onSave={() => void save(editing)} onRemove={(id) => void remove(id)} onBack={back} />;
  }

  const nothing = !presets.length && !custom.length;

  return (
    <div className="space-y-9">
      {header && (
        <Section title={huddleCopy.limits.title} note={huddleCopy.limits.detail}>
          {header}
        </Section>
      )}
      <Section
        title={huddleCopy.hats.experts}
        note={huddleCopy.hats.expertsDetail}
        action={
          <Button size="sm" onClick={() => setEditing({ ...blank() })}>
            <Plus size={14} />
            {huddleCopy.hats.new}
          </Button>
        }
      >
        <div className="relative">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" placeholder={huddleCopy.hats.search} value={query} onChange={(e) => setQuery((e.currentTarget as HTMLInputElement).value)} />
        </div>
        {!needle && custom.length === 0 && <NoExperts onCreate={() => setEditing(blank())} />}
        {custom.length > 0 && (
          <Group title={huddleCopy.hats.yours} count={custom.length}>
            {custom.map((hat) => (
              <ExpertCard key={hat.id} h={hat} model={modelName(hat.model)} onOpen={() => open(hat)} />
            ))}
          </Group>
        )}
        {presets.length > 0 && (
          <Group title={huddleCopy.hats.presets} count={presets.length}>
            {presets.map((hat) => (
              <ExpertCard key={hat.id} h={hat} preset model={modelName(hat.model)} onOpen={() => open(hat)} />
            ))}
          </Group>
        )}
        {nothing && <p className="mt-6 text-sm text-muted-foreground">{huddleCopy.hats.noMatch(query)}</p>}
      </Section>
    </div>
  );
}

/** Shown until the user has made an expert of their own. */
function NoExperts({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="mt-5 flex items-center gap-3 rounded-xl border border-dashed px-4 py-4">
      <UserPlus size={22} className="shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium">{huddleCopy.hats.emptyTitle}</div>
        <div className="text-[13px] text-muted-foreground">{huddleCopy.hats.emptyDetail}</div>
      </div>
      <Button variant="outline" size="sm" onClick={onCreate}>
        {copy.common.create}
      </Button>
    </div>
  );
}

/** A titled block of the page: what it is, one line on why, and its main action on the right. */
function Section({ title, note, action, children }: { title: string; note?: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-3.5 flex items-end gap-3 border-b pb-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold">{title}</h3>
          {note && <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{note}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

const Group = ({ title, count, children }: { title: string; count: number; children: React.ReactNode }) => (
  <div className="mt-5">
    <div className="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
      {title}
      <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{count}</span>
    </div>
    <Grid>{children}</Grid>
  </div>
);

const Grid = ({ children }: { children: React.ReactNode }) => (
  <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(180px,1fr))]">{children}</div>
);

function ExpertCard({ h, preset = false, model, onOpen }: { h: Hat; preset?: boolean; model: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex flex-col gap-2.5 rounded-xl border bg-card p-3.5 text-left transition-colors hover:border-foreground/25"
    >
      <span className="flex items-start justify-between">
        <MemberAvatar initials={h.initials} color={colorOf(h.color)} size={40} avatar={h.avatar} />
        {preset && <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{huddleCopy.hats.preset}</span>}
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium">{h.name}</span>
        <span className="mt-0.5 line-clamp-2 block text-[13px] leading-snug text-muted-foreground">{h.short}</span>
      </span>
      <span className="mt-auto truncate text-xs text-muted-foreground/80">{model}</span>
    </button>
  );
}
