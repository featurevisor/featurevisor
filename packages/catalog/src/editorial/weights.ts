/** Shares in percent that always come to a hundred, whatever is done to one of them */

/** As written at most, since users are placed in one of 100,000 buckets */
export const round = (number: number) => Math.round(number * 1000) / 1000;

export const sum = (weights: number[]) =>
  round(weights.reduce((total, weight) => total + weight, 0));

/** Moves the end of a share, which is where the next one begins */
export function moveEnd(weights: number[], index: number, to: number): number[] {
  const both = weights[index] + weights[index + 1];
  const weight = Math.max(0, Math.min(both, round(to - sum(weights.slice(0, index)))));
  const next = weights.slice();
  next[index] = weight;
  next[index + 1] = round(both - weight);
  return next;
}

/**
 * Sets one share, which the one beside it makes up for: the next one, or the one before the last.
 * Only the line between those two moves then, so that the fewest get another variation. The others
 * keep what they have for as long as there is enough left.
 */
export function setWeight(weights: number[], index: number, weight: number): number[] {
  const next = weights.slice();
  next[index] = weight;
  let left = round(100 - weight);
  const others = [...weights.keys()].filter((position) => position !== index);
  const [nearest, ...rest] = [
    ...others.filter((position) => position > index),
    ...others.filter((position) => position < index).reverse(),
  ];
  for (const position of rest.reverse()) {
    next[position] = Math.min(next[position], left);
    left = round(left - next[position]);
  }
  if (nearest !== undefined) next[nearest] = left;
  return next;
}

/** As even as hundredths of a percent have it, with what is left over going to the first ones */
export function splitEvenly(count: number): number[] {
  const each = Math.floor(10000 / count);
  const left = 10000 - each * count;
  return Array.from({ length: count }, (_, index) => (each + (index < left ? 1 : 0)) / 100);
}
