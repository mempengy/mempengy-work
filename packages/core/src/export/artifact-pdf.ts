import type { Artifact } from '@mempengy/shared/ipc';
import { pdfOfFile } from '../file-engine';
import { writeDocumentPdf } from './document-pdf';

/** A document, or a file whose format has a print form, as a PDF; null for any other artifact. */
export async function writeArtifactPdf(artifact: Artifact | null, getBytes: () => Uint8Array | null): Promise<Uint8Array | null> {
  if (artifact?.kind === 'doc') {
    return writeDocumentPdf(artifact.markdown);
  }

  const bytes = artifact?.kind === 'file' && artifact.format ? getBytes() : null;

  return bytes && artifact?.format ? pdfOfFile(bytes, artifact.format) : null;
}
