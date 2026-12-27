import type { AnchoredComment, FileEngine, FollowedAnchor } from '@mempengy/feature-api/main';
import { type FileAnchor } from '@mempengy/shared/feature-api/shared';
import type { OfficeFormat } from '@mempengy/shared/features/office/common/format';
import { blankOffice, slidePictures, textOf } from '@mempengy/shared/features/office/common/engine/office';
import { withDeckPages } from '@mempengy/shared/features/office/common/engine/slide-map';
import { pinLine } from '@mempengy/shared/features/office/common/pin-words';
import { followPin, pinAt, pinOnShape, type SlidePin, type SlideSpotPick } from '@mempengy/shared/features/office/common/slide-pin';
import { copy } from '@mempengy/shared/features/office/copy';
import { writeDeckPdf } from './deck-pdf';

/** What the app asks of an Excel file: a blank one and its text. */
const sheetEngine: FileEngine = {
  untitled: copy.untitledSpreadsheet,
  toolGroup: 'office',
  commentGuide: copy.commentGuide,
  blank: () => blankOffice('xlsx'),
  textOf: (bytes) => textOf(bytes, 'xlsx')
};

const SLIDE_QUOTE = /^Slide (\d+)$/;

/** A slide comment made before pins carries only the number its slide had. */
async function adopt(before: Uint8Array, comments: AnchoredComment[]): Promise<(SlidePin | undefined)[]> {
  const numbers = comments.map((comment) => (comment.anchor ? 0 : Number(SLIDE_QUOTE.exec(comment.quote)?.[1])));
  if (!numbers.some(Boolean)) {
    return [];
  }

  return withDeckPages(before, (pages) => numbers.map((number) => (number && pages[number - 1] ? { slide: pages[number - 1].key } : undefined)));
}

/** Where each comment of a deck points after the deck changed: on its slide and shape, matched again against the new file. */
async function followSlides(before: Uint8Array, after: Uint8Array, comments: AnchoredComment[]): Promise<(FollowedAnchor | null)[]> {
  const adopted = await adopt(before, comments);
  const pins = comments.map((comment, i) => (comment.anchor as SlidePin | null) ?? adopted[i] ?? null);

  return withDeckPages(after, (pages) =>
    pins.map((pin, i) => {
      if (!pin) {
        return null;
      }

      const { pin: moved, number } = followPin(pin, pages);

      return {
        anchor: moved as unknown as FileAnchor,
        quote: number ? copy.slides.slideN(number) : comments[i].quote,
        isNewlyLost: !!moved.lost && !pin.lost
      };
    })
  );
}

/** What the app asks of a PowerPoint file: a blank one, its text, a PDF with a slide to a page, and where comments point on its slides. */
const deckEngine: FileEngine = {
  untitled: copy.untitledPresentation,
  toolGroup: 'office',
  commentGuide: copy.commentGuide,
  commentTarget: copy.commentTarget,
  blank: () => blankOffice('pptx'),
  textOf: (bytes) => textOf(bytes, 'pptx'),
  exportPdf: async (bytes) => writeDeckPdf(await slidePictures(bytes)),
  anchorAt: (bytes, spot) => {
    const { slide, at } = spot as SlideSpotPick;

    return withDeckPages(bytes, (pages) =>
      pages[slide - 1] ? { anchor: pinAt(pages[slide - 1], at) as unknown as FileAnchor, quote: copy.slides.slideN(slide) } : undefined
    );
  },
  anchorFor: async (bytes, { quote, target, words }) => {
    const number = Number(SLIDE_QUOTE.exec(quote.trim())?.[1]);
    if (!number) {
      return undefined;
    }

    return withDeckPages(bytes, (pages) => {
      const page = pages[number - 1];
      if (!page) {
        throw new Error(`There is no slide ${number}; the deck has ${pages.length}.`);
      }

      const pin = target ? pinOnShape(page, target, words) : pinAt(page);
      if (!pin) {
        throw new Error(`Slide ${number} has no shape ${target}. Read it with office_read for the shape ids.`);
      }

      return pin as unknown as FileAnchor;
    });
  },
  followAnchors: followSlides,
  wordsOfAnchor: (anchor) => {
    const pin = anchor as unknown as SlidePin;
    const line = typeof pin.slide === 'number' ? pinLine(pin) : null;

    return line === null ? null : { line, focus: line && pin.at && !pin.lost ? copy.pin.askFocus : '' };
  }
};

export const officeEngines: Record<OfficeFormat, FileEngine> = { xlsx: sheetEngine, pptx: deckEngine };
