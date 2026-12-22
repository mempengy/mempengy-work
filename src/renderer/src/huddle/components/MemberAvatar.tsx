import { Avatar } from '../../../../themes/active-visuals';
import { copy } from '../../../../themes/active';

/** A member's circle: its initials on a light tint of its colour, with a border in that colour, or its penguin when it has one and is shown large enough. While it works, a dashed ring goes round it. */
export function MemberAvatar({
  initials,
  color,
  size = 28,
  working = false,
  avatar
}: {
  initials: string;
  color: string;
  size?: number;
  working?: boolean;
  avatar?: { headwear: string; outfit: string };
}) {
  // Small labels (14 px and up) get the penguin too, so every place that shows a member shows it.
  if (avatar && size >= 14) {
    return (
      <span
        class="relative inline-flex shrink-0 self-start rounded-full"
        style={{ width: `${size}px`, height: `${size}px` }}
        aria-label={working ? copy.huddle.avatarWorking(initials) : initials}
      >
        <Avatar color={color} headwear={avatar.headwear} outfit={avatar.outfit} size={size} />
        {working && <span class="ring-work pointer-events-none absolute -inset-[3px] rounded-full" style={{ border: `2px solid ${color}`, color }} />}
      </span>
    );
  }

  return (
    <span
      class="relative inline-flex shrink-0 items-center justify-center self-start rounded-full font-semibold"
      style={{
        width: `${size}px`,
        height: `${size}px`,
        fontSize: `${Math.round(size * 0.38)}px`,
        color,
        background: `${color}38`,
        border: `1.5px solid ${color}`,
        boxSizing: 'border-box'
      }}
      aria-label={working ? copy.huddle.avatarWorking(initials) : initials}
    >
      {initials}
      {working && <span class="ring-work pointer-events-none absolute -inset-[3px] rounded-full" style={{ border: `2px solid ${color}`, color }} />}
    </span>
  );
}
