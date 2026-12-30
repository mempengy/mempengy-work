import { FolderInput, FolderOpen, GitFork, Plus, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { SkillInfo } from '@mempengy/shared/ipc';
import { baseName } from '@/state';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Alert } from '../ui/alert';
import { useSettingsScope } from '../../state/settings-scope';
import { renderSurface } from '@/surface';
import { Switch } from '../ui/switch';
import { ConfirmRemove, errText } from './shared';
import { GithubSkillDialog } from './skill-github';
import { NewSkillDialog } from './skill-new';
import { copy } from '@mempengy/themes/active';

export function SkillRow({ k, busy, onToggle, onRemove }: { k: SkillInfo; busy: boolean; onToggle: (on: boolean) => void; onRemove?: () => void }) {
  const { api } = useSettingsScope();
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState<string | null>(null);
  const toggleOpen = () => {
    setOpen(!open);
    if (body === null) {
      void api.skills
        .read(k.id)
        .then(setBody)
        .catch(() => setBody(''));
    }
  };

  return (
    <div className="rounded-lg border bg-card">
      <div className="flex items-start gap-3 px-3.5 py-3">
        <div
          className={cn(
            'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md',
            k.enabled ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
          )}
        >
          <Sparkles size={15} />
        </div>
        <button className="min-w-0 flex-1 text-left" onClick={toggleOpen} aria-expanded={open}>
          <div className={cn('truncate text-[13px] font-medium', !k.enabled && 'text-muted-foreground')}>{k.name}</div>
          {k.error ? (
            <div className="mt-0.5 text-xs text-danger">{k.error}</div>
          ) : (
            <div className={cn('mt-0.5 text-xs text-muted-foreground', !open && 'line-clamp-2')}>{k.description}</div>
          )}
          {k.source === 'github' && k.origin && <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground/75">{k.origin}</div>}
        </button>
        <div className="flex shrink-0 items-center gap-2 pt-0.5">
          {!k.error && <Switch on={k.enabled} onChange={onToggle} label={copy.settings.skills.use(k.name)} disabled={busy} />}
          {onRemove && <ConfirmRemove label={copy.settings.skills.delete(k.name)} disabled={busy} onConfirm={onRemove} />}
        </div>
      </div>
      {open && (
        <div className="enter-soft border-t px-3.5 py-3">
          <div className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">SKILL.md</div>
          <pre className="max-h-64 select-text overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2.5 font-mono text-xs">
            {body ?? copy.common.loading}
          </pre>
        </div>
      )}
    </div>
  );
}

/** The installed skills, and the changes made to them from the list. */
function useSkillList(workspace: string | null | undefined) {
  const { api } = useSettingsScope();
  const [list, setList] = useState<SkillInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async (request: Promise<SkillInfo[] | null>) => {
    setBusy(true);
    setErr('');
    try {
      const result = await request;
      if (result) {
        setList(result);
      }
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => void run(api.skills.list()), [api, workspace]);

  return { list, setList, busy, err, setErr, run };
}

type SkillList = ReturnType<typeof useSkillList>;

function Toolbar({ skills, onNew, onGithub }: { skills: SkillList; onNew: () => void; onGithub: () => void }) {
  const { api, placeId } = useSettingsScope();
  const isWeb = renderSurface() === 'web' || !!placeId;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" onClick={onNew}>
        <Plus size={13} />
        {copy.settings.skills.new}
      </Button>
      <Button size="sm" variant="outline" disabled={skills.busy} onClick={onGithub}>
        <GitFork size={13} />
        {copy.settings.skills.importGithub}
      </Button>
      {!isWeb && (
        <>
          <Button size="sm" variant="outline" disabled={skills.busy} onClick={() => void skills.run(api.skills.import())}>
            <FolderInput size={13} />
            {copy.settings.skills.importFolder}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void api.skills.reveal()}>
            <FolderOpen size={13} />
            {copy.settings.skills.openFolder}
          </Button>
        </>
      )}
    </div>
  );
}

function SkillGroup({ title, hint, source, skills }: { title: string; hint: string | null; source: SkillInfo['source']; skills: SkillList }) {
  const { api } = useSettingsScope();
  const items = (skills.list ?? []).filter((skill) => skill.source === source);
  if (items.length === 0) {
    return null;
  }

  return (
    <section>
      <h4 className="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        {title} {hint && <span className="block font-normal normal-case tracking-normal">{hint}</span>}
      </h4>
      <div className="grid grid-cols-1 items-start gap-2.5 md:grid-cols-2">
        {items.map((skill) => (
          <SkillRow
            key={skill.id}
            k={skill}
            busy={skills.busy}
            onToggle={(on) => void skills.run(api.skills.toggle(skill.id, on))}
            onRemove={skill.source === 'plugin' || skill.source === 'builtin' ? undefined : () => void skills.run(api.skills.remove(skill.id))}
          />
        ))}
      </div>
    </section>
  );
}

function NoSkills() {
  const { personaName } = useSettingsScope();

  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
      <Sparkles size={22} className="text-muted-foreground" />
      <div>
        <div className="text-[13px] font-medium">{copy.settings.skills.empty}</div>
        <div className="mx-auto mt-0.5 max-w-sm text-xs text-muted-foreground">{copy.settings.skills.emptyDetail(personaName())}</div>
      </div>
    </div>
  );
}

export function Skills() {
  const { settings, personaName } = useSettingsScope();
  const { workspace } = settings.value!;
  const skills = useSkillList(workspace);
  const { list, busy, err } = skills;
  const [making, setMaking] = useState(false);
  const [githubOpen, setGithubOpen] = useState(false);
  const open = (show: () => void) => {
    skills.setErr('');
    show();
  };

  return (
    <div className="grid gap-5">
      {list !== null && <Toolbar skills={skills} onNew={() => open(() => setMaking(true))} onGithub={() => open(() => setGithubOpen(true))} />}
      <GithubSkillDialog open={githubOpen} onClose={() => setGithubOpen(false)} onInstalled={skills.setList} />
      <NewSkillDialog open={making} onClose={() => setMaking(false)} onCreated={skills.setList} />
      {err && !making && !githubOpen && <Alert>{err}</Alert>}
      {list === null && busy && <div className="py-6 text-center text-xs text-muted-foreground">{copy.settings.skills.loading}</div>}
      {list?.length === 0 && !making && <NoSkills />}
      <SkillGroup
        title={copy.settings.skills.in(baseName(workspace) ?? copy.common.thisFolder)}
        hint={copy.settings.skills.travels}
        source="project"
        skills={skills}
      />
      <SkillGroup title={copy.settings.skills.yours} hint={copy.settings.skills.anywhere} source="user" skills={skills} />
      <SkillGroup title={copy.settings.skills.github.source} hint={copy.settings.skills.github.installed} source="github" skills={skills} />
      <SkillGroup title={copy.settings.skills.plugins} hint={copy.settings.skills.pluginsHint} source="plugin" skills={skills} />
      <SkillGroup title={copy.settings.skills.builtIn} hint={copy.settings.skills.builtInHint} source="builtin" skills={skills} />
      {!!list?.length && <p className="px-1 text-xs text-muted-foreground">{copy.settings.skills.offNote(personaName())}</p>}
    </div>
  );
}
