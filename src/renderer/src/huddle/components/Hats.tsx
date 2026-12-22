import { useEffect, useState } from 'preact/hooks';
import { ArrowLeft, Copy, Lock, Plus, Search, UserPlus } from 'lucide-preact';
import { PRESET_HATS, type Hat } from '../../../../shared/huddle/hats';
import type { HatInput } from '../../../../shared/ipc';
import { settings, notice } from '@/state';
import { ipcErrorMessage } from '@/lib/errors';
import { cn } from '@/lib/utils';
import { api } from '@/api';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { Select } from '../../components/ui/select';
import { ModelSelect } from '../../components/ModelSelect';
import { HAT_COLORS, colorOf } from '../hat-colors';
import { Avatar } from '../../../../themes/active-visuals';
import { HEADWEAR_IDS, OUTFIT_IDS } from '../../../../themes/avatar-ids';
import { MemberAvatar } from './MemberAvatar';
import { copy } from '../../../../themes/active';
import { findModel } from '../../../../shared/model-ref';

const blank = (): HatInput => ({ name: '', color: 2, short: '', prompt: '', avatar: { headwear: 'none', outfit: 'none' }, model: null });

const NEW_LOOK = { headwear: 'none', outfit: 'none' };

/** The experts: a gallery of cards (presets are read only, the user's own can be edited), and a page for the one picked. */
export function Hats({ header }: { header?: preact.ComponentChildren }) {
  const [list, setList] = useState<Hat[]>([]);
  const [editing, setEditing] = useState<HatInput | null>(null);
  const [viewing, setViewing] = useState<Hat | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  // A reply that is not a list shows the presets alone, so the page always renders.
  const load = () =>
    void api.hats.list().then(
      (l) => setList(Array.isArray(l) ? l : PRESET_HATS),
      (e) => (notice.value = ipcErrorMessage(e))
    );
  useEffect(load, []);
  const presetIds = new Set(PRESET_HATS.map((h) => h.id));
  const q = query.trim().toLowerCase();
  const match = (h: Hat) => !q || `${h.name} ${h.short}`.toLowerCase().includes(q);
  const presets = list.filter((h) => presetIds.has(h.id) && match(h));
  const custom = list.filter((h) => !presetIds.has(h.id) && match(h));
  const toInput = (h: Hat): HatInput => ({
    id: h.id,
    name: h.name,
    initials: h.initials,
    color: h.color,
    short: h.short,
    prompt: h.prompt,
    avatar: h.avatar ?? NEW_LOOK,
    model: h.model ?? null
  });
  const open = (h: Hat) => (presetIds.has(h.id) ? setViewing(h) : setEditing(toInput(h)));
  const duplicate = (h: Hat) => {
    const { id: _id, initials: _initials, ...rest } = toInput(h);
    setViewing(null);
    setEditing({ ...rest, name: copy.huddle.hats.copyName(h.name) });
  };

  const back = () => {
    setEditing(null);

    return setViewing(null);
  };

  const save = async () => {
    if (!editing) {
      return;
    }

    setBusy(true);
    try {
      const saved = await api.hats.save(editing);
      setEditing(null);
      load();
      notice.value = copy.huddle.hats.saved(saved.name);
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await api.hats.remove(id);
      setEditing(null);
      load();
    } catch (e) {
      notice.value = ipcErrorMessage(e);
    }
  };

  const models = settings.value?.models ?? [];
  const modelName = (m?: string | null) => (m ? (findModel(models, m)?.id ?? m) : copy.huddle.hats.chatModel);

  if (viewing) {
    const h = viewing;
    const look = h.avatar ?? NEW_LOOK;

    return (
      <div>
        <BackBar onBack={back}>
          <Button variant="outline" size="sm" onClick={() => duplicate(h)}>
            <Copy size={14} />
            {copy.huddle.hats.duplicate}
          </Button>
        </BackBar>
        <div class="grid gap-7 pt-5 md:grid-cols-[1fr_220px]">
          <div class="min-w-0">
            <div class="flex items-center gap-3.5">
              <MemberAvatar initials={h.initials} color={colorOf(h.color)} size={56} avatar={h.avatar} />
              <div class="min-w-0">
                <div class="font-serif text-2xl leading-tight">{h.name}</div>
                <div class="mt-0.5 text-[13px] text-muted-foreground">{h.short}</div>
              </div>
            </div>
            <Label>{copy.huddle.hats.instructions}</Label>
            <div class="rounded-[10px] border bg-muted/50 px-3.5 py-3 text-[13px] leading-relaxed text-muted-foreground">{h.prompt}</div>
            <p class="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground/80">
              <Lock size={12} />
              {copy.huddle.hats.presetNote}
            </p>
          </div>
          <div class="space-y-4 text-sm">
            <div>
              <Label first>{copy.huddle.hats.model}</Label>
              <div class="rounded-md border px-3 py-2">{modelName(h.model)}</div>
            </div>
            <div>
              <Label first>{copy.huddle.hats.look}</Label>
              <div class="rounded-md border px-3 py-2 text-[13px] leading-relaxed text-muted-foreground">
                {copy.huddle.hats.headwearIs(look.headwear)}
                <br />
                {copy.huddle.hats.outfitIs(look.outfit)}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (editing) {
    const avatar = editing.avatar ?? NEW_LOOK;

    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();

          return void save();
        }}
      >
        <BackBar onBack={back} />
        <div class="grid gap-7 pt-5 md:grid-cols-[1fr_220px]">
          <div class="min-w-0 space-y-4">
            <div class="flex items-center gap-4">
              <Avatar color={colorOf(editing.color)} headwear={avatar.headwear} outfit={avatar.outfit} size={72} />
              <div class="min-w-0">
                <div class="font-serif text-2xl leading-tight">{editing.name || copy.huddle.hats.newExpertTitle}</div>
                <div class="mt-0.5 text-[13px] text-muted-foreground">{editing.short || copy.huddle.hats.addRole}</div>
              </div>
            </div>
            <label class="block text-sm">
              <span class="mb-1 block text-muted-foreground">{copy.common.name}</span>
              <Input value={editing.name} onInput={(e) => setEditing({ ...editing, name: (e.currentTarget as HTMLInputElement).value })} />
            </label>
            <label class="block text-sm">
              <span class="mb-1 block text-muted-foreground">{copy.huddle.hats.role}</span>
              <Input value={editing.short} onInput={(e) => setEditing({ ...editing, short: (e.currentTarget as HTMLInputElement).value })} />
            </label>
            <label class="block text-sm">
              <span class="mb-1 block text-muted-foreground">{copy.huddle.hats.instructionsHint}</span>
              <Textarea rows={8} value={editing.prompt} onInput={(e) => setEditing({ ...editing, prompt: (e.currentTarget as HTMLTextAreaElement).value })} />
            </label>
          </div>
          <div class="space-y-4 text-sm">
            <div>
              <span class="mb-1 block text-muted-foreground">{copy.huddle.hats.model}</span>
              <ModelSelect
                variant="field"
                value={editing.model}
                onChange={(model) => setEditing({ ...editing, model })}
                emptyLabel={copy.huddle.hats.theChatModel}
              />
            </div>
            <div>
              <span class="mb-1 block text-muted-foreground">{copy.huddle.hats.colour}</span>
              <div class="flex flex-wrap gap-1.5">
                {HAT_COLORS.slice(1).map((c, i) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={copy.huddle.hats.colourN(i + 2)}
                    aria-pressed={editing.color === i + 2}
                    class={cn('size-6 rounded-full border-2', editing.color === i + 2 ? 'border-foreground' : 'border-transparent')}
                    style={{ background: c }}
                    onClick={() => setEditing({ ...editing, color: i + 2 })}
                  />
                ))}
              </div>
            </div>
            <label class="block">
              <span class="mb-1 block text-muted-foreground">{copy.huddle.hats.headwear}</span>
              <Select
                value={avatar.headwear}
                onChange={(e) => setEditing({ ...editing, avatar: { ...avatar, headwear: (e.currentTarget as HTMLSelectElement).value } })}
              >
                {HEADWEAR_IDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </Select>
            </label>
            <label class="block">
              <span class="mb-1 block text-muted-foreground">{copy.huddle.hats.outfit}</span>
              <Select
                value={avatar.outfit}
                onChange={(e) => setEditing({ ...editing, avatar: { ...avatar, outfit: (e.currentTarget as HTMLSelectElement).value } })}
              >
                {OUTFIT_IDS.map((k) => (
                  <option key={k} value={k}>
                    {k}
                  </option>
                ))}
              </Select>
            </label>
          </div>
        </div>
        <div class="mt-6 flex items-center gap-2 border-t pt-4">
          {editing.id && (
            <Button variant="ghost" type="button" onClick={() => void remove(editing.id!)}>
              {copy.common.deleteAction}
            </Button>
          )}
          <Button variant="ghost" type="button" class="ml-auto" onClick={back}>
            {copy.common.cancel}
          </Button>
          <Button type="submit" disabled={busy}>
            {copy.huddle.hats.save}
          </Button>
        </div>
      </form>
    );
  }

  const nothing = !presets.length && !custom.length;

  return (
    <div class="space-y-9">
      {header && (
        <Section title={copy.huddle.limits.title} note={copy.huddle.limits.detail}>
          {header}
        </Section>
      )}
      <Section
        title={copy.huddle.hats.experts}
        note={copy.huddle.hats.expertsDetail}
        action={
          <Button size="sm" onClick={() => setEditing({ ...blank() })}>
            <Plus size={14} />
            {copy.huddle.hats.new}
          </Button>
        }
      >
        <div class="relative">
          <Search size={15} class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input class="pl-9" placeholder={copy.huddle.hats.search} value={query} onInput={(e) => setQuery((e.currentTarget as HTMLInputElement).value)} />
        </div>
        {!q && custom.length === 0 && (
          <div class="mt-5 flex items-center gap-3 rounded-xl border border-dashed px-4 py-4">
            <UserPlus size={22} class="shrink-0 text-muted-foreground" />
            <div class="min-w-0 flex-1">
              <div class="text-sm font-medium">{copy.huddle.hats.emptyTitle}</div>
              <div class="text-[13px] text-muted-foreground">{copy.huddle.hats.emptyDetail}</div>
            </div>
            <Button variant="outline" size="sm" onClick={() => setEditing(blank())}>
              {copy.common.create}
            </Button>
          </div>
        )}
        {custom.length > 0 && (
          <Group title={copy.huddle.hats.yours} count={custom.length}>
            {custom.map((h) => (
              <ExpertCard key={h.id} h={h} model={modelName(h.model)} onOpen={() => open(h)} />
            ))}
          </Group>
        )}
        {presets.length > 0 && (
          <Group title={copy.huddle.hats.presets} count={presets.length}>
            {presets.map((h) => (
              <ExpertCard key={h.id} h={h} preset model={modelName(h.model)} onOpen={() => open(h)} />
            ))}
          </Group>
        )}
        {nothing && <p class="mt-6 text-sm text-muted-foreground">{copy.huddle.hats.noMatch(query)}</p>}
      </Section>
    </div>
  );
}

/** A titled block of the page: what it is, one line on why, and its main action on the right. */
function Section({ title, note, action, children }: { title: string; note?: string; action?: preact.ComponentChildren; children: preact.ComponentChildren }) {
  return (
    <section>
      <div class="mb-3.5 flex items-end gap-3 border-b pb-3">
        <div class="min-w-0 flex-1">
          <h3 class="text-sm font-semibold">{title}</h3>
          {note && <p class="mt-0.5 text-xs leading-relaxed text-muted-foreground">{note}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

const Group = ({ title, count, children }: { title: string; count: number; children: preact.ComponentChildren }) => (
  <div class="mt-5">
    <div class="mb-2 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
      {title}
      <span class="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{count}</span>
    </div>
    <Grid>{children}</Grid>
  </div>
);

function BackBar({ onBack, children }: { onBack: () => void; children?: preact.ComponentChildren }) {
  return (
    <div class="flex items-center gap-2 border-b pb-3">
      <button type="button" class="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground" onClick={onBack}>
        <ArrowLeft size={15} />
        {copy.huddle.hats.all}
      </button>
      <span class="flex-1" />
      {children}
    </div>
  );
}

const Label = ({ children, first = false }: { children: preact.ComponentChildren; first?: boolean }) => (
  <div class={cn('mb-1.5 text-xs tracking-wide text-muted-foreground', !first && 'mt-5')}>{children}</div>
);
const Grid = ({ children }: { children: preact.ComponentChildren }) => (
  <div class="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(180px,1fr))]">{children}</div>
);

function ExpertCard({ h, preset = false, model, onOpen }: { h: Hat; preset?: boolean; model: string; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} class="flex flex-col gap-2.5 rounded-xl border bg-card p-3.5 text-left transition-colors hover:border-foreground/25">
      <span class="flex items-start justify-between">
        <MemberAvatar initials={h.initials} color={colorOf(h.color)} size={40} avatar={h.avatar} />
        {preset && <span class="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">{copy.huddle.hats.preset}</span>}
      </span>
      <span class="min-w-0">
        <span class="block text-sm font-medium">{h.name}</span>
        <span class="mt-0.5 line-clamp-2 block text-[13px] leading-snug text-muted-foreground">{h.short}</span>
      </span>
      <span class="mt-auto truncate text-xs text-muted-foreground/80">{model}</span>
    </button>
  );
}
