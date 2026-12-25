import { fillChatSlots, type RendererFeature } from '../../src/feature-api/renderer';
import { copy } from './copy';
import { visuals } from './shared';
import { ShownView } from './window/ShownBlock';

export const visualsRenderer: RendererFeature = {
  manifest: visuals,
  start() {
    // The show tools put a picture or a page in the chat reply: the core keeps the block and this draws it.
    fillChatSlots({ chatViews: { visuals: ShownView } });
  },
  toolWords: {
    show_image: [copy.show_image.done, copy.show_image.doing],
    show_frame: [copy.show_frame.done, copy.show_frame.doing, (arg) => (arg('title') ? `“${arg('title')}”` : copy.show_frame.unnamed)]
  }
};
