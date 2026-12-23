/**
 * What a claim on a part of an artifact keeps others from doing. A claim on a document section covers the section under that heading,
 * its subsections included; a claim on the page covers everything.
 */
import { findSection } from '../../../shared/outline';
import type { ClaimRow } from '../../claims';

const headingOfPart = (part: string) => (part.startsWith('heading:') ? part.slice('heading:'.length) : null);

function sectionText(markdown: string, heading: string) {
  const section = findSection(markdown, heading);

  return section ? markdown.slice(section.start, section.end).trim() : null;
}

/** Whether a rewrite from `before` to `after` changes the claimed part. */
export function changesPart(part: string, before: string, after: string): boolean {
  const heading = headingOfPart(part);
  if (heading === null) {
    return part === 'page' && before !== after;
  }

  return sectionText(before, heading) !== sectionText(after, heading);
}

/** Whether two parts of one document cover some of the same text, so that two agents could not work on them side by side. */
export function doPartsOverlap(first: string, second: string, markdown: string): boolean {
  const headings = [headingOfPart(first), headingOfPart(second)];
  if (first === 'page' || second === 'page') {
    return headings.some((heading) => heading !== null);
  }

  const [one, other] = headings.map((heading) => (heading === null ? null : findSection(markdown, heading)));

  return !!one && !!other && one.start < other.end && other.start < one.end;
}

export function describeHeld(claim: ClaimRow, holder: string): string {
  return `${claim.part} of #${claim.artifactId} is being edited by ${holder} until ${new Date(claim.expiresAt).toTimeString().slice(0, 5)}`;
}
