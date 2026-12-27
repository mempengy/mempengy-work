/**
 * What a feature with capabilities (see `CAPABILITIES`) may give the app beyond a plain one's parts. The ids below are the only ones
 * granted any: adding one is a reviewed change, and `tests/architecture.test.ts` keeps the list and the manifests in step.
 */
import type { Capability } from '@mempengy/shared/contrib';
import type { FirstPartyFeature } from '../first-party';

/** The parts a feature with capabilities gives, without its id. */
export type PrivilegedParts = Omit<FirstPartyFeature, 'id'>;

/** The capability each part needs. A part with none is open to every feature. */
const NEEDS: Partial<Record<keyof PrivilegedParts, Capability>> = {
  actorOf: 'participants',
  people: 'participants',
  isNameTaken: 'participants',
  claiming: 'claims',
  agentExtension: 'agent-extension',
  hooks: 'full-hooks',
  threadHooks: 'full-hooks',
  start: 'runs',
  workspaceOf: 'runs',
  workingWindowId: 'runs',
  workingTabFrame: 'runs'
};

/** The parts the feature may give: those that need nothing, and those whose capability its manifest declares. */
export function grantedParts(declared: readonly Capability[], parts: PrivilegedParts): { granted: PrivilegedParts; refused: string[] } {
  const granted: Record<string, unknown> = {};
  const refused: string[] = [];
  for (const [name, part] of Object.entries(parts)) {
    const needed = NEEDS[name as keyof PrivilegedParts];
    if (!needed || declared.includes(needed)) {
      granted[name] = part;
    } else {
      refused.push(name);
    }
  }

  return { granted: granted as PrivilegedParts, refused };
}
