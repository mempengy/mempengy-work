import { ArrowLeft, Copy, Lock } from 'lucide-preact';
import { SHORT_LIMIT, type Hat } from '../../common/hats';
import type { HatInput } from '../../../../src/shared/ipc';
import { modelLabel } from '../../../../src/shared/model-ref';
import { settings } from '@/state';
import { cn } from '@/lib/utils';
import { Button } from '../../../../src/renderer/src/components/ui/button';
import { Input } from '../../../../src/renderer/src/components/ui/input';
import { Textarea } from '../../../../src/renderer/src/components/ui/textarea';
import { ModelSelect } from '../../../../src/renderer/src/components/ModelSelect';
import { HAT_COLORS, colorOf } from '../../../../src/renderer/src/actors/colors';
import { Avatar } from '../../../../src/themes/active-visuals';
import { normalizeLook } from '../../../../src/themes/avatar-ids';
import { LookPicker } from './LookPicker';
import { MemberAvatar } from '../../../../src/renderer/src/actors/MemberAvatar';
import { copy } from '../../../../src/themes/active';
import { huddleCopy } from '../../copy';

export const NEW_LOOK = { headwear: 'none', outfit: 'none' };

export const modelName = (model?: string | null) => (model ? modelLabel(settings.value?.models ?? [], model) : huddleCopy.hats.chatModel);

/** A preset expert, read only. */
export function HatView({ hat, onBack, onDuplicate }: { hat: Hat; onBack: () => void; onDuplicate: (hat: Hat) => void }) {
  const look = normalizeLook(hat.avatar ?? NEW_LOOK);

  return (
    <div>
      <BackBar onBack={onBack}>
        <Button variant="outline" size="sm" onClick={() => onDuplicate(hat)}>
          <Copy size={14} />
          {huddleCopy.hats.duplicate}
        </Button>
      </BackBar>
      <div class="grid gap-7 pt-5 md:grid-cols-[1fr_220px]">
        <div class="min-w-0">
          <div class="flex items-center gap-3.5">
            <MemberAvatar initials={hat.initials} color={colorOf(hat.color)} size={56} avatar={hat.avatar} />
            <div class="min-w-0">
              <div class="font-serif text-2xl leading-tight">{hat.name}</div>
              <div class="mt-0.5 text-[13px] text-muted-foreground">{hat.short}</div>
            </div>
          </div>
          <Label>{huddleCopy.hats.instructions}</Label>
          <div class="rounded-[10px] border bg-muted/50 px-3.5 py-3 text-[13px] leading-relaxed text-muted-foreground">{hat.prompt}</div>
          <p class="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground/80">
            <Lock size={12} />
            {huddleCopy.hats.presetNote}
          </p>
        </div>
        <div class="space-y-4 text-sm">
          <div>
            <Label first>{huddleCopy.hats.model}</Label>
            <div class="rounded-md border px-3 py-2">{modelName(hat.model)}</div>
          </div>
          <div>
            <Label first>{huddleCopy.hats.look}</Label>
            <div class="rounded-md border px-3 py-2 text-[13px] leading-relaxed text-muted-foreground">
              {huddleCopy.hats.headwearIs(look.headwear)}
              <br />
              {huddleCopy.hats.eyewearIs(look.eyewear)}
              <br />
              {huddleCopy.hats.outfitIs(look.outfit)}
              <br />
              {huddleCopy.hats.propIs(look.prop)}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

interface EditorProps {
  editing: HatInput;
  onChange: (hat: HatInput) => void;
}

/** The page for the user's own expert, new or saved. */
export function HatEditor({
  editing,
  busy,
  onChange,
  onSave,
  onRemove,
  onBack
}: EditorProps & { busy: boolean; onSave: () => void; onRemove: (id: string) => void; onBack: () => void }) {
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();

        return onSave();
      }}
    >
      <BackBar onBack={onBack} />
      <div class="grid gap-7 pt-5 md:grid-cols-[1fr_220px]">
        <HatText editing={editing} onChange={onChange} />
        <HatLook editing={editing} onChange={onChange} />
      </div>
      <div class="mt-6 flex items-center gap-2 border-t pt-4">
        {editing.id && (
          <Button variant="ghost" type="button" onClick={() => onRemove(editing.id!)}>
            {copy.common.deleteAction}
          </Button>
        )}
        <Button variant="ghost" type="button" class="ml-auto" onClick={onBack}>
          {copy.common.cancel}
        </Button>
        <Button type="submit" disabled={busy}>
          {huddleCopy.hats.save}
        </Button>
      </div>
    </form>
  );
}

/** What the expert is called and what it is told. */
function HatText({ editing, onChange }: EditorProps) {
  const avatar = editing.avatar ?? NEW_LOOK;

  return (
    <div class="min-w-0 space-y-4">
      <div class="flex items-center gap-4">
        <Avatar color={colorOf(editing.color)} look={avatar} size={72} />
        <div class="min-w-0">
          <div class="font-serif text-2xl leading-tight">{editing.name || huddleCopy.hats.newExpertTitle}</div>
          <div class="mt-0.5 text-[13px] text-muted-foreground">{editing.short || huddleCopy.hats.addRole}</div>
        </div>
      </div>
      <label class="block text-sm">
        <span class="mb-1 block text-muted-foreground">{copy.common.name}</span>
        <Input value={editing.name} onInput={(e) => onChange({ ...editing, name: (e.currentTarget as HTMLInputElement).value })} />
      </label>
      <label class="block text-sm">
        <span class="mb-1 block text-muted-foreground">{huddleCopy.hats.role}</span>
        <Input value={editing.short} maxLength={SHORT_LIMIT} onInput={(e) => onChange({ ...editing, short: (e.currentTarget as HTMLInputElement).value })} />
      </label>
      <label class="block text-sm">
        <span class="mb-1 block text-muted-foreground">{huddleCopy.hats.instructionsHint}</span>
        <Textarea rows={8} value={editing.prompt} onInput={(e) => onChange({ ...editing, prompt: (e.currentTarget as HTMLTextAreaElement).value })} />
      </label>
    </div>
  );
}

/** The expert's model, colour and what its penguin wears. */
function HatLook({ editing, onChange }: EditorProps) {
  return (
    <div class="space-y-4 text-sm">
      <div>
        <span class="mb-1 block text-muted-foreground">{huddleCopy.hats.model}</span>
        <ModelSelect variant="field" value={editing.model} onChange={(model) => onChange({ ...editing, model })} emptyLabel={huddleCopy.hats.theChatModel} />
      </div>
      <div>
        <span class="mb-1 block text-muted-foreground">{huddleCopy.hats.colour}</span>
        <div class="flex flex-wrap gap-1.5">
          {HAT_COLORS.slice(1).map((color, i) => (
            <button
              key={color}
              type="button"
              aria-label={huddleCopy.hats.colourN(i + 2)}
              aria-pressed={editing.color === i + 2}
              class={cn('size-6 rounded-full border-2', editing.color === i + 2 ? 'border-foreground' : 'border-transparent')}
              style={{ background: color }}
              onClick={() => onChange({ ...editing, color: i + 2 })}
            />
          ))}
        </div>
      </div>
      <LookPicker editing={editing} onChange={onChange} />
    </div>
  );
}

function BackBar({ onBack, children }: { onBack: () => void; children?: preact.ComponentChildren }) {
  return (
    <div class="flex items-center gap-2 border-b pb-3">
      <button type="button" class="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground" onClick={onBack}>
        <ArrowLeft size={15} />
        {huddleCopy.hats.all}
      </button>
      <span class="flex-1" />
      {children}
    </div>
  );
}

const Label = ({ children, first = false }: { children: preact.ComponentChildren; first?: boolean }) => (
  <div class={cn('mb-1.5 text-xs tracking-wide text-muted-foreground', !first && 'mt-5')}>{children}</div>
);
