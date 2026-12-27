import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import type { EntitySummary } from "../types";
import { Popover } from "./menu";
import { RolloutMap } from "./rolloutMap";
import { Segments, Tabs } from "./ui";

const render = (node: React.ReactNode) => renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);

describe("one of a few", () => {
  it("marks the chosen button", () => {
    const html = render(
      <Segments
        label="Environment"
        value="staging"
        options={["staging", "production"].map((value) => ({ value, label: value }))}
      />,
    );
    expect(html).toContain('role="group" aria-label="Environment"');
    expect(html).toMatch(/aria-pressed="true"[^>]*data-chosen="true"[^>]*>staging</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>production</);
    expect(html.match(/data-chosen/g)).toHaveLength(1);
  });

  it("marks the chosen link, when each has an address", () => {
    const html = render(
      <Segments
        label="Status"
        value="open"
        options={[
          { value: "open", label: "Open", to: "/deadlines" },
          { value: "done", label: "Done", to: "/deadlines?status=done" },
        ]}
      />,
    );
    expect(html).not.toContain("<button");
    expect(html).toMatch(/aria-current="true"[^>]*>Open</);
    expect(html).toMatch(/href="\/deadlines\?status=done"[^>]*>Done</);
  });
});

describe("what a button opens", () => {
  it("is there while open, growing from the corner it hangs from", () => {
    expect(render(<Popover open={false}>Choices</Popover>)).toBe("");
    const html = render(
      <Popover open role="menu" align="right">
        Choices
      </Popover>,
    );
    expect(html).toContain('role="menu"');
    expect(html).toContain("origin-top-right");
    expect(html).toContain("pop-in");
    expect(html).not.toContain("inert");
  });
});

describe("the rollout map", () => {
  const feature = (key: string, staging: number, production: number) =>
    ({
      key,
      href: "",
      rollouts: [
        [staging, staging],
        [production, production],
      ],
    }) as unknown as EntitySummary;

  it("orders features by where their rollout ends, and holds both fills to move between", () => {
    const html = render(
      <RolloutMap
        environments={["staging", "production"]}
        environment="production"
        grouping="none"
        features={[feature("first", 100, 0), feature("second", 0, 100), feature("third", 50, 50)]}
      />,
    );
    const names = [...html.matchAll(/data-tip="(\w+): /g)].map((match) => match[1]);
    expect(names).toEqual(["second", "third", "first"]);
    // A cell at 0% keeps its fill, covered, so another environment can uncover it
    expect(html.match(/clip-path:inset/g)?.length).toBeGreaterThanOrEqual(names.length);
  });
});

describe("the tabs of a definition", () => {
  const items = [
    { to: "variations", label: "Variations", count: 0 },
    { to: "rules", label: "Rules", count: 3 },
    { to: "history", label: "History" },
  ];
  const tabOf = (html: string, label: string) =>
    html.match(new RegExp(`<(a|span)[^>]*>${label}.*?</\\1>`))![0];

  it("tells an empty one from the others, and does not open it", () => {
    const html = render(<Tabs items={items} />);
    expect(tabOf(html, "Variations")).toContain('aria-disabled="true"');
    expect(tabOf(html, "Variations")).toContain("text-slate-400");
    expect(html).toContain("(none)");
    expect(html).not.toContain('href="/variations"');
    expect(tabOf(html, "Rules")).not.toContain("text-slate-400");
    // What it holds is not known, which is not the same as nothing
    expect(tabOf(html, "History")).not.toContain("text-slate-400");
  });

  it("looks the same where something can be added, and opens", () => {
    const html = render(<Tabs items={items} opensEmpty />);
    expect(html).toContain('href="/variations"');
    expect(tabOf(html, "Variations")).toContain("text-slate-400");
    expect(html).toContain("(none)");
    // A phone keeps it too, as there is no other way to it
    expect(html).not.toContain("max-sm:hidden");
    expect(html).not.toContain("aria-disabled");
  });
});
