import type { ComponentType } from 'preact';
import type { AvatarLook } from './avatar-ids';

export type OnboardingStep = 'hello' | 'model' | 'ready';

/**
 * The drawings a theme supplies, imported from active-visuals. A theme's motion.css also defines the `mark-shadow` animation, which
 * moves the shadow under the mark while it hops; call sites put `group/mark` around the mark for its hover pose.
 */
export interface Visuals {
  /** The logo. */
  Mark: ComponentType<{ size?: number; hop?: boolean; blink?: boolean }>;
  /** A surprise that plays once over the sidebar footer. */
  Peek: ComponentType<{ onDone: () => void }>;
  /** Someone waiting for a message. */
  Waiting: ComponentType<{ size?: number }>;
  /** Next in line behind someone working. */
  Queue: ComponentType<{ size?: number }>;
  OnboardingArt: ComponentType<{ step: OnboardingStep; name: string }>;
  /** A huddle member. The look holds ids from avatar-ids; anything else draws as none. */
  Avatar: ComponentType<{ color: string; look: AvatarLook; size?: number }>;
}
