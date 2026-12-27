import { mentionedMembers } from '../../../src/feature-api/shared';

/** Returns true when `text` mentions `@<personaName>` (case-insensitive, word-bounded). */
export function hasPersonaMention(text: string, persona: string): boolean {
  const trimmed = persona.trim();
  if (!trimmed) {
    return false;
  }

  return mentionedMembers(text, [{ name: trimmed }]).length > 0;
}

/** Removes `@<personaName>` mentions cleanly when moving a draft from a remote reply into Ask AI (private). */
export function stripPersonaMention(text: string, persona: string): string {
  const trimmed = persona.trim();
  if (!trimmed) {
    return text.trim();
  }

  const escaped = trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  return text.replace(new RegExp(`(^|[^\\w-])@${escaped}(?![\\w-])\\s*`, 'gi'), '$1').trim();
}
