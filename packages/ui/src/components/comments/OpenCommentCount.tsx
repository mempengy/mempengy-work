import { useCommentsStore } from '@/components/pane-view';

/** How many comments are still open, on the corner of the button that shows them. */
export function OpenCommentCount() {
  const { openCount } = useCommentsStore();

  if (openCount.value <= 0) {
    return null;
  }

  return (
    <span className="absolute -right-0.5 -top-0.5 flex size-3.5 items-center justify-center rounded-full bg-primary text-[9px] text-primary-foreground">
      {openCount.value}
    </span>
  );
}
