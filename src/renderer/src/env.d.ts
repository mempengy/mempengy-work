/// <reference types="vite/client" />
import type { PengyApi } from '../../preload';

declare global {
  interface Window {
    pengy?: PengyApi;
  }
}
