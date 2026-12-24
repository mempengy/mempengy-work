import { openCount } from './store';

/** How many comments are still open, on the corner of the button that shows them. */
export function OpenCommentCount() {
  if (openCount.value <= 0) {
    return null;
  }

  return (
    <span class="absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-primary text-[9px] text-primary-foreground">
      {openCount.value}
    </span>
  );
}
