/** A huddle's heading: the persona's own title, else the goal's first clause. `long` says the goal has more to show than the heading. */
export function huddleHeading(goal: string, title?: string): { title: string; long: boolean } {
  const g = goal.trim();
  const t = title?.trim();
  if (t) {
    return { title: t, long: g.length > 0 && g !== t };
  }

  if (g.length <= 90) {
    return { title: g, long: false };
  }

  const cut = g.slice(0, 90);
  const at = Math.max(cut.lastIndexOf(': '), cut.lastIndexOf(', '), cut.lastIndexOf(' '));

  return { title: `${cut.slice(0, at > 40 ? at : 90).replace(/[,:;\s]+$/, '')}…`, long: true };
}
