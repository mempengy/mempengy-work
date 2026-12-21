import { FolderInput, FolderOpen, GitFork, Plus, Sparkles } from 'lucide-preact'
import { useEffect, useMemo, useState } from 'preact/hooks'
import { type GithubSkillPreview, type SkillInfo } from '../../../../shared/ipc'
import { baseName, settings } from '@/state'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import { Alert } from '../ui/alert'
import { api } from '@/api'
import { Input } from '../ui/input'
import { Textarea } from '../ui/textarea'
import { Switch } from '../ui/switch'
import { ConfirmRemove, Field, errText } from './shared'
import { Plugins } from './plugins'
import { Modal } from '../ui/dialog'
import { personaName } from '../../state'

export function SkillRow({ k, busy, onToggle, onRemove }: { k: SkillInfo; busy: boolean; onToggle: (on: boolean) => void; onRemove?: () => void }) {
  const [open, setOpen] = useState(false)
  const [body, setBody] = useState<string | null>(null)
  const toggleOpen = () => {
    setOpen(!open)
    if (body === null) void api.skills.read(k.id).then(setBody).catch(() => setBody(''))
  }
  return (
    <div class="rounded-lg border bg-card">
      <div class="flex items-start gap-3 px-3.5 py-3">
        <div class={cn('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-md', k.enabled ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground')}>
          <Sparkles size={15} />
        </div>
        <button class="min-w-0 flex-1 text-left" onClick={toggleOpen} aria-expanded={open}>
          <div class={cn('truncate text-[13px] font-medium', !k.enabled && 'text-muted-foreground')}>{k.name}</div>
          {k.error ? <div class="mt-0.5 text-xs text-danger">{k.error}</div> : <div class={cn('mt-0.5 text-xs text-muted-foreground', !open && 'line-clamp-2')}>{k.description}</div>}
          {k.source === 'github' && k.origin && <div class="mt-1 truncate font-mono text-[11px] text-muted-foreground/75">{k.origin}</div>}
        </button>
        <div class="flex shrink-0 items-center gap-2 pt-0.5">
          {!k.error && <Switch on={k.enabled} onChange={onToggle} label={`Use ${k.name}`} disabled={busy} />}
          {onRemove && <ConfirmRemove label={`Delete ${k.name}`} disabled={busy} onConfirm={onRemove} />}
        </div>
      </div>
      {open && (
        <div class="enter-soft border-t px-3.5 py-3">
          <div class="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">SKILL.md</div>
          <pre class="max-h-64 select-text overflow-auto whitespace-pre-wrap rounded-md bg-muted p-2.5 font-mono text-xs">{body ?? 'Loading…'}</pre>
        </div>
      )}
    </div>
  )
}

export function Skills() {
  const s = settings.value!
  const [list, setList] = useState<SkillInfo[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [making, setMaking] = useState(false)
  const [name, setName] = useState('')
  const [desc, setDesc] = useState('')
  const [text, setText] = useState('')
  const [where, setWhere] = useState<'user' | 'project'>('user')
  const [githubOpen, setGithubOpen] = useState(false)
  const [githubRepo, setGithubRepo] = useState('')
  const [githubRef, setGithubRef] = useState('')
  const [githubPath, setGithubPath] = useState('')
  const [githubPreview, setGithubPreview] = useState<GithubSkillPreview | null>(null)
  const run = async (p: Promise<SkillInfo[] | null>) => {
    setBusy(true)
    setErr('')
    try {
      const r = await p
      if (r) setList(r)
      return r !== null
    } catch (e) {
      setErr(errText(e))
      return false
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => void run(api.skills.list()), [s.workspace])
  const create = async () => {
    if (await run(api.skills.create(name.trim(), desc, text, where))) {
      setName('')
      setDesc('')
      setText('')
      setMaking(false)
    }
  }
  const previewGithub = async () => {
    setBusy(true)
    setErr('')
    try {
      setGithubPreview(await api.skills.previewGithub(githubRepo.trim(), githubRef.trim() || undefined, githubPath.trim() || undefined))
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const installGithub = async () => {
    if (!githubPreview) return
    setBusy(true)
    setErr('')
    try {
      setList(await api.skills.installGithub(githubPreview.key, githubPreview.fingerprint))
      setGithubPreview(null)
      setGithubOpen(false)
      setGithubRepo('')
      setGithubRef('')
      setGithubPath('')
    } catch (e) {
      setErr(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const cancelGithubPreview = () => {
    if (githubPreview) void api.skills.discardGithub(githubPreview.key)
    setGithubPreview(null)
  }
  const { project, mine, fromPlugins, fromGithub } = useMemo(() => {
    const project: SkillInfo[] = []
    const mine: SkillInfo[] = []
    const fromPlugins: SkillInfo[] = []
    const fromGithub: SkillInfo[] = []
    for (const k of list ?? []) {
      if (k.source === 'project') project.push(k)
      else if (k.source === 'user') mine.push(k)
      else if (k.source === 'plugin') fromPlugins.push(k)
      else if (k.source === 'github') fromGithub.push(k)
    }
    return { project, mine, fromPlugins, fromGithub }
  }, [list])
  const group = (title: string, hint: string | null, items: SkillInfo[]) =>
    items.length > 0 && (
      <section>
        <h4 class="mb-1.5 px-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          {title} {hint && <span class="block font-normal normal-case tracking-normal">{hint}</span>}
        </h4>
        <div class="grid grid-cols-1 items-start gap-2.5 md:grid-cols-2">
          {items.map((k) => (
            <SkillRow key={k.id} k={k} busy={busy} onToggle={(on) => void run(api.skills.toggle(k.id, on))} onRemove={k.source === 'plugin' ? undefined : () => void run(api.skills.remove(k.id))} />
          ))}
        </div>
      </section>
    )
  return (
    <div class="grid gap-5">
      {list !== null && (
        <div class="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => (setErr(''), setMaking(true))}>
            <Plus size={13} /> New skill
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => (setErr(''), setGithubOpen(true))}>
            <GitFork size={13} /> Import skill from GitHub
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(api.skills.import())}>
            <FolderInput size={13} /> Import folder…
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void api.skills.reveal()}>
            <FolderOpen size={13} /> Open skills folder
          </Button>
        </div>
      )}
      <Modal
        open={githubOpen}
        onOpenChange={(open) => {
          if (!open) {
            cancelGithubPreview()
            setErr('')
          }
          setGithubOpen(open)
        }}
        title={githubPreview ? `Review ${githubPreview.name}` : 'Import skill from GitHub'}
        description={githubPreview ? 'Review the skill before adding it.' : 'Import a skill directly from a public GitHub repository. The repository does not need to be a plugin marketplace.'}
      >
        <div class="grid gap-3">
          {err && <Alert>{err}</Alert>}
          {githubPreview ? (
            <>
              <div class="flex items-start gap-3 rounded-lg border border-primary/30 bg-card p-3.5">
                <div class="grid size-8 shrink-0 place-items-center rounded-md bg-primary/10 text-primary"><Sparkles size={15} /></div>
                <div class="min-w-0 flex-1">
                  <div class="text-[13px] font-medium">{githubPreview.name}</div>
                  <div class="mt-0.5 text-xs text-muted-foreground">{githubPreview.description}</div>
                  <div class="mt-1 break-all font-mono text-[11px] text-muted-foreground">{githubPreview.repo}{githubPreview.path ? `/${githubPreview.path}` : ''}{githubPreview.ref ? ` · ${githubPreview.ref}` : ''} · {githubPreview.files} file{githubPreview.files === 1 ? '' : 's'}</div>
                </div>
              </div>
              <div class="flex justify-end gap-2">
                <Button variant="ghost" disabled={busy} onClick={cancelGithubPreview}>Back</Button>
                <Button disabled={busy} onClick={() => void installGithub()}>{busy ? 'Adding…' : 'Add skill'}</Button>
              </div>
            </>
          ) : (
            <>
              <Field text="GitHub repository">
                <Input placeholder="owner/repository or https://github.com/owner/repository" spellcheck={false} value={githubRepo} onInput={(e) => setGithubRepo((e.target as HTMLInputElement).value)} onKeyDown={(e) => e.key === 'Enter' && githubRepo.trim() && void previewGithub()} />
              </Field>
              <div class="grid grid-cols-2 gap-2">
                <Field text="Branch, tag or commit" hint="(optional)">
                  <Input placeholder="main" spellcheck={false} value={githubRef} onInput={(e) => setGithubRef((e.target as HTMLInputElement).value)} />
                </Field>
                <Field text="Skill folder" hint="(optional)">
                  <Input placeholder="skills/my-skill" spellcheck={false} value={githubPath} onInput={(e) => setGithubPath((e.target as HTMLInputElement).value)} />
                </Field>
              </div>
              <div class="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => (setGithubOpen(false), cancelGithubPreview(), setErr(''))}>Cancel</Button>
                <Button disabled={!githubRepo.trim() || busy} onClick={() => void previewGithub()}>{busy ? 'Fetching…' : 'Review skill'}</Button>
              </div>
            </>
          )}
        </div>
      </Modal>
      <Modal
        open={making}
        onOpenChange={(open) => {
          if (!open) setErr('')
          setMaking(open)
        }}
        title="New skill"
        description="Create reusable instructions for a kind of task."
      >
        <div class="grid gap-3">
          {err && <Alert>{err}</Alert>}
          <div class="grid gap-3">
            <Field text="Name">
              <Input placeholder="weekly-report" spellcheck={false} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value.toLowerCase().replace(/\s+/g, '-'))} />
            </Field>
            <Field text={`When should ${personaName()} use it?`}>
              <Input placeholder="Use when the user asks for a weekly status report" value={desc} onInput={(e) => setDesc((e.target as HTMLInputElement).value)} />
            </Field>
          </div>
          <Field text="What should it do?" hint="(steps, rules, examples)">
            <Textarea class='h-32' placeholder={'# Weekly report\n\n1. Start with wins.\n2. Then risks and blockers.\n3. End with next steps.'} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} />
          </Field>
          <div class="grid gap-1.5">
            <div class="text-xs font-medium">Where to keep it</div>
            <div class="flex flex-wrap items-center gap-3">
              <div role="radiogroup" aria-label="Where to keep it" class="flex flex-wrap gap-1.5">
                {([['user', 'For me, everywhere'], ['project', `Only in ${baseName(s.workspace) ?? 'this folder'}`]] as const).map(([id, label]) => (
                  <button key={id} role="radio" aria-checked={where === id} disabled={id === 'project' && !s.workspace} class={cn('h-7 rounded-md border px-2.5 text-xs transition-colors disabled:opacity-40', where === id ? 'border-primary bg-primary/10 font-medium text-primary' : 'hover:bg-accent')} onClick={() => setWhere(id)}>
                    {label}
                  </button>
                ))}
              </div>
              <div class="ml-auto flex gap-2">
                <Button variant="ghost" onClick={() => (setMaking(false), setErr(''))}>
                  Cancel
                </Button>
                <Button disabled={busy || !name.trim() || !desc.trim()} onClick={create}>
                  Create skill
                </Button>
              </div>
            </div>
            {!s.workspace && <p class="text-[11px] text-muted-foreground">Open a project folder to save a skill just for that project.</p>}
          </div>
        </div>
      </Modal>
      {err && !making && !githubOpen && <Alert>{err}</Alert>}
      {list === null && busy && <div class="py-6 text-center text-xs text-muted-foreground">Loading skills…</div>}
      {list?.length === 0 && !making && (
        <div class="flex flex-col items-center gap-3 rounded-lg border border-dashed px-6 py-10 text-center">
          <Sparkles size={22} class="text-muted-foreground" />
          <div>
            <div class="text-[13px] font-medium">No skills yet</div>
            <div class="mx-auto mt-0.5 max-w-sm text-xs text-muted-foreground">A skill is a short how-to for one kind of job, like writing a report your way. {personaName()} reads the full text only when a task needs it.</div>
          </div>
        </div>
      )}
      {group(`In ${baseName(s.workspace) ?? 'this folder'}`, 'travels with the project', project)}
      {group('Yours', 'available in every folder', mine)}
      {group('From GitHub', 'installed from a repository', fromGithub)}
      {group('From plugins', 'turn a whole plugin off in Plugins', fromPlugins)}
      {!!list?.length && <p class="px-1 text-xs text-muted-foreground">Skills you turn off stay installed but are hidden from {personaName()}. Changes apply from your next message.</p>}
    </div>
  )
}
