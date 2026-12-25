import type JSZip from 'jszip';

export interface Theme {
  bg: string;
  panel: string;
  text: string;
  muted: string;
  accent: string;
  accent2: string;
  heading: string;
  body: string;
  dark: boolean;
}

// Fonts are ones that ship with both macOS and Windows, or with Office.
export const THEMES: Record<string, Theme> = {
  // Quiet and neutral: white, ink text, one blue accent.
  clean: {
    bg: 'FFFFFF',
    panel: 'F3F5F8',
    text: '1B2430',
    muted: '6B7686',
    accent: '2F6FED',
    accent2: '12B5A4',
    heading: 'Calibri',
    body: 'Calibri',
    dark: false
  },
  // Dark, for talks.
  midnight: {
    bg: '0F1722',
    panel: '1A2535',
    text: 'F2F5F9',
    muted: '9AA7B8',
    accent: '5AA9FF',
    accent2: 'FFB454',
    heading: 'Calibri',
    body: 'Calibri',
    dark: true
  },
  // Warm paper, serif headings.
  paper: {
    bg: 'FBF7F0',
    panel: 'F0E9DC',
    text: '2B2620',
    muted: '7A7062',
    accent: 'B4491F',
    accent2: '3C7A6B',
    heading: 'Georgia',
    body: 'Calibri',
    dark: false
  },
  // Confident and modern: deep green with a warm second colour.
  forest: {
    bg: 'FFFFFF',
    panel: 'F0F4F1',
    text: '17261F',
    muted: '617067',
    accent: '1F6F50',
    accent2: 'D98E04',
    heading: 'Trebuchet MS',
    body: 'Calibri',
    dark: false
  },
  // Editorial: black, white and one strong red.
  editorial: {
    bg: 'FFFFFF',
    panel: 'F4F2F0',
    text: '141414',
    muted: '66625E',
    accent: 'C8102E',
    accent2: '33302E',
    heading: 'Georgia',
    body: 'Arial',
    dark: false
  }
};

/** The colours and font a user's brand asks for, on top of a theme. */
export interface Brand {
  accent?: string;
  accent2?: string;
  font?: string;
}

const hex = (color: string): string => {
  const hex = color.trim().replace(/^#/, '').toUpperCase();
  if (!/^[0-9A-F]{6}$/.test(hex)) {
    throw new Error(`"${color}" is not a colour; use six hex digits like 1F6F50.`);
  }

  return hex;
};

export function themeNamed(name: string | undefined, brand: Brand = {}): Theme {
  const base = THEMES[name ?? 'clean'] ?? THEMES.clean;

  return {
    ...base,
    ...(brand.accent && { accent: hex(brand.accent) }),
    ...(brand.accent2 && { accent2: hex(brand.accent2) }),
    ...(brand.font && { heading: brand.font, body: brand.font })
  };
}

/** Black or white, whichever reads better on the colour. */
export const onColor = (color: string): string => (luminance(color) > 0.6 ? '141414' : 'FFFFFF');
const luminance = (color: string) =>
  [0, 2, 4].reduce((sum, i, channel) => sum + (parseInt(color.slice(i, i + 2), 16) / 255) * [0.2126, 0.7152, 0.0722][channel], 0);

const xmlText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

const THEME_PART = 'ppt/theme/theme1.xml';

/**
 * Writes the theme into the file's own theme part: PowerPoint then offers these colours and fonts when the user edits, and a later
 * slide can be designed to match. `source` is a built-in theme's name, or "template" for a user's own file.
 */
export async function writeTheme(zip: JSZip, theme: Theme, source: string): Promise<void> {
  const part = zip.file(THEME_PART);
  if (!part) {
    return;
  }

  const slot = (name: string, color: string) => `<a:${name}><a:srgbClr val="${color}"/></a:${name}>`;
  let xml = await part.async('string');
  xml = xml.replace(/(<a:clrScheme name=")[^"]*"/, `$1Pengy ${source}"`);
  for (const [name, color] of [
    ['dk1', theme.dark ? theme.bg : theme.text],
    ['lt1', theme.dark ? theme.text : theme.bg],
    ['accent1', theme.accent],
    ['accent2', theme.accent2]
  ]) {
    xml = xml.replace(new RegExp(`<a:${name}>.*?</a:${name}>`, 's'), slot(name, color));
  }

  for (const [tag, face] of [
    ['majorFont', theme.heading],
    ['minorFont', theme.body]
  ]) {
    xml = xml.replace(new RegExp(`(<a:${tag}>\\s*<a:latin typeface=")[^"]*"`), `$1${xmlText(face)}"`);
  }

  zip.file(THEME_PART, xml);
}

export interface DeckTheme {
  theme: Theme;
  /** The built-in theme's name, or "template". */
  name: string;
  /** True for a user's own file: its backgrounds show through instead of ours. */
  template: boolean;
}

const colorOf = (xml: string, slot: string): string | undefined =>
  new RegExp(`<a:${slot}>\\s*<a:(?:srgbClr val|sysClr val="\\w+" lastClr)="([0-9A-Fa-f]{6})"`).exec(xml)?.[1].toUpperCase();
const faceOf = (xml: string, tag: string): string | undefined => new RegExp(`<a:${tag}>\\s*<a:latin typeface="([^"]+)"`).exec(xml)?.[1].replace(/&amp;/g, '&');

/** A theme made from a file's own colours and fonts, for a user's template. */
export async function templateTheme(zip: JSZip, seen?: string): Promise<Theme> {
  const xml = (await zip.file(THEME_PART)?.async('string')) ?? '';
  const master = (await zip.file('ppt/slideMasters/slideMaster1.xml')?.async('string')) ?? '';
  const background = /<p:bg>.*?<\/p:bg>/s.exec(master)?.[0] ?? '';
  const literal = /srgbClr val="([0-9A-Fa-f]{6})"/.exec(background)?.[1];
  const dk = colorOf(xml, 'dk1') ?? '141414';
  const lt = colorOf(xml, 'lt1') ?? 'FFFFFF';
  const bg = seen ?? literal ?? (/schemeClr val="(?:dk1|tx1)"/.test(background) ? dk : lt);
  const dark = luminance(bg) < 0.4;

  return { bg, ...neutrals(dark, dk), ...brandOf(xml), dark };
}

/** The panel and text colours that read on the background. */
function neutrals(dark: boolean, dk: string): Pick<Theme, 'panel' | 'text' | 'muted'> {
  if (dark) {
    return { panel: '2A2F38', text: 'F5F6F8', muted: 'B4BAC4' };
  }

  return { panel: 'F2F3F5', text: luminance(dk) < 0.4 ? dk : '141414', muted: '666C75' };
}

function brandOf(xml: string): Pick<Theme, 'accent' | 'accent2' | 'heading' | 'body'> {
  return {
    accent: colorOf(xml, 'accent1') ?? '2F6FED',
    accent2: colorOf(xml, 'accent2') ?? '12B5A4',
    heading: faceOf(xml, 'majorFont') ?? 'Calibri',
    body: faceOf(xml, 'minorFont') ?? 'Calibri'
  };
}

/** The theme a deck was made with: read from its theme part, else guessed from the accent colour its slides use most. */
export async function deckTheme(zip: JSZip, slideXml: string): Promise<DeckTheme> {
  const xml = (await zip.file(THEME_PART)?.async('string')) ?? '';
  const name = /<a:clrScheme name="Pengy ([\w-]+)"/.exec(xml)?.[1];
  // A template's mark carries the background colour its slides showed.
  const own = /^template(?:-([0-9A-F]{6}))?$/.exec(name ?? '');
  if (own) {
    return { theme: await templateTheme(zip, own[1]), name: 'template', template: true };
  }

  if (name && name in THEMES) {
    const base = THEMES[name];

    return {
      name,
      template: false,
      theme: {
        ...base,
        accent: colorOf(xml, 'accent1') ?? base.accent,
        accent2: colorOf(xml, 'accent2') ?? base.accent2,
        heading: faceOf(xml, 'majorFont') ?? base.heading,
        body: faceOf(xml, 'minorFont') ?? base.body
      }
    };
  }

  const counts = Object.entries(THEMES).map(([name, theme]) => [name, slideXml.split(`val="${theme.accent}"`).length - 1] as const);
  const [best, uses] = counts.sort((first, second) => second[1] - first[1])[0];
  const picked = uses ? best : 'clean';

  return { theme: THEMES[picked], name: picked, template: false };
}
