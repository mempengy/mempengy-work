/** A member's circle: its initials on a light tint of its colour, with a border in that colour. While it works, a dashed ring goes round it. */
export function MemberAvatar({ initials, color, size = 28, working = false }: { initials: string; color: string; size?: number; working?: boolean }) {
  return (
    <span
      class="relative inline-flex shrink-0 items-center justify-center rounded-full font-semibold"
      style={{ width: `${size}px`, height: `${size}px`, fontSize: `${Math.round(size * 0.38)}px`, color, background: `${color}38`, border: `1.5px solid ${color}`, boxSizing: 'border-box' }}
      aria-label={working ? `${initials}, working` : initials}
    >
      {initials}
      {working && (
        <span class="pointer-events-none absolute -inset-[4px] rounded-full" style={{ border: `2px dashed ${color}` }} />
      )}
    </span>
  )
}
