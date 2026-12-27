/// <reference types="vite/client" />
import type { PengyApi } from '@mempengy/shared/pengy-api';

declare global {
  interface Window {
    pengy?: PengyApi;
  }
}
