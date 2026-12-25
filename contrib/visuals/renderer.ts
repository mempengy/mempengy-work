import type { RendererFeature } from '../../src/feature-api/renderer';
import { copy } from './copy';
import { visuals } from './shared';

export const visualsRenderer: RendererFeature = {
  manifest: visuals,
  toolWords: {
    show_image: [copy.show_image.done, copy.show_image.doing],
    show_frame: [copy.show_frame.done, copy.show_frame.doing, (arg) => (arg('title') ? `“${arg('title')}”` : copy.show_frame.unnamed)]
  }
};
