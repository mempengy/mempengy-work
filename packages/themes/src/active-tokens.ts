import tokensCss from './pengy-default/tokens.css?raw';

/** The active theme's tokens.css adapted for standalone external browser pages (light and dark OS preference, no @imports). */
export const oauthThemeTokensCss = tokensCss
  .replace(/@import[^;]+;/g, '')
  .replace(/\.dark\s*\{([\s\S]*?)\}/, '@media (prefers-color-scheme: dark) { :root { $1 } }');
