const MAX_HEIGHT = 192;

/** Makes the message box as tall as its text, up to a limit. */
export function fitHeight(el: HTMLTextAreaElement) {
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, MAX_HEIGHT)}px`;
}
