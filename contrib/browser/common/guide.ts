/** How to look at what was built. In the Work prompt, and in the browser group's guide. */
export const BROWSING_NOTE =
  'To look at what you built: for a page file, pass its path to the browser_navigate tool; for a server, start it with the bash_start tool with listen: true, keep it in the foreground of that job, and open its http://localhost address with the browser_navigate tool. No other local address opens in the browser. Do not take screenshots with a headless browser in the shell instead. A page that needs scripts or a sign-in comes back empty from web_fetch: open it with the browser_navigate tool.';

export const BROWSER_GUIDE =
  `${BROWSING_NOTE} ` +
  'Actions return the page as it is afterwards. Use browser_do for several steps you can name up front, such as filling in a form. browser_snapshot is enough for text and controls; browser_screenshot shows what it cannot, such as layout or a chart. Reuse your existing browser tab with browser_navigate; open a new tab (browser_open_tab) only when you need two pages open side by side, and close tabs you no longer need. Browser tabs work in the background by default and the user does not see them; call browser_show only when the user needs to look at or act on a page (a result, a form to review, a sign-in), and browser_hide afterwards.';
