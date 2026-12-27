import { moveEnd, setWeight, splitEvenly, sum } from "./weights";

describe("moveEnd", () => {
  test("gives to one what it takes from the next", () => {
    expect(moveEnd([50, 30, 20], 0, 60)).toEqual([60, 20, 20]);
    expect(moveEnd([50, 30, 20], 1, 90)).toEqual([50, 40, 10]);
  });

  test("goes no further than the two of them", () => {
    expect(moveEnd([50, 30, 20], 1, 10)).toEqual([50, 0, 50]);
    expect(moveEnd([50, 30, 20], 0, 95)).toEqual([80, 0, 20]);
  });
});

describe("setWeight", () => {
  test("is made up for by the next one, and of the last by the one before", () => {
    expect(setWeight([50, 50], 0, 20)).toEqual([20, 80]);
    expect(setWeight([50, 30, 20], 1, 40)).toEqual([50, 40, 10]);
    expect(setWeight([50, 30, 20], 2, 30)).toEqual([50, 20, 30]);
    expect(setWeight([20, 40, 40], 2, 70)).toEqual([20, 10, 70]);
    expect(setWeight([20, 40, 40], 2, 90)).toEqual([10, 0, 90]);
  });

  test("takes from the others once the next one has nothing left", () => {
    expect(setWeight([50, 30, 20], 0, 90)).toEqual([90, 0, 10]);
    expect(setWeight([50, 30, 20], 0, 100)).toEqual([100, 0, 0]);
  });

  test("comes to a hundred in thirds too, and when it did not before", () => {
    expect(setWeight([33.33, 33.33, 33.34], 0, 33.333)).toEqual([33.333, 33.327, 33.34]);
    expect(setWeight([10, 10], 0, 30)).toEqual([30, 70]);
    expect(setWeight([100], 0, 100)).toEqual([100]);
  });

  test("whatever the shares are", () => {
    for (let index = 0; index < 4; index++) {
      for (let weight = 0; weight <= 100; weight += 7.7) {
        const next = setWeight([12.5, 37.5, 0, 50], index, weight);
        expect(sum(next)).toBe(100);
        expect(Math.min(...next)).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

test("splitEvenly comes to a hundred with nobody a hundredth apart", () => {
  expect(splitEvenly(2)).toEqual([50, 50]);
  expect(splitEvenly(3)).toEqual([33.34, 33.33, 33.33]);
  for (let count = 1; count <= 12; count++) {
    const weights = splitEvenly(count);
    expect(sum(weights)).toBe(100);
    expect(Math.max(...weights) - Math.min(...weights)).toBeLessThan(0.011);
  }
});
