import { plural } from './plural';

/** What the window says about the parts of documents that an agent holds while it edits them. */
export default {
  /** What an agent is called when its own name is not known here. */
  agent: 'Agent',
  editingBy: (who: string | number | null | undefined) => `${who} is editing`,
  page: 'the page',
  release: 'Release',
  releaseAll: 'Release all',
  releaseAllFrom: (name: string) => `Release all from ${name}`,
  releaseFrom: (name: string, part: string | number | null | undefined) => `Release ${part} from ${name}`,
  node: (part: string | number | null | undefined) => `node ${part}`,
  slide: (part: string | number | null | undefined) => `slide ${part}`,
  editing: (name: string, part: string | number | null | undefined) => `${name} is editing ${part}`,
  activeEdits: 'Active edits',
  lockedCount: (count: number) => `${count} locked`,
  agentsCount: (count: number) => plural(count, 'agent'),
  sectionsCount: (count: number) => plural(count, 'section'),
  slidesCount: (count: number) => plural(count, 'slide'),
  rangesCount: (count: number) => plural(count, 'range'),
  partsCount: (count: number) => plural(count, 'part'),
  editingCount: (unitLabel: string) => `editing ${unitLabel}`,
  filterPlaceholder: 'Filter active edits…',
  noMatching: 'No matching active edits.',
  clickToJump: 'Click a section to jump to it',
  lockedNotice: (name: string) => `${name} is editing this section`
};
