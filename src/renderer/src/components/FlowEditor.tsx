import '@xyflow/react/dist/style.css'
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps
} from '@xyflow/react'
import dagre from '@dagrejs/dagre'
import { signal } from '@preact/signals'
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Code2, Eye, LayoutGrid, Maximize2 } from 'lucide-preact'
import { activeId } from '@/state'
import { markSeen } from '@/docs'
import { artifactTick } from './ArtifactEditor'
import { parseFlow, serializeFlow, type FlowData, type FlowDirection, type FlowNodeKind } from '../../../shared/flow'
import type { Artifact, ArtifactVersion } from '../../../shared/ipc'
import { cn } from '@/lib/utils'
import { api } from '@/api'
import { errorMessage } from '../../../shared/errors'

export const flowHistoryOpen = signal(false)

/** Download the active flow artifact as a .json file. */
export async function downloadFlow(docId: number) {
  const id = activeId.value
  if (!id) return
  const a = await api.artifacts.get(id, docId)
  if (!a) return
  const url = URL.createObjectURL(new Blob([a.markdown], { type: 'application/json' }))
  const el = document.createElement('a')
  el.href = url
  el.download = `${a.title.replace(/[^\w .-]+/g, '').trim() || 'flow'}.json`
  el.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const NODE_W = 200
const NODE_H = 68

const targetPos = (dir: FlowDirection) =>
  dir === 'LR' ? Position.Left : dir === 'RL' ? Position.Right : dir === 'BT' ? Position.Bottom : Position.Top
const sourcePos = (dir: FlowDirection) =>
  dir === 'LR' ? Position.Right : dir === 'RL' ? Position.Left : dir === 'BT' ? Position.Top : Position.Bottom

interface PengyNodeData extends Record<string, unknown> {
  label: string
  description?: string
  kind: FlowNodeKind
  direction: FlowDirection
}

function PengyNode({ data, selected }: NodeProps<Node<PengyNodeData>>) {
  const kind = data.kind ?? 'default'
  const dir = data.direction ?? 'LR'
  return (
    <div
      class={cn(
        'min-w-[160px] max-w-[240px] rounded-lg border bg-card px-3.5 py-2.5 text-card-foreground shadow-sm transition-shadow',
        kind === 'input' && 'border-primary/60 bg-primary/5',
        kind === 'output' && 'border-success/60 bg-success/5',
        kind === 'decision' && 'border-warning/70 bg-warning/10',
        selected && 'ring-2 ring-primary/40'
      )}
    >
      <Handle type="target" position={targetPos(dir)} class="!size-2 !border-card !bg-muted-foreground/60" />
      <div class="text-xs font-medium leading-snug">{data.label}</div>
      {data.description && <div class="mt-0.5 text-[11px] leading-snug text-muted-foreground">{data.description}</div>}
      <Handle type="source" position={sourcePos(dir)} class="!size-2 !border-card !bg-muted-foreground/60" />
    </div>
  )
}

const nodeTypes = { pengy: PengyNode }

function layoutFlow(data: FlowData, force = false): { nodes: Node<PengyNodeData>[]; edges: Edge[] } {
  const dir: FlowDirection = data.direction ?? 'LR'
  const needsLayout = force || data.nodes.some((n) => n.x === undefined || n.y === undefined)
  const posMap = new Map<string, { x: number; y: number }>()

  if (needsLayout) {
    const g = new dagre.graphlib.Graph()
    g.setDefaultEdgeLabel(() => ({}))
    g.setGraph({ rankdir: dir, nodesep: 48, ranksep: 72, marginx: 24, marginy: 24 })
    for (const n of data.nodes) g.setNode(n.id, { width: NODE_W, height: NODE_H })
    for (const e of data.edges) g.setEdge(e.source, e.target)
    dagre.layout(g)
    for (const n of data.nodes) {
      const p = g.node(n.id)
      if (p) posMap.set(n.id, { x: Math.round(p.x - NODE_W / 2), y: Math.round(p.y - NODE_H / 2) })
    }
  }

  const nodes: Node<PengyNodeData>[] = data.nodes.map((n) => {
    const computed = posMap.get(n.id)
    const position = !force && n.x !== undefined && n.y !== undefined ? { x: n.x, y: n.y } : (computed ?? { x: 0, y: 0 })
    return {
      id: n.id,
      type: 'pengy',
      position,
      data: { label: n.label, description: n.description, kind: n.type ?? 'default', direction: dir }
    }
  })

  const edges: Edge[] = data.edges.map((e, i) => ({
    id: e.id ?? `e_${e.source}_${e.target}_${i}`,
    source: e.source,
    target: e.target,
    label: e.label,
    animated: e.animated,
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
    style: { strokeWidth: 1.5 }
  }))

  return { nodes, edges }
}

const ago = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

function FlowCanvas({ dark, docId }: { dark: boolean; docId: number }) {
  const id = activeId.value
  const tick = artifactTick.value
  const { fitView } = useReactFlow()
  const [has, setHas] = useState(true)
  const [raw, setRaw] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [showSource, setShowSource] = useState(false)
  const [versions, setVersions] = useState<ArtifactVersion[]>([])
  const flowRef = useRef<FlowData | null>(null)
  const lastRef = useRef('')
  const timerRef = useRef<number | undefined>(undefined)

  const [nodes, setNodes, onNodesChange] = useNodesState<Node<PengyNodeData>>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([])

  const applyArtifact = (a: Artifact | null) => {
    setHas(!!a)
    if (!a) {
      flowRef.current = null
      lastRef.current = ''
      setRaw('')
      setNodes([])
      setEdges([])
      return
    }
    if (a.markdown === lastRef.current) return
    lastRef.current = a.markdown
    setRaw(a.markdown)
    try {
      const parsed = parseFlow(a.markdown)
      flowRef.current = parsed
      const next = layoutFlow(parsed, false)
      setNodes(next.nodes)
      setEdges(next.edges)
      setError(null)
      requestAnimationFrame(() => fitView({ padding: 0.2, duration: 250 }))
    } catch (e) {
      setError(errorMessage(e))
      flowRef.current = null
      setNodes([])
      setEdges([])
    }
  }

  useEffect(() => {
    if (!id) return void applyArtifact(null)
    let dead = false
    void api.artifacts.get(id, docId).then((a) => {
      if (!dead) applyArtifact(a)
    })
    return () => {
      dead = true
    }
  }, [id, docId, tick])

  useEffect(() => {
    if (flowHistoryOpen.value && id) void api.artifacts.versions(id, docId).then(setVersions)
  }, [flowHistoryOpen.value, id, docId, tick])

  useEffect(() => () => clearTimeout(timerRef.current), [])

  const persistPositions = (curNodes: Node<PengyNodeData>[]) => {
    if (!id || !flowRef.current) return
    const pos = new Map(curNodes.map((n) => [n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) }]))
    const nextData: FlowData = {
      ...flowRef.current,
      nodes: flowRef.current.nodes.map((n) => {
        const p = pos.get(n.id)
        return p ? { ...n, x: p.x, y: p.y } : n
      })
    }
    flowRef.current = nextData
    const json = serializeFlow(nextData)
    if (json === lastRef.current) return
    lastRef.current = json
    setRaw(json)
    void api.artifacts.save(id, docId, json).then(async () => {
      markSeen(await api.artifacts.list(id))
    })
  }

  const scheduleSave = (curNodes: Node<PengyNodeData>[]) => {
    clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => persistPositions(curNodes), 600)
  }

  const autoLayout = () => {
    if (!flowRef.current) return
    const next = layoutFlow(flowRef.current, true)
    setNodes(next.nodes)
    setEdges(next.edges)
    scheduleSave(next.nodes)
    requestAnimationFrame(() => fitView({ padding: 0.2, duration: 300 }))
  }

  const stats = useMemo(
    () => (flowRef.current ? `${flowRef.current.nodes.length} nodes · ${flowRef.current.edges.length} edges` : ''),
    [nodes.length, edges.length, raw]
  )

  return (
    <div class="relative flex h-full flex-col">
      {!has && (
        <div class="enter-soft absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">This flow was deleted</div>
          <div class="text-xs text-muted-foreground">You can close this tab.</div>
        </div>
      )}
      <div class="flex shrink-0 items-center justify-between border-b bg-muted/30 px-3 py-1.5">
        <span class="text-[11px] text-muted-foreground">{error ? 'Invalid flow data' : stats || 'Interactive flow'}</span>
        <div class="flex items-center gap-1">
          {!showSource && !error && (
            <>
              <button
                type="button"
                class="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={autoLayout}
                title="Re-run automatic layout"
              >
                <LayoutGrid size={12} /> Auto-layout
              </button>
              <button
                type="button"
                class="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={() => void fitView({ padding: 0.2, duration: 250 })}
                title="Fit diagram to view"
              >
                <Maximize2 size={12} /> Fit
              </button>
            </>
          )}
          <button
            type="button"
            class={cn('flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground', showSource && 'bg-accent text-foreground')}
            onClick={() => setShowSource((v) => !v)}
            title={showSource ? 'Show canvas' : 'Show JSON'}
          >
            {showSource ? <Eye size={12} /> : <Code2 size={12} />}
            {showSource ? 'Canvas' : 'JSON'}
          </button>
        </div>
      </div>
      <div class="relative min-h-0 flex-1">
        {showSource || error ? (
          <div class="scroll-y h-full p-4">
            {error && <div class="mb-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</div>}
            <pre class="overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-[11px] leading-5 select-text">
              <code>{raw}</code>
            </pre>
          </div>
        ) : (
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onNodeDragStop={(_e, _n, allNodes) => scheduleSave(allNodes as Node<PengyNodeData>[])}
            fitView
            proOptions={{ hideAttribution: true }}
            className={cn('bg-background', dark && 'dark')}
          >
            <Background gap={20} size={1} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable className="!bg-card !border !rounded-md" />
          </ReactFlow>
        )}
      </div>
      {flowHistoryOpen.value && (
        <div class="enter-soft absolute right-3 top-10 z-20 w-64 rounded-lg border bg-popover p-1 shadow-lg">
          <div class="px-2 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Earlier versions</div>
          {versions.length === 0 && <div class="px-2 py-2 text-xs text-muted-foreground">No earlier versions yet.</div>}
          <div class="max-h-64 overflow-auto">
            {versions.map((v) => (
              <button
                key={v.id}
                class="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
                onClick={async () => {
                  if (!id) return
                  const a = await api.artifacts.restore(id, docId, v.id)
                  flowHistoryOpen.value = false
                  lastRef.current = ''
                  applyArtifact(a)
                }}
              >
                <span>Version {v.version}</span>
                <span class="text-muted-foreground">{ago(v.at)}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/** Interactive React Flow editor for `kind: 'flow'` artifacts. */
export function FlowEditor({ dark, docId }: { dark: boolean; docId: number }) {
  return (
    <ReactFlowProvider>
      <FlowCanvas dark={dark} docId={docId} />
    </ReactFlowProvider>
  )
}
