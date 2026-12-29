// Preloaded (`node --import`) to run tests with everything that reaches kept data going through the loopback client: each call is
// encoded, checked by the dispatcher and decoded, as it will be across a network. Only tests do this; see `npm run test:loopback`.
import { setDataConnector } from '@mempengy/core/data/feature-connection';
import { createLoopbackData } from '@mempengy/core/data/loopback';

setDataConnector((table, implementation, ownerOfRequest) => createLoopbackData(table, implementation, ownerOfRequest));
