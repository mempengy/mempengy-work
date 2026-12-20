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
  addEdge,
  reconnectEdge,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type NodeProps
} from '@xyflow/react'
import dagre from '@dagrejs/dagre'
import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { Code2, Eye, LayoutGrid, Maximize2, Plus, Trash2 } from 'lucide-preact'
import { activeId } from '@/state'
import { markSeen } from '@/docs'
import { artifactTick } from './ArtifactEditor'
import { parseFlow, serializeFlow, type FlowData, type FlowDirection, type FlowEdgeData, type FlowNodeKind } from '../../../shared/flow'
import type { Artifact, ArtifactVersion } from '../../../shared/ipc'
import { cn } from '@/lib/utils'
import { api } from '@/api'
import { errorMessage } from '../../../shared/errors'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Textarea } from './ui/textarea'
import { Modal } from './ui/dialog'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'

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
const NODE_PALETTE: { kind: FlowNodeKind; label: string }[] = [
  { kind: 'default', label: 'Step' },
  { kind: 'input', label: 'Input' },
  { kind: 'decision', label: 'Decision' },
  { kind: 'output', label: 'Output' }
]
const NODE_DRAG_TYPE = 'application/x-pengy-flow-node'

const ago = (t: number) => new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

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
  const { fitView, screenToFlowPosition } = useReactFlow()
  const [has, setHas] = useState(true)
  const [raw, setRaw] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [showSource, setShowSource] = useState(false)
  const [versions, setVersions] = useState<ArtifactVersion[]>([])
  const [editorError, setEditorError] = useState('')
  const [nodeOpen, setNodeOpen] = useState(false)
  const [nodeMode, setNodeMode] = useState<'new' | 'edit'>('new')
  const [nodeDraft, setNodeDraft] = useState<{ id: string; label: string; description: string; kind: FlowNodeKind }>({ id: '', label: '', description: '', kind: 'default' })
  const [newNodePosition, setNewNodePosition] = useState({ x: 0, y: 0 })
  const [editorAnchor, setEditorAnchor] = useState({ x: 0, y: 0 })
  const [edgeDraft, setEdgeDraft] = useState<{ id: string; label: string; animated: boolean } | null>(null)
  const flowRef = useRef<FlowData | null>(null)
  const lastRef = useRef('')
  const saveTimer = useRef<number | undefined>(undefined)
  const pendingSave = useRef<(() => void) | null>(null)
  const canvasRef = useRef<HTMLDivElement>(null)

  const [nodes, setNodes, onNodesChange] = useNodesState<Node<PengyNodeData>>([])
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([])

  const scheduleSave = (nextNodes: Node<PengyNodeData>[], nextEdges: Edge[]) => {
    if (!id || !flowRef.current) return
    const data: FlowData = {
      direction: flowRef.current.direction ?? 'LR',
      nodes: nextNodes.map((n) => ({
        id: n.id,
        label: n.data.label,
        type: n.data.kind,
        description: n.data.description,
        x: Math.round(n.position.x),
        y: Math.round(n.position.y)
      })),
      edges: nextEdges.map((e): FlowEdgeData => ({
        id: e.id,
        source: e.source,
        target: e.target,
        label: typeof e.label === 'string' ? e.label : undefined,
        animated: e.animated || undefined
      }))
    }
    const json = serializeFlow(data)
    flowRef.current = data
    lastRef.current = json
    setRaw(json)
    setSaveError(null)
    clearTimeout(saveTimer.current)
    const persist = () => {
      pendingSave.current = null
      void api.artifacts.save(id, docId, json).then(async () => markSeen(await api.artifacts.list(id))).catch((e) => setSaveError(errorMessage(e)))
    }
    pendingSave.current = persist
    saveTimer.current = window.setTimeout(persist, 450)
  }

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
      setSaveError(null)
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

  const closeEditors = () => {
    setNodeOpen(false)
    setEdgeDraft(null)
  }

  useEffect(() => {
    if (!nodeOpen && !edgeDraft) return
    const dismiss = () => closeEditors()
    window.addEventListener('blur', dismiss)
    document.addEventListener('scroll', dismiss, true)
    return () => {
      window.removeEventListener('blur', dismiss)
      document.removeEventListener('scroll', dismiss, true)
    }
  }, [nodeOpen, edgeDraft])

  useEffect(() => () => {
    clearTimeout(saveTimer.current)
    pendingSave.current?.()
  }, [])

  const onConnect = (connection: Connection) => {
    const next = addEdge({
      ...connection,
      id: crypto.randomUUID(),
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
      style: { strokeWidth: 1.5 }
    }, edges)
    setEdges(next)
    scheduleSave(nodes, next)
  }
  const onReconnect = (oldEdge: Edge, connection: Connection) => {
    const next = reconnectEdge(oldEdge, connection, edges)
    setEdges(next)
    scheduleSave(nodes, next)
  }

  const anchorPopover = (clientX: number, clientY: number) => {
    const bounds = canvasRef.current?.getBoundingClientRect()
    setEditorAnchor({ x: clientX - (bounds?.left ?? 0), y: clientY - (bounds?.top ?? 0) })
  }

  const prepareNode = (kind: FlowNodeKind, position: { x: number; y: number }, clientPosition: { x: number; y: number }) => {
    const typeLabel = NODE_PALETTE.find((item) => item.kind === kind)?.label ?? 'Step'
    setNewNodePosition(position)
    anchorPopover(clientPosition.x, clientPosition.y)
    setNodeDraft({ id: `node_${crypto.randomUUID()}`, label: `${typeLabel} ${nodes.length + 1}`, description: '', kind })
    setNodeMode('new')
    setEditorError('')
    setNodeOpen(true)
  }

  const addNode = () => {
    const bounds = canvasRef.current?.getBoundingClientRect()
    const clientCenter = bounds
      ? { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
      : { x: 0, y: 0 }
    const center = bounds
      ? screenToFlowPosition(clientCenter)
      : { x: 0, y: 0 }
    prepareNode('default', { x: center.x - NODE_W / 2 + nodes.length * 28, y: center.y - NODE_H / 2 + nodes.length * 28 }, clientCenter)
  }

  const edgeAtPoint = (x: number, y: number) => {
    let closest: { id: string; distance: number } | null = null
    const paths = canvasRef.current?.querySelectorAll<SVGPathElement>('.react-flow__edge-path') ?? []
    for (const path of paths) {
      const id = path.closest<SVGGElement>('.react-flow__edge')?.getAttribute('data-id')
      const matrix = path.getScreenCTM()
      if (!id || !matrix) continue
      const length = path.getTotalLength()
      if (length < 80) continue
      for (let at = 32; at < length - 32; at += 8) {
        const point = path.getPointAtLength(at)
        const screenX = matrix.a * point.x + matrix.c * point.y + matrix.e
        const screenY = matrix.b * point.x + matrix.d * point.y + matrix.f
        const distance = Math.hypot(screenX - x, screenY - y)
        if (distance < 22 && (!closest || distance < closest.distance)) closest = { id, distance }
      }
    }
    return closest?.id
  }

  const createDroppedNode = (kind: FlowNodeKind, position: { x: number; y: number }, splitEdgeId?: string) => {
    const id = `node_${crypto.randomUUID()}`
    const node: Node<PengyNodeData> = {
      id,
      type: 'pengy',
      position,
      data: { label: 'New node', kind, direction: flowRef.current?.direction ?? 'LR' }
    }
    let nextEdges = edges
    const split = splitEdgeId ? edges.find((edge) => edge.id === splitEdgeId) : undefined
    if (split) {
      const shared = { ...split, animated: split.animated, selected: false }
      nextEdges = [
        ...edges.filter((edge) => edge.id !== split.id),
        { ...shared, id: crypto.randomUUID(), target: id, targetHandle: undefined, label: split.label },
        { ...shared, id: crypto.randomUUID(), source: id, sourceHandle: undefined, label: undefined }
      ]
    }
    const nextNodes = [...nodes, node]
    setNodes(nextNodes)
    setEdges(nextEdges)
    scheduleSave(nextNodes, nextEdges)
  }

  const onPaletteDragOver = (event: DragEvent) => {
    if (!event.dataTransfer?.types.includes(NODE_DRAG_TYPE)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  const onPaletteDrop = (event: DragEvent) => {
    const kind = event.dataTransfer?.getData(NODE_DRAG_TYPE) as FlowNodeKind | undefined
    if (!kind || !NODE_PALETTE.some((item) => item.kind === kind)) return
    event.preventDefault()
    event.stopPropagation()
    const point = screenToFlowPosition({ x: event.clientX, y: event.clientY })
    const splitEdgeId = edgeAtPoint(event.clientX, event.clientY)
    createDroppedNode(kind, { x: point.x - NODE_W / 2, y: point.y - NODE_H / 2 }, splitEdgeId)
  }

  const editNode = (event: MouseEvent, node: Node<PengyNodeData>) => {
    setEdgeDraft(null)
    anchorPopover(event.clientX, event.clientY)
    setNodeDraft({ id: node.id, label: node.data.label, description: node.data.description ?? '', kind: node.data.kind ?? 'default' })
    setNodeMode('edit')
    setEditorError('')
    setNodeOpen(true)
  }

  const saveNode = () => {
    const label = nodeDraft.label.trim()
    if (!label) return setEditorError('Enter a node label.')
    const data: PengyNodeData = { label, description: nodeDraft.description.trim() || undefined, kind: nodeDraft.kind, direction: flowRef.current?.direction ?? 'LR' }
    const next = nodeMode === 'new'
      ? [...nodes, { id: nodeDraft.id, type: 'pengy', position: newNodePosition, data }]
      : nodes.map((node) => node.id === nodeDraft.id ? { ...node, data } : node)
    setNodes(next)
    scheduleSave(next, edges)
    setNodeOpen(false)
    if (nodeMode === 'new') requestAnimationFrame(() => void fitView({ padding: 0.2, duration: 250 }))
  }

  const deleteNode = () => {
    if (nodes.length <= 1) return setEditorError('A flow must contain at least one node.')
    const nextNodes = nodes.filter((node) => node.id !== nodeDraft.id)
    const nextEdges = edges.filter((edge) => edge.source !== nodeDraft.id && edge.target !== nodeDraft.id)
    setNodes(nextNodes)
    setEdges(nextEdges)
    scheduleSave(nextNodes, nextEdges)
    setNodeOpen(false)
  }

  const saveEdge = () => {
    if (!edgeDraft) return
    const next = edges.map((edge) => edge.id === edgeDraft.id ? { ...edge, label: edgeDraft.label.trim() || undefined, animated: edgeDraft.animated } : edge)
    setEdges(next)
    scheduleSave(nodes, next)
    setEdgeDraft(null)
  }

  const deleteEdge = () => {
    if (!edgeDraft) return
    const next = edges.filter((edge) => edge.id !== edgeDraft.id)
    setEdges(next)
    scheduleSave(nodes, next)
    setEdgeDraft(null)
  }

  const autoLayout = () => {
    if (!flowRef.current) return
    const next = layoutFlow(flowRef.current, true)
    setNodes(next.nodes)
    setEdges(next.edges)
    scheduleSave(next.nodes, next.edges)
    requestAnimationFrame(() => fitView({ padding: 0.2, duration: 300 }))
  }

  const stats = nodes.length ? `${nodes.length} nodes · ${edges.length} connections` : ''

  return (
    <div class="relative flex h-full flex-col">
      {!has && (
        <div class="enter-soft absolute inset-0 z-10 flex flex-col items-center justify-center gap-1 px-8 text-center">
          <div class="text-sm font-medium">This flow was deleted</div>
          <div class="text-xs text-muted-foreground">You can close this tab.</div>
        </div>
      )}
      <div class="flex shrink-0 items-center justify-between border-b bg-muted/30 px-3 py-1.5">
        <span class="text-[11px] text-muted-foreground">{saveError ? `Save failed: ${saveError}` : error ? 'Invalid flow data' : stats || 'Interactive flow'}{!saveError && !error && ' · Drag handles to connect nodes'}</span>
        <div class="flex items-center gap-1">
          {!showSource && !error && <>
            <Button variant="ghost" size="sm" class="h-7 px-2 text-[11px]" disabled={!has} onClick={addNode}><Plus size={12} /> Add node</Button>
            <button type="button" class="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground" onClick={autoLayout} title="Re-run automatic layout"><LayoutGrid size={12} /> Auto-layout</button>
            <button type="button" class="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground" onClick={() => void fitView({ padding: 0.2, duration: 250 })} title="Fit diagram to view"><Maximize2 size={12} /> Fit</button>
          </>}
          <button type="button" class={cn('flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground', showSource && 'bg-accent text-foreground')} onClick={() => setShowSource((v) => !v)} title={showSource ? 'Show canvas' : 'Show JSON'}>
            {showSource ? <Eye size={12} /> : <Code2 size={12} />}{showSource ? 'Canvas' : 'JSON'}
          </button>
        </div>
      </div>
      <div ref={canvasRef} class="relative min-h-0 flex-1" onDragOver={onPaletteDragOver} onDrop={onPaletteDrop}>
        <Popover open={nodeOpen} onOpenChange={setNodeOpen}>
          <PopoverTrigger asChild>
            <button type="button" aria-hidden="true" tabIndex={-1} class="pointer-events-none absolute z-0 size-px opacity-0" style={{ left: editorAnchor.x, top: editorAnchor.y }} />
          </PopoverTrigger>
          <PopoverContent align="start" side="bottom" class="w-80 p-4" onInteractOutside={closeEditors}>
            <div class="mb-3 text-sm font-semibold">{nodeMode === 'new' ? 'Add node' : 'Edit node'}</div>
            <div class="space-y-3">
              <label class="block space-y-1 text-xs font-medium">Label<Input autoFocus value={nodeDraft.label} onInput={(e) => setNodeDraft((draft) => ({ ...draft, label: e.currentTarget.value }))} /></label>
              <label class="block space-y-1 text-xs font-medium">Description<Textarea rows={3} value={nodeDraft.description} onInput={(e) => setNodeDraft((draft) => ({ ...draft, description: e.currentTarget.value }))} /></label>
              <label class="block space-y-1 text-xs font-medium">Type
                <select class="h-9 w-full rounded-md border bg-card px-3 text-[13px]" value={nodeDraft.kind} onChange={(e) => setNodeDraft((draft) => ({ ...draft, kind: e.currentTarget.value as FlowNodeKind }))}>
                  <option value="default">Default</option><option value="input">Input</option><option value="decision">Decision</option><option value="output">Output</option>
                </select>
              </label>
              {editorError && <p class="text-xs text-destructive">{editorError}</p>}
              <div class="flex justify-between gap-2 pt-2">
                {nodeMode === 'edit' ? <Button variant="danger" onClick={deleteNode}><Trash2 size={13} /> Delete node</Button> : <span />}
                <div class="flex gap-2"><Button variant="ghost" onClick={() => setNodeOpen(false)}>Cancel</Button><Button onClick={saveNode}>{nodeMode === 'new' ? 'Add node' : 'Save node'}</Button></div>
              </div>
            </div>
          </PopoverContent>
        </Popover>
        <Popover open={!!edgeDraft} onOpenChange={(open) => !open && setEdgeDraft(null)}>
          <PopoverTrigger asChild>
            <button type="button" aria-hidden="true" tabIndex={-1} class="pointer-events-none absolute z-0 size-px opacity-0" style={{ left: editorAnchor.x, top: editorAnchor.y }} />
          </PopoverTrigger>
          <PopoverContent align="start" side="bottom" class="w-72 p-4" onInteractOutside={closeEditors}>
            <div class="mb-3 text-sm font-semibold">Edit connection</div>
            {edgeDraft && <div class="space-y-3">
              <label class="block space-y-1 text-xs font-medium">Label<Input autoFocus value={edgeDraft.label} placeholder="Optional" onInput={(e) => setEdgeDraft((draft) => draft && ({ ...draft, label: e.currentTarget.value }))} /></label>
              <label class="flex items-center gap-2 text-xs"><input type="checkbox" checked={edgeDraft.animated} onChange={(e) => setEdgeDraft((draft) => draft && ({ ...draft, animated: e.currentTarget.checked }))} /> Animate connection</label>
              <div class="flex justify-between gap-2 pt-2"><Button variant="danger" onClick={deleteEdge}><Trash2 size={13} /> Delete connection</Button><div class="flex gap-2"><Button variant="ghost" onClick={() => setEdgeDraft(null)}>Cancel</Button><Button onClick={saveEdge}>Save connection</Button></div></div>
            </div>}
          </PopoverContent>
        </Popover>
        {showSource || error ? (
          <div class="scroll-y h-full p-4">
            {error && <div class="mb-3 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</div>}
            <pre class="overflow-auto rounded-lg border bg-muted/40 p-3 font-mono text-[11px] leading-5 select-text"><code>{raw}</code></pre>
          </div>
        ) : (
          <>
          <div class="absolute left-3 top-3 z-10 rounded-lg border bg-popover/95 p-2 shadow-sm">
            <div class="mb-1.5 px-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">Drop on canvas · drop on a line to insert</div>
            <div class="flex gap-1">
              {NODE_PALETTE.map((item) => <button key={item.kind} type="button" draggable disabled={!has} onDragStart={(event) => {
                event.dataTransfer?.setData(NODE_DRAG_TYPE, item.kind)
                if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy'
              }} class="cursor-grab rounded-md border bg-card px-2 py-1 text-[11px] transition-colors hover:bg-accent active:cursor-grabbing disabled:opacity-50">{item.label}</button>)}
            </div>
          </div>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onReconnect={onReconnect}
            onMoveStart={closeEditors}
            onNodeClick={(event, node) => editNode(event, node as Node<PengyNodeData>)}
            onEdgeClick={(event, edge) => {
              setNodeOpen(false)
              anchorPopover(event.clientX, event.clientY)
              setEdgeDraft({ id: edge.id, label: typeof edge.label === 'string' ? edge.label : '', animated: !!edge.animated })
            }}
            onNodeDragStop={(_event, _node, allNodes) => scheduleSave(allNodes as Node<PengyNodeData>[], edges)}
            nodesDraggable
            nodesConnectable
            elementsSelectable
            edgesReconnectable
            deleteKeyCode={null}
            fitView
            proOptions={{ hideAttribution: true }}
            className={cn('bg-background', dark && 'dark')}
          >
            <Background gap={20} size={1} />
            <Controls showInteractive={false} />
            <MiniMap pannable zoomable className="!bg-card !border !rounded-md" />
          </ReactFlow>
          </>
        )}
      </div>
      {flowHistoryOpen.value && (
        <div class="enter-soft absolute right-3 top-10 z-20 w-64 rounded-lg border bg-popover p-1 shadow-lg">
          <div class="px-2 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">Earlier versions</div>
          {versions.length === 0 && <div class="px-2 py-2 text-xs text-muted-foreground">No earlier versions yet.</div>}
          <div class="max-h-64 overflow-auto">
            {versions.map((version) => <button key={version.id} class="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent" onClick={async () => {
              if (!id) return
              clearTimeout(saveTimer.current)
              pendingSave.current = null
              const restored = await api.artifacts.restore(id, docId, version.id)
              flowHistoryOpen.value = false
              lastRef.current = ''
              applyArtifact(restored)
              markSeen(await api.artifacts.list(id))
            }}><span>Version {version.version}</span><span class="text-muted-foreground">{ago(version.at)}</span></button>)}
          </div>
        </div>
      )}
    </div>
  )
}

/** Editable React Flow editor for `kind: 'flow'` artifacts. */
export function FlowEditor({ dark, docId }: { dark: boolean; docId: number }) {
  return (
    <ReactFlowProvider>
      <FlowCanvas dark={dark} docId={docId} />
    </ReactFlowProvider>
  )
}
