import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Drawn, Icon, KindIcon, type Light } from "./icons";
import { BOLD } from "./iconSets/bold";
import { REGULAR } from "./iconSets/regular";
import type { IconSet } from "./iconSets/shapes";

const drawingsOf = (set: IconSet) => Object.entries({ ...set.kinds, ...set.icons });

describe("Catalog icons", () => {
  describe.each([
    ["regular", REGULAR],
    ["bold", BOLD],
  ])("%s", (_, set) => {
    const feature = (light?: Light) =>
      renderToStaticMarkup(<Drawn set={set} drawing={set.kinds.feature} light={light} />);

    it("gives every kind of page and definition a part that is lit", () => {
      const without = Object.entries(set.kinds).filter(([, [, lit]]) => !lit);
      expect(without).toEqual([]);
    });

    it("draws no two icons alike", () => {
      const paths = drawingsOf(set).map(([, drawing]) => drawing.join(" "));
      expect(new Set(paths).size).toBe(paths.length);
    });

    it("starts every line and shape on the grid", () => {
      for (const [name, drawing] of drawingsOf(set)) {
        const path = drawing.join("");
        const starts = [...path.matchAll(/M(-?[\d.]+)[ ,]?(-?[\d.]+)/g)];
        const outside = starts.filter(([, x, y]) => [x, y].some((n) => +n < 0 || +n > 16));
        expect([name, starts.length > 0, outside, path.includes("NaN")]).toEqual([
          name,
          true,
          [],
          false,
        ]);
      }
    });

    it("has one colour until it is lit or goes out", () => {
      expect(feature()).not.toMatch(/accent|slate/);
      expect(feature("on").match(/accent/g)).not.toBeNull();
      expect(feature("off")).toContain("slate-300");
    });

    it("lights only a part of a thing, and an action as a whole", () => {
      const line = `<path d="${set.kinds.feature[0]}"></path>`;
      expect(feature("on")).toContain(line);
      const action = renderToStaticMarkup(
        <Drawn set={set} drawing={set.icons.external} light="on" />,
      );
      expect(action).toContain(`<path d="${set.icons.external[0]}" class="stroke-accent"></path>`);
    });
  });

  it("draws the same things in both weights", () => {
    expect(Object.keys(BOLD.kinds).sort()).toEqual(Object.keys(REGULAR.kinds).sort());
    expect(Object.keys(BOLD.icons).sort()).toEqual(Object.keys(REGULAR.icons).sort());
  });

  it("uses the regular weight beside words", () => {
    expect(renderToStaticMarkup(<KindIcon kind="feature" />)).toContain("icon-regular");
    expect(renderToStaticMarkup(<Icon name="search" />)).toContain("icon-regular");
  });

  it("stays out of what a screen reader says", () => {
    expect(renderToStaticMarkup(<Icon name="search" />)).toContain('aria-hidden="true"');
  });
});
