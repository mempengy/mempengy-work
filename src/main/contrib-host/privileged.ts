/**
 * What a feature with capabilities (see `CAPABILITIES`) may give the app beyond a plain one's parts. The ids below are the only ones
 * granted any: adding one is a reviewed change, and `tests/architecture.test.ts` keeps the list and the manifests in step.
 */
import type { Capability } from '../../shared/contrib';
import type { FirstPartyFeature } from '../first-party';

export const PRIVILEGED_FEATURES: readonly string[] = ['huddle'];

/** The parts a privileged feature gives, without its id. */
export type PrivilegedParts = Omit<FirstPartyFeature, 'id'>;

/** The capability each part needs. A part with none is open to every feature. */
const NEEDS: Partial<Record<keyof PrivilegedParts, Capability>> = {
  actorOf: 'participants',
  people: 'participants',
  isReservedName: 'participants',
  claiming: 'claims',
  agentExtension: 'agent-extension',
  hooks: 'full-hooks',
  threadHooks: 'full-hooks',
  start: 'runs'
};

/** The parts the feature may give: all of them when it is on the list and declares what they need, else the ones that need nothing. */
export function grantedParts(id: string, declared: readonly Capability[], parts: PrivilegedParts): { granted: PrivilegedParts; refused: string[] } {
  const isListed = PRIVILEGED_FEATURES.includes(id);
  const granted: Record<string, unknown> = {};
  const refused: string[] = [];
  for (const [name, part] of Object.entries(parts)) {
    const needed = NEEDS[name as keyof PrivilegedParts];
    if (!needed || (isListed && declared.includes(needed))) {
      granted[name] = part;
    } else {
      refused.push(name);
    }
  }

  return { granted: granted as PrivilegedParts, refused };
}
