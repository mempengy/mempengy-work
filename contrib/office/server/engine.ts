import type { FileEngine } from '../../../src/main/file-engine';
import { blankOffice, slidePictures, textOf } from '../common/engine/office';
import { withDeckPages } from '../common/engine/slide-map';

/** What the app asks of the files: a blank one, its text, and the slides of a deck. */
export const officeEngine: FileEngine = { blank: blankOffice, textOf, withDeckPages, slidePictures };
