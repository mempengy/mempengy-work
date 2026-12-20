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
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps
} from '@xyflow/react'
import dagre from '@dagrejs/dagre'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Code2, Eye, Maximize2 } from 'lucide-preact'
import { activeId } from '@/state'
import { artifactTick } from './ArtifactEditor'
import { parseFlow, type FlowData, type FlowDirection, type FlowNodeKind } from '../../../shared/flow'
import type { Artifact } from '../../../shared/ipc'
import { cn } from '@/lib/utils'
import { api } from '@/api'
import { errorMessage } from '../../../shared/errors'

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

function FlowCanvas({ dark, docId }: { dark: boolean; docId: number }) {
  const id = activeId.value
  const tick = artifactTick.value
  const { fitView } = useReactFlow()
  const [has, setHas] = useState(true)
  const [raw, setRaw] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [showSource, setShowSource] = useState(false)
  const lastRef = useRef('')

  const [nodes, setNodes] = useState<Node<PengyNodeData>[]>([])
  const [edges, setEdges] = useState<Edge[]>([])

  const applyArtifact = (a: Artifact | null) => {
    setHas(!!a)
    if (!a) {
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
      const next = layoutFlow(parsed, false)
      setNodes(next.nodes)
      setEdges(next.edges)
      setError(null)
      requestAnimationFrame(() => fitView({ padding: 0.2, duration: 250 }))
    } catch (e) {
      setError(errorMessage(e))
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

  const stats = nodes.length ? `${nodes.length} nodes · ${edges.length} edges` : ''

  return (
    <div class="relative flex h-full flex-col">
      {!has && (
        <div class="enter-soft absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">This flow was deleted</div>
          <div class="text-xs text-muted-foreground">You can close this tab.</div>
        </div>
      )}
      <div class="flex shrink-0 items-center justify-between border-b bg-muted/30 px-3 py-1.5">
        <span class="text-[11px] text-muted-foreground">{error ? 'Invalid flow data' : stats || 'Flow diagram'}</span>
        <div class="flex items-center gap-1">
          {!showSource && !error && (
            <button
                type="button"
                class="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={() => void fitView({ padding: 0.2, duration: 250 })}
                title="Fit diagram to view"
              >
                <Maximize2 size={12} /> Fit
            </button>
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
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={false}
            edgesReconnectable={false}
            deleteKeyCode={null}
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
    </div>
  )
}

/** Read-only React Flow viewer for `kind: 'flow'` artifacts. */
export function FlowEditor({ dark, docId }: { dark: boolean; docId: number }) {
  return (
    <ReactFlowProvider>
      <FlowCanvas dark={dark} docId={docId} />
    </ReactFlowProvider>
  )
}
