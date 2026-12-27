/** A huddle's heading: the persona's own title, else the goal's first clause. `long` says the goal has more to show than the heading. */
export function huddleHeading(goal: string, title?: string): { title: string; long: boolean } {
  const trimmedGoal = goal.trim();
  const trimmedTitle = title?.trim();
  if (trimmedTitle) {
    return { title: trimmedTitle, long: trimmedGoal.length > 0 && trimmedGoal !== trimmedTitle };
  }

  if (trimmedGoal.length <= 90) {
    return { title: trimmedGoal, long: false };
  }

  const cut = trimmedGoal.slice(0, 90);
  const at = Math.max(cut.lastIndexOf(': '), cut.lastIndexOf(', '), cut.lastIndexOf(' '));

  return { title: `${cut.slice(0, at > 40 ? at : 90).replace(/[,:;\s]+$/, '')}…`, long: true };
}
