/**
 * ` Did you mean "..."?` for the one candidate closest to a value, or nothing.
 * With `transpositions`, two neighbouring characters swapped count as one
 * edit, as in `titel` for `title`.
 */
export function suggestKey(
  value: string,
  candidates: string[],
  { transpositions = false }: { transpositions?: boolean } = {},
): string {
  // Suggestions are optional diagnostics, so bound work even for generated projects.
  if (value.length > 128 || candidates.length > 1000) return "";
  const limit = Math.min(2, Math.floor(value.length / 3));
  const distance = (candidate: string) => {
    if (candidate.length > 128 || Math.abs(candidate.length - value.length) > limit)
      return limit + 1;
    let before: number[] = [];
    let row = Array.from({ length: candidate.length + 1 }, (_, i) => i);
    for (let i = 0; i < value.length; i++) {
      const next = [i + 1];
      for (let j = 0; j < candidate.length; j++) {
        let cell = Math.min(
          next[j] + 1,
          row[j + 1] + 1,
          row[j] + (value[i] !== candidate[j] ? 1 : 0),
        );
        if (
          transpositions &&
          i > 0 &&
          j > 0 &&
          value[i] === candidate[j - 1] &&
          value[i - 1] === candidate[j]
        )
          cell = Math.min(cell, before[j - 1] + 1);
        next.push(cell);
      }
      before = row;
      row = next;
      if (Math.min(...row) > limit) return limit + 1;
    }
    return row[candidate.length];
  };
  const ranked = [...new Set(candidates.filter((key) => key.length <= 128))]
    .map((key) => ({ key, distance: distance(key) }))
    .sort((a, b) => a.distance - b.distance || a.key.localeCompare(b.key));
  const best = ranked[0];
  if (
    !best ||
    best.distance === 0 ||
    best.distance > limit ||
    ranked[1]?.distance === best.distance
  )
    return "";
  return ` Did you mean "${best.key}"?`;
}
