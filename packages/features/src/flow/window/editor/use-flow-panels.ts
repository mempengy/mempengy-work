import { useEffect, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import type { FlowNodeKind } from '@mempengy/shared/features/flow/common/flow';

export type NodeDraft = { id: string; label: string; description: string; kind: FlowNodeKind };
export type EdgeDraft = { id: string; label: string; animated: boolean };
export type FlowPanels = ReturnType<typeof useFlowPanels>;

/** What is open for editing: an inline rename, the node popover or the connection popover. */
export function useFlowPanels(canvasRef: RefObject<HTMLElement | null>) {
  const [nodeOpen, setNodeOpen] = useState(false);
  const [nodeDraft, setNodeDraft] = useState<NodeDraft>({ id: '', label: '', description: '', kind: 'default' });
  const [editorAnchor, setEditorAnchor] = useState({ x: 0, y: 0 });
  const [edgeDraft, setEdgeDraft] = useState<EdgeDraft | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editorError, setEditorError] = useState('');

  const closeEditors = () => {
    setNodeOpen(false);
    setEdgeDraft(null);
  };

  useEffect(() => {
    if (!nodeOpen && !edgeDraft) {
      return;
    }

    const dismiss = () => closeEditors();
    // Only a scroll that moves the chart leaves the popover off its node: not the chat beside it, or another split pane.
    const dismissOnScroll = (e: Event) => {
      if (e.target instanceof Node && e.target.contains(canvasRef.current)) {
        closeEditors();
      }
    };

    window.addEventListener('blur', dismiss);
    document.addEventListener('scroll', dismissOnScroll, true);

    return () => {
      window.removeEventListener('blur', dismiss);
      document.removeEventListener('scroll', dismissOnScroll, true);
    };
  }, [nodeOpen, edgeDraft, canvasRef]);

  return {
    nodeOpen,
    setNodeOpen,
    nodeDraft,
    setNodeDraft,
    editorAnchor,
    setEditorAnchor,
    edgeDraft,
    setEdgeDraft,
    editingId,
    setEditingId,
    editorError,
    setEditorError,
    closeEditors
  };
}
