/** A size in the unit a person reads. */

export const bytes = (count: number) => {
  if (count >= 1e9) {
    return `${+(count / 1e9).toFixed(1)} GB`;
  }

  if (count >= 1e6) {
    return `${Math.round(count / 1e6)} MB`;
  }

  return count >= 1e3 ? `${Math.round(count / 1e3)} KB` : '0 MB';
};
