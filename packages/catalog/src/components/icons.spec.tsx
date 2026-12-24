import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DRAWINGS, KIND_DRAWINGS, type Drawing } from "./iconDrawings";
import { Icon, KindIcon } from "./icons";

const ALL: Array<[string, Drawing]> = Object.entries({ ...KIND_DRAWINGS, ...DRAWINGS });

describe("Catalog icons", () => {
  it("gives every kind of page and definition a part that is lit", () => {
    for (const [name, [, lit]] of Object.entries(KIND_DRAWINGS))
      expect([name, lit]).not.toContain(undefined);
  });

  it("draws no two icons alike", () => {
    const paths = ALL.map(([, drawing]) => drawing.join(" "));
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("starts every line and shape on the grid", () => {
    for (const [name, drawing] of ALL) {
      for (const [, x, y] of drawing.join("").matchAll(/M(-?[\d.]+)[ ,]?(-?[\d.]+)/g)) {
        expect([
          name,
          Number(x) >= 0 && Number(x) <= 16,
          Number(y) >= 0 && Number(y) <= 16,
        ]).toEqual([name, true, true]);
      }
      expect([name, drawing.join("").includes("NaN")]).toEqual([name, false]);
    }
  });

  it("has one colour until it is lit or goes out", () => {
    expect(renderToStaticMarkup(<KindIcon kind="feature" />)).not.toMatch(/accent|slate/);
    expect(renderToStaticMarkup(<KindIcon kind="feature" light="on" />)).toMatch(
      /<path d="[^"]+"><\/path><path d="[^"]+"[^>]* class="fill-accent"/,
    );
    expect(renderToStaticMarkup(<KindIcon kind="feature" light="off" />)).toContain(
      'class="fill-slate-300"',
    );
  });

  it("lights an action as a whole, since it is lines alone", () => {
    expect(renderToStaticMarkup(<Icon name="external" light="on" />)).toContain(
      'class="stroke-accent"',
    );
    expect(renderToStaticMarkup(<Icon name="external" />)).not.toContain("accent");
  });

  it("stays out of what a screen reader says", () => {
    expect(renderToStaticMarkup(<Icon name="search" />)).toContain('aria-hidden="true"');
  });
});
