import type { OfficeLiveRequest } from '@mempengy/shared/features/office/common/live';

type OfficeAnswerer = (request: OfficeLiveRequest) => Promise<unknown>;

const officeAnswerers = new Set<OfficeAnswerer>();

/**
 * A mounted Office pane answers the agent's tools for its own document, so their edit shows in the open editor. It answers `null`
 * for any other document. Returns how to take that back.
 */
export function onOfficeRequest(answerRequest: OfficeAnswerer): () => void {
  officeAnswerers.add(answerRequest);

  return () => void officeAnswerers.delete(answerRequest);
}

/** Asks the open Office editors, which answer for their own document; null when none has it open. */
export async function answerOfficeRequest(request: OfficeLiveRequest): Promise<unknown> {
  for (const answerRequest of officeAnswerers) {
    const value = await answerRequest(request);
    if (value !== null) {
      return value;
    }
  }

  return null;
}
