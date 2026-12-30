import { ArrowLeft, Copy, Lock } from 'lucide-react';
import { SHORT_LIMIT, type Hat } from '@mempengy/shared/features/huddle/common/hats';
import { Avatar, copy, type HatInput, modelLabel, normalizeLook } from '@mempengy/shared/feature-api/shared';
import { cn, colorOf, HAT_COLORS, MemberAvatar, ModelSelect, useSettingsScope } from '@mempengy/feature-api/renderer';
import { Button } from '@mempengy/ui/components/ui/button';
import { Input } from '@mempengy/ui/components/ui/input';
import { Textarea } from '@mempengy/ui/components/ui/textarea';
import { LookPicker } from './LookPicker';
import { huddleCopy } from '@mempengy/shared/features/huddle/copy';

export const NEW_LOOK = { headwear: 'none', outfit: 'none' };

export function useModelName() {
  const { settings } = useSettingsScope();

  return (model?: string | null) => (model ? modelLabel(settings.value?.models ?? [], model) : huddleCopy.hats.chatModel);
}

/** A preset expert, read only. */
export function HatView({ hat, onBack, onDuplicate }: { hat: Hat; onBack: () => void; onDuplicate: (hat: Hat) => void }) {
  const modelName = useModelName();
  const look = normalizeLook(hat.avatar ?? NEW_LOOK);

  return (
    <div>
      <BackBar onBack={onBack}>
        <Button variant="outline" size="sm" onClick={() => onDuplicate(hat)}>
          <Copy size={14} />
          {huddleCopy.hats.duplicate}
        </Button>
      </BackBar>
      <div className="grid gap-7 pt-5 md:grid-cols-[1fr_220px]">
        <div className="min-w-0">
          <div className="flex items-center gap-3.5">
            <MemberAvatar initials={hat.initials} color={colorOf(hat.color)} size={56} avatar={hat.avatar} />
            <div className="min-w-0">
              <div className="font-serif text-2xl leading-tight">{hat.name}</div>
              <div className="mt-0.5 text-[13px] text-muted-foreground">{hat.short}</div>
            </div>
          </div>
          <Label>{huddleCopy.hats.instructions}</Label>
          <div className="rounded-[10px] border bg-muted/50 px-3.5 py-3 text-[13px] leading-relaxed text-muted-foreground">{hat.prompt}</div>
          <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground/80">
            <Lock size={12} />
            {huddleCopy.hats.presetNote}
          </p>
        </div>
        <div className="space-y-4 text-sm">
          <div>
            <Label first>{huddleCopy.hats.model}</Label>
            <div className="rounded-md border px-3 py-2">{modelName(hat.model)}</div>
          </div>
          <div>
            <Label first>{huddleCopy.hats.look}</Label>
            <div className="rounded-md border px-3 py-2 text-[13px] leading-relaxed text-muted-foreground">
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
      <div className="grid gap-7 pt-5 md:grid-cols-[1fr_220px]">
        <HatText editing={editing} onChange={onChange} />
        <HatLook editing={editing} onChange={onChange} />
      </div>
      <div className="mt-6 flex items-center gap-2 border-t pt-4">
        {editing.id && (
          <Button variant="ghost" type="button" onClick={() => onRemove(editing.id!)}>
            {copy.common.deleteAction}
          </Button>
        )}
        <Button variant="ghost" type="button" className="ml-auto" onClick={onBack}>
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
    <div className="min-w-0 space-y-4">
      <div className="flex items-center gap-4">
        <Avatar color={colorOf(editing.color)} look={avatar} size={72} />
        <div className="min-w-0">
          <div className="font-serif text-2xl leading-tight">{editing.name || huddleCopy.hats.newExpertTitle}</div>
          <div className="mt-0.5 text-[13px] text-muted-foreground">{editing.short || huddleCopy.hats.addRole}</div>
        </div>
      </div>
      <label className="block text-sm">
        <span className="mb-1 block text-muted-foreground">{copy.common.name}</span>
        <Input value={editing.name} onChange={(e) => onChange({ ...editing, name: (e.currentTarget as HTMLInputElement).value })} />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-muted-foreground">{huddleCopy.hats.role}</span>
        <Input value={editing.short} maxLength={SHORT_LIMIT} onChange={(e) => onChange({ ...editing, short: (e.currentTarget as HTMLInputElement).value })} />
      </label>
      <label className="block text-sm">
        <span className="mb-1 block text-muted-foreground">{huddleCopy.hats.instructionsHint}</span>
        <Textarea rows={8} value={editing.prompt} onChange={(e) => onChange({ ...editing, prompt: (e.currentTarget as HTMLTextAreaElement).value })} />
      </label>
    </div>
  );
}

/** The expert's model, colour and what its penguin wears. */
function HatLook({ editing, onChange }: EditorProps) {
  return (
    <div className="space-y-4 text-sm">
      <div>
        <span className="mb-1 block text-muted-foreground">{huddleCopy.hats.model}</span>
        <ModelSelect variant="field" value={editing.model} onChange={(model) => onChange({ ...editing, model })} emptyLabel={huddleCopy.hats.theChatModel} />
      </div>
      <div>
        <span className="mb-1 block text-muted-foreground">{huddleCopy.hats.colour}</span>
        <div className="flex flex-wrap gap-1.5">
          {HAT_COLORS.slice(1).map((color, i) => (
            <button
              key={color}
              type="button"
              aria-label={huddleCopy.hats.colourN(i + 2)}
              aria-pressed={editing.color === i + 2}
              className={cn('size-6 rounded-full border-2', editing.color === i + 2 ? 'border-foreground' : 'border-transparent')}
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

function BackBar({ onBack, children }: { onBack: () => void; children?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 border-b pb-3">
      <button type="button" className="inline-flex items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground" onClick={onBack}>
        <ArrowLeft size={15} />
        {huddleCopy.hats.all}
      </button>
      <span className="flex-1" />
      {children}
    </div>
  );
}

const Label = ({ children, first = false }: { children: React.ReactNode; first?: boolean }) => (
  <div className={cn('mb-1.5 text-xs tracking-wide text-muted-foreground', !first && 'mt-5')}>{children}</div>
);
