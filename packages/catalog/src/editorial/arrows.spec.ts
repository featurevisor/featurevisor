import { findNext, type Box } from "./arrows";

const box = (left: number, top: number, width = 60, height = 20): Box => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

describe("where the arrow keys lead", () => {
  // A name, conditions of three lines, a percentage and two buttons, with values below them
  const row = [box(0, 0), box(100, 0, 200, 60), box(400, 0), box(600, 0, 24), box(630, 0, 24)];
  const values = [box(100, 80), box(250, 84, 100, 40), box(600, 80, 24), box(250, 140, 30)];
  const all = [...row, ...values];
  const go = (from: number, way: Parameters<typeof findNext>[2], left?: number) =>
    findNext(all[from], all, way, left);

  it("is the nearest on the next line, whatever that line has", () => {
    expect(go(0, "down")).toBe(5);
    expect(go(1, "down")).toBe(5);
    expect(go(2, "down")).toBe(6);
    expect(go(4, "down")).toBe(7);
    // Only one thing is on the last line
    expect(go(7, "down")).toBe(8);
    expect(go(8, "down")).toBe(-1);
  });

  it("goes back up to the column it came from", () => {
    expect(go(8, "up", 600)).toBe(6);
    expect(go(8, "up", 250)).toBe(6);
    expect(go(6, "up", 250)).toBe(1);
    expect(go(0, "up")).toBe(-1);
  });

  it("stays on its line sideways", () => {
    expect(go(0, "right")).toBe(1);
    expect(go(1, "right")).toBe(2);
    expect(go(2, "left")).toBe(1);
    expect(go(6, "left")).toBe(5);
    expect(go(4, "right")).toBe(-1);
  });
});
