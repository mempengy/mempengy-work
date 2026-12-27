/** Joins the class names that are set; a theme cannot reach the UI package's `cn`. */
const cn = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ');

/** The logo's line work, shared with the onboarding illustrations. */
export const PENGY_PATHS = {
  body: 'M9.5 26.2C6.5 23.2 6.8 16.2 9.8 11.6C11.8 8.4 14.2 5.6 17.8 5.6C21 5.6 22.8 7.6 22.8 10.2C22.8 12 22 13 23.2 15.2C25.2 18.8 25.2 23.2 22.4 26.2',
  wing: 'M13.5 14.5C11.2 17.2 11.6 21.2 14.8 23',
  ground: 'M8.8 26.2H23.2',
  beak: 'M22.5 8.8L27.4 10.2L22.5 11.7Z'
};

export function Mark({ size = 56, hop = false, blink = true }: { size?: number; hop?: boolean; blink?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden class={cn('overflow-visible', hop && 'animate-[mark-hop_0.44s_var(--ease)]')}>
      <path d={PENGY_PATHS.body} stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
      <path
        d={PENGY_PATHS.wing}
        stroke="currentColor"
        stroke-width="1.75"
        stroke-linecap="round"
        class={cn(
          'origin-[13.5px_14.5px] transition-transform duration-300 ease-[var(--ease-spring)] group-hover/mark:-rotate-12',
          hop && 'animate-[mark-wing_0.44s_var(--ease)]'
        )}
      />
      <path d={PENGY_PATHS.ground} stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
      <path
        d={PENGY_PATHS.beak}
        fill="var(--primary)"
        class="origin-[22.5px_10.2px] transition-transform duration-200 ease-[var(--ease-spring)] group-hover/mark:scale-110"
      />
      <circle cx="19.2" cy="9.3" r="1.25" fill="currentColor" class={cn('origin-[19.2px_9.3px]', blink && 'animate-[mark-blink_5.5s_ease-in-out_infinite]')} />
    </svg>
  );
}
