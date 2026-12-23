import { ReplyingRow } from '../../actors/ReplyingRow';
import { lookNamed } from '../members';
import { replying } from '../state';

/** The experts the user asked who have not answered yet, over the composer. */
export function ReplyingLine() {
  return <ReplyingRow class="mx-auto max-w-3xl" people={replying.value.map(lookNamed)} />;
}
