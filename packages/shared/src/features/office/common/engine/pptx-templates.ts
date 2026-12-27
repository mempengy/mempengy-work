import type PptxGenJS from 'pptxgenjs';

// ---- plain templates ----
// The layouts a user picks from in the editor ("New slide with layout"). White page, black and grey text, real placeholders, no shapes:
// the user adds the look. Every deck carries them, whatever theme the agent used for its own slides.
const INK = '111111';
const SOFT = '6B6B6B';

export const FONT = 'Calibri';

type PH = {
  name: string;
  prompt?: string;
  type: 'title' | 'body' | 'pic';
  x: number;
  y: number;
  w: number;
  h: number;
  size?: number;
  bold?: boolean;
  soft?: boolean;
  bullet?: boolean;
  valign?: 'top' | 'middle' | 'bottom';
  align?: 'left' | 'center';
};

const TEMPLATES: { title: string; holders: PH[] }[] = [
  {
    title: 'Title',
    holders: [
      { name: 'title', prompt: 'Presentation title', type: 'title', x: 1.0, y: 2.3, w: 11.3, h: 1.6, size: 48, bold: true, valign: 'bottom' },
      {
        name: 'subtitle',
        prompt: 'A one-line subtitle for the presentation.',
        type: 'body',
        x: 1.0,
        y: 4.1,
        w: 11.3,
        h: 1.0,
        size: 24,
        soft: true,
        valign: 'top'
      }
    ]
  },
  {
    title: 'Title + body',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'body', prompt: 'Add your text here.', type: 'body', x: 0.9, y: 1.9, w: 11.5, h: 4.8, size: 20, valign: 'top' }
    ]
  },
  {
    title: 'Bullets',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'body', prompt: 'First point', type: 'body', x: 0.9, y: 1.9, w: 11.5, h: 4.8, size: 22, bullet: true, valign: 'top' }
    ]
  },
  {
    title: 'Two columns',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'left', prompt: 'Left column', type: 'body', x: 0.9, y: 1.9, w: 5.6, h: 4.8, size: 20, valign: 'top' },
      { name: 'right', prompt: 'Right column', type: 'body', x: 6.8, y: 1.9, w: 5.6, h: 4.8, size: 20, valign: 'top' }
    ]
  },
  {
    title: 'Section',
    holders: [
      { name: 'title', prompt: 'Section title', type: 'title', x: 1.0, y: 2.7, w: 11.3, h: 1.5, size: 40, bold: true, valign: 'bottom' },
      { name: 'subtitle', prompt: 'A short line about this section.', type: 'body', x: 1.0, y: 4.4, w: 11.3, h: 0.9, size: 22, soft: true, valign: 'top' }
    ]
  },
  {
    title: 'Image + caption',
    holders: [
      { name: 'title', prompt: 'Slide title', type: 'title', x: 0.9, y: 0.6, w: 11.5, h: 1.0, size: 32, bold: true, valign: 'middle' },
      { name: 'image', type: 'pic', x: 0.9, y: 1.8, w: 11.5, h: 4.3 },
      { name: 'caption', prompt: 'Add a caption.', type: 'body', x: 0.9, y: 6.25, w: 11.5, h: 0.6, size: 16, soft: true, align: 'center', valign: 'top' }
    ]
  },
  { title: 'Blank', holders: [] }
];

/** Defines the plain layouts on a deck being built. */
export function definePlainTemplates(pres: PptxGenJS): void {
  for (const tpl of TEMPLATES) {
    pres.defineSlideMaster({
      title: tpl.title,
      background: { color: 'FFFFFF' },
      objects: tpl.holders.map((holder) => ({
        placeholder: {
          options: {
            name: holder.name,
            type: holder.type,
            x: holder.x,
            y: holder.y,
            w: holder.w,
            h: holder.h,
            ...(holder.type === 'pic'
              ? {}
              : {
                  fontFace: FONT,
                  fontSize: holder.size,
                  bold: !!holder.bold,
                  color: holder.soft ? SOFT : INK,
                  valign: holder.valign ?? 'top',
                  align: holder.align ?? 'left',
                  margin: 0,
                  ...(holder.bullet ? { bullet: true } : {})
                })
          },
          text: holder.prompt ?? ''
        }
      })) as never
    });
  }
}
