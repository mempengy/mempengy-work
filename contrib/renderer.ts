/** Every feature's window half. The core imports only this file: add a feature's line here. */
import type { RendererFeature } from '../src/renderer/src/contrib-host/types';
import { codegraphRenderer } from './codegraph/renderer';
import { meetingRenderer } from './meeting/renderer';
import { scratchpadRenderer } from './scratchpad/renderer';

export const rendererFeatures: RendererFeature[] = [scratchpadRenderer, meetingRenderer, codegraphRenderer];
