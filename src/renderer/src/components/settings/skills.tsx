import { FolderInput, FolderOpen, GitFork, Plus, Sparkles } from 'lucide-preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { type GithubSkillPreview, type SkillInfo } from '../../../../shared/ipc';
import { baseName, settings, personaName } from '@/state';
import { cn } from '@/lib/utils';
import { Button } from '../ui/button';
import { Alert } from '../ui/alert';
import { api } from '@/api';
import { Input } from '../ui/input';
import { Textarea } from '../ui/textarea';
import { Switch } from '../ui/switch';
import { ConfirmRemove, Field, errText } from './shared';
import { Modal } from '../ui/dialog';
import { copy } from '../../../../themes/active';

export function SkillRow({ k, busy, onToggle, onRemove }: { k: SkillInfo; busy: boolean; onToggle: (on: boolean) => void; onRemove?: () => void }) {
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
    <div class="rounded-lg border bg-card">
      <div class="flex items-start gap-3 px-3.5 py-3">
        <div
          class={cn(
            'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md',
            k.enabled ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
          )}
        >
          <Sparkles size={15} />
        </div>
        <button class="min-w-0 flex-1 text-left" onClick={toggleOpen} aria-expanded={open}>
          <div class={cn('truncate text-[13px] font-medium', !k.enabled && 'text-muted-foreground')}>{k.name}</div>
          {k.error ? (
            <div class="mt-0.5 text-xs text-danger">{k.error}</div>
          ) : (
            <div class={cn('mt-0.5 text-xs text-muted-foreground', !open && 'line-clamp-2')}>{k.description}</div>
          )}
          {k.source === 'github' && k.origin && <div class="mt-1 truncate font-mono text-[11px] text-muted-foreground/75">{k.origin}</div>}
        </button>
        <div class="flex shrink-0 items-center gap-2 pt-0.5">
          {!k.error && <Switch on={k.enabled} onChange={onToggle} label={copy.settings.skills.use(k.name)} disabled={busy} />}
          {onRemove && <ConfirmRemove label={copy.settings.skills.delete(k.name)} disabled={busy} onConfirm={onRemove} />}
        </div>
      </div>
      {open && (
        <div class="enter-soft border-t px-3.5 py-3">
          <div class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">SKILL.md</div>
          <pre class="max-h-64 select-text overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2.5 font-mono text-xs">{body ?? copy.common.loading}</pre>
        </div>
      )}
    </div>
  );
}

export function Skills() {
  const current = settings.value!;
  const [list, setList] = useState<SkillInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [making, setMaking] = useState(false);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [text, setText] = useState('');
  const [where, setWhere] = useState<'user' | 'project'>('user');
  const [githubOpen, setGithubOpen] = useState(false);
  const [githubRepo, setGithubRepo] = useState('');
  const [githubRef, setGithubRef] = useState('');
  const [githubPath, setGithubPath] = useState('');
  const [githubPreview, setGithubPreview] = useState<GithubSkillPreview | null>(null);
  const run = async (request: Promise<SkillInfo[] | null>) => {
    setBusy(true);
    setErr('');
    try {
      const result = await request;
      if (result) {
        setList(result);
      }

      return result !== null;
    } catch (e) {
      setErr(errText(e));

      return false;
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => void run(api.skills.list()), [current.workspace]);
  const create = async () => {
    if (await run(api.skills.create(name.trim(), desc, text, where))) {
      setName('');
      setDesc('');
      setText('');
      setMaking(false);
    }
  };

  const previewGithub = async () => {
    setBusy(true);
    setErr('');
    try {
      setGithubPreview(await api.skills.previewGithub(githubRepo.trim(), githubRef.trim() || undefined, githubPath.trim() || undefined));
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const installGithub = async () => {
    if (!githubPreview) {
      return;
    }

    setBusy(true);
    setErr('');
    try {
      setList(await api.skills.installGithub(githubPreview.key, githubPreview.fingerprint));
      setGithubPreview(null);
      setGithubOpen(false);
      setGithubRepo('');
      setGithubRef('');
      setGithubPath('');
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const cancelGithubPreview = () => {
    if (githubPreview) {
      void api.skills.discardGithub(githubPreview.key);
    }

    setGithubPreview(null);
  };

  const { project, mine, fromPlugins, fromGithub } = useMemo(() => {
    const project: SkillInfo[] = [];
    const mine: SkillInfo[] = [];
    const fromPlugins: SkillInfo[] = [];
    const fromGithub: SkillInfo[] = [];
    for (const skill of list ?? []) {
      if (skill.source === 'project') {
        project.push(skill);
      } else if (skill.source === 'user') {
        mine.push(skill);
      } else if (skill.source === 'plugin') {
        fromPlugins.push(skill);
      } else if (skill.source === 'github') {
        fromGithub.push(skill);
      }
    }

    return { project, mine, fromPlugins, fromGithub };
  }, [list]);
  const group = (title: string, hint: string | null, items: SkillInfo[]) =>
    items.length > 0 && (
      <section>
        <h4 class="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          {title} {hint && <span class="block font-normal normal-case tracking-normal">{hint}</span>}
        </h4>
        <div class="grid grid-cols-1 items-start gap-2.5 md:grid-cols-2">
          {items.map((skill) => (
            <SkillRow
              key={skill.id}
              k={skill}
              busy={busy}
              onToggle={(on) => void run(api.skills.toggle(skill.id, on))}
              onRemove={skill.source === 'plugin' ? undefined : () => void run(api.skills.remove(skill.id))}
            />
          ))}
        </div>
      </section>
    );

  return (
    <div class="grid gap-5">
      {list !== null && (
        <div class="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={() => {
              setErr('');

              return setMaking(true);
            }}
          >
            <Plus size={13} />
            {copy.settings.skills.new}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setErr('');

              return setGithubOpen(true);
            }}
          >
            <GitFork size={13} />
            {copy.settings.skills.importGithub}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(api.skills.import())}>
            <FolderInput size={13} />
            {copy.settings.skills.importFolder}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void api.skills.reveal()}>
            <FolderOpen size={13} />
            {copy.settings.skills.openFolder}
          </Button>
        </div>
      )}
      <Modal
        open={githubOpen}
        onOpenChange={(open) => {
          if (!open) {
            cancelGithubPreview();
            setErr('');
          }

          setGithubOpen(open);
        }}
        title={githubPreview ? copy.settings.skills.review(githubPreview.name) : copy.settings.skills.github.title}
        description={githubPreview ? copy.settings.skills.github.reviewHint : copy.settings.skills.github.intro}
      >
        <div class="grid gap-3">
          {err && <Alert>{err}</Alert>}
          {githubPreview ? (
            <>
              <div class="flex items-start gap-3 rounded-lg border border-primary/30 bg-card p-3.5">
                <div class="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary">
                  <Sparkles size={15} />
                </div>
                <div class="min-w-0 flex-1">
                  <div class="text-[13px] font-medium">{githubPreview.name}</div>
                  <div class="mt-0.5 text-xs text-muted-foreground">{githubPreview.description}</div>
                  <div class="mt-1 break-all font-mono text-[11px] text-muted-foreground">
                    {copy.settings.skills.github.summary(githubPreview.repo, githubPreview.path, githubPreview.ref, githubPreview.files)}
                  </div>
                </div>
              </div>
              <div class="flex justify-end gap-2">
                <Button variant="ghost" disabled={busy} onClick={cancelGithubPreview}>
                  {copy.common.back}
                </Button>
                <Button disabled={busy} onClick={() => void installGithub()}>
                  {busy ? copy.common.adding : copy.settings.skills.github.add}
                </Button>
              </div>
            </>
          ) : (
            <>
              <Field text={copy.settings.skills.github.repository}>
                <Input
                  placeholder={copy.settings.skills.github.repositoryExample}
                  spellcheck={false}
                  value={githubRepo}
                  onInput={(e) => setGithubRepo((e.target as HTMLInputElement).value)}
                  onKeyDown={(e) => e.key === 'Enter' && githubRepo.trim() && void previewGithub()}
                />
              </Field>
              <div class="grid grid-cols-2 gap-2">
                <Field text={copy.settings.skills.github.ref} hint={copy.common.optional}>
                  <Input placeholder="main" spellcheck={false} value={githubRef} onInput={(e) => setGithubRef((e.target as HTMLInputElement).value)} />
                </Field>
                <Field text={copy.settings.skills.github.folder} hint={copy.common.optional}>
                  <Input
                    placeholder="skills/my-skill"
                    spellcheck={false}
                    value={githubPath}
                    onInput={(e) => setGithubPath((e.target as HTMLInputElement).value)}
                  />
                </Field>
              </div>
              <div class="flex justify-end gap-2">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setGithubOpen(false);
                    cancelGithubPreview();

                    return setErr('');
                  }}
                >
                  {copy.common.cancel}
                </Button>
                <Button disabled={!githubRepo.trim() || busy} onClick={() => void previewGithub()}>
                  {busy ? copy.common.fetching : copy.settings.skills.github.reviewAction}
                </Button>
              </div>
            </>
          )}
        </div>
      </Modal>
      <Modal
        open={making}
        onOpenChange={(open) => {
          if (!open) {
            setErr('');
          }

          setMaking(open);
        }}
        title={copy.settings.skills.newSkillTitle}
        description={copy.settings.skills.create.intro}
      >
        <div class="grid gap-3">
          {err && <Alert>{err}</Alert>}
          <div class="grid gap-3">
            <Field text={copy.common.name}>
              <Input
                placeholder="weekly-report"
                spellcheck={false}
                value={name}
                onInput={(e) => setName((e.target as HTMLInputElement).value.toLowerCase().replace(/\s+/g, '-'))}
              />
            </Field>
            <Field text={copy.settings.skills.create.when(personaName())}>
              <Input placeholder={copy.settings.skills.create.whenExample} value={desc} onInput={(e) => setDesc((e.target as HTMLInputElement).value)} />
            </Field>
          </div>
          <Field text={copy.settings.skills.create.what} hint={copy.settings.skills.create.whatHint}>
            <Textarea
              class="h-32"
              placeholder={copy.settings.skills.create.whatExample}
              value={text}
              onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
            />
          </Field>
          <div class="grid gap-1.5">
            <div class="text-xs font-medium">{copy.settings.skills.create.where}</div>
            <div class="flex flex-wrap items-center gap-3">
              <div role="radiogroup" aria-label={copy.settings.skills.create.where} class="flex flex-wrap gap-1.5">
                {(
                  [
                    ['user', copy.settings.skills.create.everywhere],
                    ['project', copy.settings.skills.create.onlyIn(baseName(current.workspace) ?? copy.common.thisFolder)]
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    role="radio"
                    aria-checked={where === id}
                    disabled={id === 'project' && !current.workspace}
                    class={cn(
                      'h-7 rounded-md border px-2.5 text-xs transition-colors disabled:opacity-40',
                      where === id ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent'
                    )}
                    onClick={() => setWhere(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div class="ml-auto flex gap-2">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setMaking(false);

                    return setErr('');
                  }}
                >
                  {copy.common.cancel}
                </Button>
                <Button disabled={busy || !name.trim() || !desc.trim()} onClick={create}>
                  {copy.settings.skills.create.action}
                </Button>
              </div>
            </div>
            {!current.workspace && <p class="text-[11px] text-muted-foreground">{copy.settings.skills.create.openProject}</p>}
          </div>
        </div>
      </Modal>
      {err && !making && !githubOpen && <Alert>{err}</Alert>}
      {list === null && busy && <div class="py-6 text-center text-xs text-muted-foreground">{copy.settings.skills.loading}</div>}
      {list?.length === 0 && !making && (
        <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Sparkles size={22} class="text-muted-foreground" />
          <div>
            <div class="text-[13px] font-medium">{copy.settings.skills.empty}</div>
            <div class="mx-auto mt-0.5 max-w-sm text-xs text-muted-foreground">{copy.settings.skills.emptyDetail(personaName())}</div>
          </div>
        </div>
      )}
      {group(copy.settings.skills.in(baseName(current.workspace) ?? copy.common.thisFolder), copy.settings.skills.travels, project)}
      {group(copy.settings.skills.yours, copy.settings.skills.anywhere, mine)}
      {group(copy.settings.skills.github.source, copy.settings.skills.github.installed, fromGithub)}
      {group(copy.settings.skills.plugins, copy.settings.skills.pluginsHint, fromPlugins)}
      {!!list?.length && <p class="px-1 text-xs text-muted-foreground">{copy.settings.skills.offNote(personaName())}</p>}
    </div>
  );
}
