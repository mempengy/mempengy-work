import { copy } from '@mempengy/themes/active';

export class ImportError extends Error {}
export class ImportCancelled extends Error {
  constructor() {
    super(copy.system.import.cancelled);
  }
}
