import type { Artifact } from '../../shared/ipc';
import { slidePicturesOf } from '../file-engine';
import { writeDeckPdf } from './deck-pdf';
import { writeDocumentPdf } from './document-pdf';

/** A document, or a presentation, as a PDF; null for any other artifact. */
export async function writeArtifactPdf(artifact: Artifact | null, getBytes: () => Uint8Array | null): Promise<Uint8Array | null> {
  if (artifact?.kind === 'doc') {
    return writeDocumentPdf(artifact.markdown);
  }

  const bytes = artifact?.kind === 'office' && artifact.format === 'pptx' ? getBytes() : null;

  return bytes ? writeDeckPdf(await slidePicturesOf(bytes)) : null;
}
