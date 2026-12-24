import { tool } from 'langchain';
import { z } from 'zod';
import { applyFlowOps, flowLinkMarker, parseFlow, serializeFlow, type FlowNodeData } from '../../../shared/flow';
import { safe } from './tool-helpers';
import { titleArg, authorArg, replaceArg, baseVersionArg, idArg, flowNodeArg, flowEdgeArg, flowOpArg } from './artifact-args';
import type { ArtifactSession } from './artifact-session';

function flowCreateTool(session: ArtifactSession) {
  const { store, taskOf, guardReplace, creating, replaceGuard } = session;

  return tool(
    safe(async ({ title, direction, nodes, edges, replace, author }, cfg) => {
      const json = serializeFlow({ direction, nodes, edges });
      const taskId = taskOf(cfg);
      const fills = guardReplace(taskId, { title, kind: 'flow', replace, edit: 'flow_update' });
      const before = store.list(taskId).length;
      const artifact = store.create(taskId, title, json, {
        kind: 'flow',
        ...creating(cfg, taskId, author, fills),
        guard: replaceGuard(cfg, title, 'flow')
      });
      const made = store.list(taskId).length > before;

      return `${made ? 'Created' : 'Replaced'} flow artifact #${artifact.id} "${artifact.title}" (version ${artifact.version}). Link it in chat or a doc with ${flowLinkMarker(artifact.id, artifact.title)} on its own line.`;
    }),
    {
      name: 'flow_create',
      description:
        'Create an interactive React Flow diagram artifact (nodes and edges with automatic layout). Users can pan, zoom, drag, add, and edit nodes and create or edit connections. You do not need to supply x/y coordinates. Link it in chat or in a doc by placing [[flow:<id>|<title>]] on its own line; chat renders a compact link and docs render a preview card.',
      schema: z.object({
        title: titleArg('Short diagram title'),
        replace: replaceArg,
        author: authorArg,
        direction: z.enum(['LR', 'TB', 'RL', 'BT']).optional().describe('Layout direction (default LR)'),
        nodes: z.array(flowNodeArg).min(1),
        edges: z.array(flowEdgeArg).default([])
      })
    }
  );
}

function flowUpdateTool(session: ArtifactSession) {
  const { store, taskOf, actorFor, pageRule, guard } = session;

  return tool(
    safe(async ({ artifact_id, title, direction, nodes, edges, reset_layout, base_version }, cfg) => {
      const taskId = taskOf(cfg);
      const cur = store.resolve(taskId, artifact_id);
      if (!cur) {
        throw new Error('There is no flow artifact yet. Call flow_create first.');
      }

      if (cur.kind !== 'flow') {
        throw new Error(`Artifact #${cur.id} "${cur.title}" is a doc, not a flow. Use artifact_edit for docs.`);
      }

      pageRule(cfg, cur.id);
      const prevPos = new Map<string, { x?: number; y?: number }>();
      if (!reset_layout) {
        try {
          for (const node of parseFlow(cur.markdown).nodes) {
            prevPos.set(node.id, { x: node.x, y: node.y });
          }
        } catch {
          // ignore malformed prior payload
        }
      }

      const mergedNodes = nodes.map((node: FlowNodeData) => {
        const old = prevPos.get(node.id);

        return old && old.x !== undefined && old.y !== undefined ? { ...node, x: old.x, y: old.y } : node;
      });
      const json = serializeFlow({ direction, nodes: mergedNodes, edges });
      const next = store.write(taskId, cur.id, {
        title,
        markdown: json,
        kind: 'flow',
        actor: actorFor(cfg),
        baseVersion: base_version,
        guard: guard.forWrite(cfg, cur.id)
      });

      return `Updated flow artifact #${next.id} "${next.title}" (version ${next.version}). Link it in chat or a doc with ${flowLinkMarker(next.id, next.title)} on its own line.`;
    }),
    {
      name: 'flow_update',
      description:
        'Update an existing flow artifact. Existing node positions are kept for nodes with matching ids unless reset_layout is true. To change a few nodes or edges, use flow_patch instead.',
      schema: z.object({
        artifact_id: idArg,
        title: z.string().optional(),
        direction: z.enum(['LR', 'TB', 'RL', 'BT']).optional(),
        nodes: z.array(flowNodeArg).min(1),
        edges: z.array(flowEdgeArg).default([]),
        reset_layout: z.boolean().optional().describe('Set true to recompute automatic layout for all nodes'),
        base_version: baseVersionArg
      })
    }
  );
}

function flowPatchTool(session: ArtifactSession) {
  const { store, taskOf, actorFor, guard } = session;

  return tool(
    safe(async ({ artifact_id, ops }, cfg) => {
      const taskId = taskOf(cfg);
      const cur = store.resolve(taskId, artifact_id);
      if (!cur) {
        throw new Error('There is no flow artifact yet. Call flow_create first.');
      }

      if (cur.kind !== 'flow') {
        throw new Error(`Artifact #${cur.id} "${cur.title}" is a ${cur.kind}, not a flow.`);
      }

      // Read, change and write with nothing in between, so the flow cannot change under the patch.
      const json = serializeFlow(applyFlowOps(parseFlow(cur.markdown), ops));
      const next = store.write(taskId, cur.id, { markdown: json, kind: 'flow', actor: actorFor(cfg), guard: guard.forWrite(cfg, cur.id) });
      guard.takeChanged(cfg, cur.markdown, next);

      return `Patched flow artifact #${next.id} "${next.title}" with ${ops.length} change${ops.length === 1 ? '' : 's'} (version ${next.version}). Link it in chat or a doc with ${flowLinkMarker(next.id, next.title)} on its own line.`;
    }),
    {
      name: 'flow_patch',
      description:
        'Change a few nodes or edges of a flow artifact without resending the whole flow. Changes apply in order; if one cannot apply, none is made and the message says which. Removing a node also removes its edges. Other nodes keep their positions.',
      schema: z.object({ artifact_id: idArg, ops: z.array(flowOpArg).min(1) })
    }
  );
}

export function artifactFlowTools(session: ArtifactSession) {
  return [flowCreateTool(session), flowUpdateTool(session), flowPatchTool(session)];
}
