import type { ContentHit } from '@mempengy/shared/ipc/chats';

/** The hits in the chats' transcripts first, then what the features found, one hit per chat, at most `limit`. */
export function joinHits(transcriptHits: ContentHit[], featureHits: ContentHit[], limit: number): ContentHit[] {
  const seen = new Set<string>();

  return [...transcriptHits, ...featureHits].filter((hit) => !seen.has(hit.threadId) && !!seen.add(hit.threadId)).slice(0, limit);
}
