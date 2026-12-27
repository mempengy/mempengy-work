import type { copy as englishCopy } from './pengy-default/copy/en';

/** What a theme supplies beyond its stylesheet (tokens.css). Fields are added as the code that reads them moves over. */
export interface Theme {
  /** The folder's name. */
  id: string;
  /** Names shown to the user and given to the model. electron-builder.yml repeats appName as productName. */
  brand: {
    /** The full name: window title, menu bar, installer. */
    appName: string;
    /** The name in running text. */
    shortName: string;
    /** What the app is called in code mode. */
    codeName: string;
    /** The default name of the assistant; a user's own choice in settings wins. */
    persona: string;
  };
  /**
   * Words a theme sets in place of a feature's own, by the feature's id and shaped like that feature's `copy.ts`. A field left out
   * keeps the feature's words. Features build their words with `featureCopy`.
   */
  featureCopy?: Record<string, Record<string, unknown>>;
  /** Colours that code needs as values, where a CSS variable cannot reach: drawn on a canvas, built into another page, or joined with an alpha. */
  colors: {
    /** What huddle members wear, as six-digit hex. The first is the persona's own. */
    members: string[];
    status: { done: string; waiting: string; blocked: string };
    /** The pointer that shows where the agent is working, in the browser and on the desktop. */
    cursor: { accent: string; label: string; onLabel: string; shadow: string; labelShadow: string };
    /** The comment puck drawn into a slide picture for the model: the primary colour, and the number on it. */
    pin: { fill: string; ink: string };
    /** Text on the plain pages a browser shows after signing in. */
    print: { ink: string; muted: string; panel: string; rule: string; link: string };
    signInText: string;
    /** Floating drag chip and tear-out window outline ghost rendered in a separate transparent BrowserWindow. */
    dragIndicator: {
      accent: string;
      onAccent: string;
      light: {
        pillBg: string;
        pillFg: string;
        pillBorder: string;
        ghostBg: string;
        ghostBorder: string;
        ghostBarBorder: string;
        dotMuted: string;
        mutedFg: string;
      };
      dark: {
        pillBg: string;
        pillFg: string;
        pillBorder: string;
        ghostBg: string;
        ghostBorder: string;
        ghostBarBorder: string;
        dotMuted: string;
        mutedFg: string;
      };
      shadowPill: string;
      shadowGhost: string;
      shadowBadge: string;
    };
  };
}

/** Every string a person reads, keyed by place and purpose. The `en` catalog of the default theme defines the shape. */
export type Copy = typeof englishCopy;
