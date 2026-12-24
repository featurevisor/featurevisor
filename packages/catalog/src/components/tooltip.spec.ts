import { placeTooltip } from "./tooltip";

const view = { width: 1000, height: 600 };
const size = { width: 100, height: 24 };

function at(left: number, top: number, width = 20, height = 20) {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

describe("where a tooltip goes", () => {
  it("sits above the middle of what it is about, and grows from there", () => {
    expect(placeTooltip(at(500, 300), size, view)).toEqual({
      left: 460,
      top: 270,
      origin: "bottom",
    });
  });

  it("goes below in the top bar, and wherever there is no room above", () => {
    const below = { left: 460, top: 36, origin: "top" };
    expect(placeTooltip(at(500, 10), size, view, { side: "bottom" })).toEqual(below);
    expect(placeTooltip(at(500, 10), size, view)).toEqual(below);
    expect(placeTooltip(at(500, 570), size, view, { side: "bottom" }).origin).toBe("bottom");
  });

  it("stays whole at the edges of the window", () => {
    expect(placeTooltip(at(4, 300), size, view).left).toBe(8);
    expect(placeTooltip(at(985, 300), size, view).left).toBe(892);
    // Beside the sidebar, which is not the page's to cover
    expect(placeTooltip(at(250, 300), size, { ...view, left: 240 }).left).toBe(248);
    expect(placeTooltip(at(4, 590), size, view, { side: "right" })).toEqual({
      left: 30,
      top: 568,
      origin: "left",
    });
  });

  it("starts at a small mark whose words read on along its row", () => {
    expect(placeTooltip(at(300, 300, 8, 20), size, view, { align: "start" }).left).toBe(292);
  });

  it("follows the pointer along something wide, rather than its far middle", () => {
    expect(placeTooltip(at(100, 300, 800), size, view, { x: 200 }).left).toBe(150);
    expect(placeTooltip(at(100, 300, 80), size, view, { x: 110 }).left).toBe(90);
  });
});
