import { Suspense, lazy } from 'preact/compat'
import { useEffect, useRef, useState } from 'preact/hooks'
import { activeId } from '@/state'
import { docList } from '@/docs'
import { api } from '@/api'
import { Button } from './ui/button'
import { ArtifactMeta } from './ArtifactMeta'
import { CommentsPanel, loadComments } from './Comments'
import { goToCell } from './office/cell-ref'
import { goToSlide, slidePlace, type SlidePlace } from './office/slide-ref'
import { artifactTick, setOfficeAnswer, setOfficeFlush } from './editor-state'
import { officeMeta } from './rightpane/office-meta'
import type { PaneLive, PaneProps, SaveState } from './office/types'
import type { OfficeLiveRequest } from '../../../shared/office'
import { personaName } from '../state'

// Each editor is a large download (an engine and fonts), so only the format being opened is loaded.
const PANES = {
  pptx: lazy(() => import('./office/PptxPane')),
  xlsx: lazy(() => import('./office/XlsxPane'))
}

interface Loaded { bytes: Uint8Array; version: number; place?: SlidePlace }

/**
 * The pane for an `office` artifact. The file lives in the store; the editor opens it, autosaves the user's changes back, and reopens it
 * when the agent replaces it. Changes the user has not saved yet are never thrown away silently: the pane offers the reload instead.
 */
export function OfficeEditor({ docId, dark }: { docId: number; dark: boolean }) {
  const tid = activeId.value
  const tick = artifactTick.value
  const meta = docList.value.find((d) => d.id === docId)
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [missing, setMissing] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [empty, setEmpty] = useState(false)
  const [epoch, setEpoch] = useState(0) // bumped to open the same version again, after the file was replaced from here
  const saveNow = useRef<(() => Promise<void>) | null>(null)
  const dirtyRef = useRef(false)
  const live = useRef<PaneLive | null>(null)
  /** Whether what the next save holds includes a change of the user's. */
  const userEdited = useRef(false)
  const saving = useRef<Promise<void>>(Promise.resolve())

  // Comments on cells and slides are the same threads documents use; the agent can see, answer and act on them.
  const sheet = meta?.format === 'xlsx' || meta?.format === 'pptx'
  useEffect(() => { if (sheet) void loadComments(tid, docId) }, [sheet, tid, docId, tick])

  const open = async () => {
    if (!tid) return
    const [bytes, a] = await Promise.all([api.artifacts.getBytes(tid, docId), api.artifacts.get(tid, docId)])
    if (!bytes || !a) return setMissing(true)
    setMissing(false)
    setEmpty(false)
    setEpoch((n) => n + 1)
    dirtyRef.current = false
    userEdited.current = false
    setDirty(false)
    // Opening the same deck again keeps the user on their slide. Read now, while the old editor is still up.
    const place = loaded && a.format === 'pptx' ? slidePlace() : undefined
    setLoaded({ bytes, version: a.version, place })
  }

  // First open, and again when the agent changes the file. A save by the user does not change the version, so it never reloads itself.
  // With unsaved edits it waits (the banner offers the choice); once they are saved it catches up. Both files stay in the version history.
  // The list of artifacts can trail a change merged into the open editor, so only a newer version counts.
  const behind = loaded !== null && !!meta && meta.version > loaded.version
  useEffect(() => {
    if (!tid) return
    if (!loaded || (behind && !dirtyRef.current)) void open()
  }, [tid, docId, tick, loaded === null, behind, dirty])

  // The saved file goes to the store; the main process makes its text rendering from it.
  const save = (bytes: Uint8Array) => {
    if (!tid) return
    const byUser = userEdited.current
    userEdited.current = false
    saving.current = api.artifacts.saveBytes(tid, docId, bytes, byUser).catch((e) => {
      userEdited.current ||= byUser // credited with the next save
      throw e
    })
  }

  useEffect(() => {
    setOfficeAnswer(async (r) => {
      const pane = live.current
      if (r.docId !== docId || !pane || !loaded) return null
      if (r.op === 'begin') {
        // The main process reads the stored file next, so what the user typed has to be in it.
        if (dirtyRef.current) await saveNow.current?.()
        await saving.current
        return pane.begin()
      }
      if (!(await pane.apply(r.change))) return false
      setLoaded({ ...loaded, version: r.version })
      return true
    })
    return () => void setOfficeAnswer(null)
  }, [docId, loaded])

  const onState: PaneProps['onState'] = (s: SaveState, error) => {
    const d = s === 'dirty' || s === 'saving' || s === 'error'
    dirtyRef.current = d
    setDirty(d)
    setSaveError(s === 'error' ? error?.message ?? 'Could not save.' : '')
  }

  useEffect(() => {
    setOfficeFlush(async () => {
      if (dirtyRef.current) await saveNow.current?.().catch(() => undefined)
    })
    return () => {
      // Leaving the tab drops what autosave has not written yet, so write it now.
      if (dirtyRef.current) void saveNow.current?.().catch(() => undefined)
      setOfficeFlush(null)
    }
  }, [])

  const m = officeMeta(meta?.format)
  if (missing) return <Centered icon={<m.icon size={28} />} title={meta?.title ?? m.noun} text="No file is stored for this artifact." />
  if (loaded && !meta?.format) return <Centered icon={<m.icon size={28} />} title={meta?.title ?? 'File'} text="This file type can no longer be opened here. Word documents are now written as Documents." />
  if (!loaded || !meta?.format) return <Centered title="Opening…" />
  const Pane = PANES[meta.format]

  return (
    <div class="flex h-full flex-col">
      {behind && dirty && (
        <div class="flex items-center gap-2 border-b bg-amber-500/10 px-3 py-1.5 text-xs">
          <span class="flex-1">{personaName()} changed this file while you have unsaved edits.</span>
          <Button size="sm" variant="outline" onClick={() => void open()}>Reload (discard my edits)</Button>
        </div>
      )}
      {empty && meta.format === 'pptx' && (
        <div class="flex items-center gap-2 border-b bg-amber-500/10 px-3 py-1.5 text-xs">
          <span class="flex-1">This presentation has no slides. You can undo the delete, or start over with one blank slide.</span>
          <Button
            size="sm"
            variant="outline"
            onClick={async () => {
              if (!tid) return
              await api.artifacts.saveBytes(tid, docId, await api.office.blank('pptx'))
              await open()
            }}
          >
            Start with a blank slide
          </Button>
        </div>
      )}
      {saveError && <div class="border-b bg-destructive/10 px-3 py-1.5 text-xs text-destructive">Could not save: {saveError}</div>}
      <div class="relative min-h-0 flex-1">
        <Suspense fallback={<Centered title="Opening…" />}>
          <Pane
            key={`${meta.format}:${docId}:${epoch}`}
            file={loaded.bytes}
            artifactId={docId}
            place={loaded.place}
            dark={dark}
            onSave={save}
            onState={onState}
            onUserEdit={() => (userEdited.current = true)}
            onEmpty={setEmpty}
            onLive={(l) => (live.current = l)}
            comment={tid ? { threadId: tid, docId } : undefined}
            onReady={(fn) => {
              saveNow.current = fn // kept until the next editor replaces it, so leaving the tab can still save
            }}
          />
        </Suspense>
        {sheet && <CommentsPanel id={tid} doc={docId} onJump={(c) => (meta?.format === 'pptx' ? goToSlide(c.quote) : void goToCell(c.quote))} empty={meta?.format === 'pptx' ? 'Use the comment button to comment on the slide.' : 'Select a cell and use the comment button to leave a comment.'} />}
      </div>
      <div class="flex h-6 shrink-0 items-center justify-end border-t bg-muted/30 px-3">
        <ArtifactMeta docId={docId} align="end" side="top" />
      </div>
    </div>
  )
}

function Centered({ icon, title, text }: { icon?: preact.ComponentChildren; title: string; text?: string }) {
  return (
    <div class="flex h-full flex-col items-center justify-center gap-2 px-8 text-center text-sm text-muted-foreground">
      {icon}
      <div class="font-medium text-foreground">{title}</div>
      {text && <div>{text}</div>}
    </div>
  )
}
