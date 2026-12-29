// A client and a dispatcher in one process, with everything really encoded and decoded between them. Tests use it to show that nothing
// depends on the caller and the data sharing memory.
import { currentOwnerId } from '../ownership';
import { createDataClient } from './client';
import { createDispatcher } from './dispatcher';
import type { OperationTable } from './operation-table';
import type { ChatNotices } from './types';
import { decodeMessage, encodeMessage } from './wire';

export function createLoopbackData<Families>(
  table: OperationTable<Families>,
  implementation: Families,
  ownerOfRequest: () => string = currentOwnerId
): Families {
  const dispatch = createDispatcher(table, implementation);

  return createDataClient(table, (request) => dispatch(request, { ownerId: ownerOfRequest() }));
}

/** The changes to chats as a subscriber across a network would get them: encoded and decoded on the way. */
export function createLoopbackNotices(notices: ChatNotices): ChatNotices {
  return {
    subscribe: (listener) =>
      notices.subscribe((change) => listener((decodeMessage(encodeMessage({ isOk: true, value: change })) as { value: typeof change }).value))
  };
}
