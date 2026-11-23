// Hidden gems: songs with few plays next to the artist's others that still
// carry subgenres the user likes. The thresholds are a first guess.

// Fewer known play counts than this and "low next to the rest" means little.
const MIN_SONGS = 5;
// Bottom share of the artist's play count spread that counts as low.
const LOW_SHARE = 0.25;

/** Whether a play count is in the bottom part of the artist's known play counts. */
export function isLowPlays(playcount: number, artistPlaycounts: number[]): boolean {
  if (artistPlaycounts.length < MIN_SONGS) return false;
  const sorted = [...artistPlaycounts].sort((a, b) => a - b);
  const cutoff = sorted[Math.floor((sorted.length - 1) * LOW_SHARE)];
  return playcount <= cutoff;
}

/** Low plays, and tagged with at least one subgenre the user likes. */
export function isGem(playcount: number, artistPlaycounts: number[], tags: string[], liked: Set<string>): boolean {
  return isLowPlays(playcount, artistPlaycounts) && tags.some((tag) => liked.has(tag));
}
