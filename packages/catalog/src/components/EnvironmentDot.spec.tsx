import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";

jest.mock("react-markdown", () => () => null);

let mockIndex: unknown;
jest.mock("../useCatalogIndex", () => ({
  useCatalogIndex: () => ({ index: mockIndex, error: null }),
}));

import { CatalogProvider } from "../context/CatalogContext";
import type { DependencyMap } from "../dependencyMap";
import { ListPage } from "../pages/ListPage";
import type { CatalogIndex, CatalogManifest, EntitySummary } from "../types";
import { DependencyMapView } from "./dependencyMap";
import { describeEnvironmentStatus, EnvironmentDot } from "./EnvironmentDot";
import { RelatedEntities } from "./relatedEntities";

const manifest: CatalogManifest = {
  schemaVersion: "1",
  generatedAt: "",
  sets: false,
  setKeys: [],
  projectConfig: { tags: [] },
  paths: { projectHistory: "data/project/history" },
  counts: {},
};

function withIndex(entities: Partial<Record<string, Array<Partial<EntitySummary>>>>) {
  mockIndex = {
    set: "",
    counts: {},
    entities: Object.fromEntries(
      Object.entries(entities).map(([type, list]) => [
        type,
        (list || []).map((entity) => ({ href: "", ...entity })),
      ]),
    ),
  } as unknown as CatalogIndex;
}

const held = {
  environmentStatus: "other" as const,
  environmentStatusEnvironment: "production",
  environmentStatusHeldBy: ["liveChat"],
};

describe("what the dot says", () => {
  it("says whether users can get a feature, and what holds it back", () => {
    expect(
      describeEnvironmentStatus({
        environmentStatus: "production",
        environmentStatusEnvironment: "production",
      }),
    ).toBe("Enabled in production");
    expect(describeEnvironmentStatus(held)).toBe(
      "Enabled outside production only. Held back in production by liveChat.",
    );
    expect(
      describeEnvironmentStatus({
        environmentStatus: "disabled",
        environmentStatusEnvironment: "production",
        environmentStatusHeldBy: ["liveChat", "chatBeta"],
      }),
    ).toBe("Disabled everywhere. Held back in production by liveChat and chatBeta.");
    expect(describeEnvironmentStatus({ environmentStatus: "enabled" })).toBe("Enabled");
    expect(
      describeEnvironmentStatus({
        environmentStatus: "disabled",
        environmentStatusHeldBy: ["liveChat", "chatBeta", "supportHours", "agents"],
      }),
    ).toBe("Disabled. Held back by liveChat, chatBeta and 2 more.");
    expect(describeEnvironmentStatus(undefined)).toBeUndefined();
  });

  it("names the production environment as the project names it", () => {
    expect(describeEnvironmentStatus({ ...held, environmentStatusEnvironment: "prod-eu" })).toBe(
      "Enabled outside prod-eu only. Held back in prod-eu by liveChat.",
    );
  });
});

describe("the dot", () => {
  it("pulses green when users can get the feature, and labels itself", () => {
    const html = renderToStaticMarkup(
      <EnvironmentDot
        summary={{ environmentStatus: "production", environmentStatusEnvironment: "production" }}
      />,
    );
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="Enabled in production"');
    expect(html).toContain("animate-ping");
    expect(html).toContain("motion-reduce:hidden");
    expect(html).toContain("h-3 w-3");
  });

  it("is amber or grey without a halo otherwise, and smaller when asked", () => {
    const amber = renderToStaticMarkup(<EnvironmentDot summary={held} size="sm" />);
    expect(amber).toContain("bg-amber-500");
    expect(amber).toContain("h-2 w-2");
    expect(amber).not.toContain("animate-ping");

    const grey = renderToStaticMarkup(
      <EnvironmentDot
        summary={{ environmentStatus: "disabled", environmentStatusEnvironment: "production" }}
      />,
    );
    expect(grey).toContain("bg-slate-400");
  });

  it("turns grey light on a dark fill, and keeps still when asked", () => {
    const grey = {
      environmentStatus: "disabled" as const,
      environmentStatusEnvironment: "production",
    };
    expect(renderToStaticMarkup(<EnvironmentDot summary={grey} inverse />)).toContain(
      "bg-white/45",
    );
    expect(
      renderToStaticMarkup(
        <EnvironmentDot summary={{ environmentStatus: "enabled" }} pulse={false} />,
      ),
    ).not.toContain("animate-ping");
  });

  it("sits on a line set like its key, centred on the key's lowercase letters", () => {
    // `vertical-align: middle` puts the dot's centre at the baseline plus half the x-height of an
    // invisible line set like the key, so it lines up with lowercase keys in any font
    const map = renderToStaticMarkup(<EnvironmentDot summary={held} size="sm" />);
    expect(map).toContain(
      '<span class="block whitespace-nowrap text-sm leading-5">\u200b<span class="relative inline-block align-middle h-2 w-2">',
    );

    const list = renderToStaticMarkup(
      <EnvironmentDot summary={held} line="text-sm leading-snug" />,
    );
    expect(list).toContain('<span class="block whitespace-nowrap text-sm leading-snug">');
  });

  it("draws nothing without a status", () => {
    expect(renderToStaticMarkup(<EnvironmentDot summary={{}} />)).toBe("");
  });
});

describe("the dot where features are listed", () => {
  const features = [
    { key: "chatFileUpload", ...held },
    {
      key: "liveChat",
      environmentStatus: "production" as const,
      environmentStatusEnvironment: "production",
    },
  ];

  it("shows in list rows with the held back sentence", () => {
    withIndex({ feature: features });
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/features"]}>
        <CatalogProvider initialManifest={manifest}>
          <Routes>
            <Route path="/:entityPath" element={<ListPage />} />
          </Routes>
        </CatalogProvider>
      </MemoryRouter>,
    );
    expect(html).toContain(
      'aria-label="Enabled outside production only. Held back in production by liveChat."',
    );
    expect(html).toContain('aria-label="Enabled in production"');
  });

  it("shows in related rows at 8 px, in the list's green", () => {
    withIndex({ feature: features });
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <RelatedEntities
          title="Required by"
          type="feature"
          values={["chatFileUpload", "liveChat"]}
        />
      </MemoryRouter>,
    );
    expect(html).toContain(
      'aria-label="Enabled outside production only. Held back in production by liveChat."',
    );
    expect(html).toContain("bg-green-500");
    expect(html).not.toContain("emerald");
    expect(html).toContain("h-2 w-2");
  });
});

describe("the dot in the dependency map", () => {
  const node = (id: string) => {
    const [type, key] = id.split(":");
    return { id, type, key } as DependencyMap["center"];
  };

  // Keys long enough for the dot's room to widen a column past its narrowest
  const map: DependencyMap = {
    center: node("feature:chatFileUploadsEnabled"),
    dependencies: [[node("feature:liveChatForCustomersNow"), node("segment:customersInEuropeNow")]],
    dependents: [[node("variable:uploadSettingsForChat")]],
    edges: [
      { from: "feature:liveChatForCustomersNow", to: "feature:chatFileUploadsEnabled" },
      { from: "segment:customersInEuropeNow", to: "feature:chatFileUploadsEnabled" },
      { from: "feature:chatFileUploadsEnabled", to: "variable:uploadSettingsForChat" },
    ],
    more: { dependencies: 0, dependents: 0 },
  };

  function render() {
    withIndex({
      feature: [
        {
          key: "chatFileUploadsEnabled",
          ...held,
          environmentStatusHeldBy: ["liveChatForCustomersNow"],
        },
        {
          key: "liveChatForCustomersNow",
          environmentStatus: "disabled",
          environmentStatusEnvironment: "production",
        },
      ],
      segment: [{ key: "customersInEuropeNow" }],
      variable: [{ key: "uploadSettingsForChat" }],
    });
    return renderToStaticMarkup(
      <MemoryRouter>
        <DependencyMapView map={map} />
      </MemoryRouter>,
    );
  }

  it("draws the dot inside feature boxes, the middle one included, with no tooltip of its own", () => {
    const html = render();
    expect(html).toContain('aria-label="Disabled everywhere"');
    expect(html).toContain(
      'aria-label="Enabled outside production only. Held back in production by liveChatForCustomersNow."',
    );
    expect(html).toContain('title="liveChatForCustomersNow\nDisabled everywhere"');
  });

  it("leaves room for a dot in every box of a column holding a feature, so keys start level", () => {
    const html = render();
    // The feature, the segment beside it and the middle, but not the variable's column
    expect(html.match(/grid-cols-\[0\.5rem_minmax\(0,1fr\)\]/g)).toHaveLength(3);
  });

  it("hangs the dot on the key's line, still, and light on the middle box's dark fill", () => {
    const html = render();
    // The dot shares the key's row, after the type line, so it sits level with the key
    expect(html).toMatch(/row-start-2 flex justify-center"><span role="img"/);
    expect(html).not.toContain("animate-ping");
    // The middle feature is amber here, so its dot keeps the colour of what users get
    expect(html).toMatch(
      /aria-label="Enabled outside production only\. Held back[^"]*"[^>]*>.*?<span class="absolute inset-0 rounded-full bg-amber-500"/,
    );
  });

  it("widens only columns holding a feature", () => {
    const html = render();
    const widths = [...html.matchAll(/width:(\d+)px;height:(?:44|52)px/g)].map((match) =>
      Number(match[1]),
    );
    // A column fits its longest key, 7.6 px a character and 28 px around it, and 14 px more
    // for the dot: 23 characters on the left with a feature, 22 in the middle, a feature, and
    // 21 on the right without one
    expect(new Set(widths)).toEqual(new Set([217, 209, 188]));
  });

  it("moves a column's narrowest and widest by the dot's room when it holds a feature", () => {
    const long = (type: string) => node(`${type}:${"a".repeat(40)}`);
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <DependencyMapView
          map={{
            center: node("feature:checkout"),
            dependencies: [[long("feature"), long("segment")]],
            dependents: [[long("variable")]],
            edges: [],
            more: { dependencies: 0, dependents: 0 },
          }}
        />
      </MemoryRouter>,
    );
    const widths = [...html.matchAll(/width:(\d+)px;height:44px/g)].map((match) =>
      Number(match[1]),
    );
    expect(widths).toEqual([262, 262, 248]);

    // The middle's key keeps the room the narrowest column gave it before the dot
    const short = renderToStaticMarkup(
      <MemoryRouter>
        <DependencyMapView
          map={{
            center: node("feature:checkoutRedesign"),
            dependencies: [[node("attribute:userId")]],
            dependents: [],
            edges: [],
            more: { dependencies: 0, dependents: 0 },
          }}
        />
      </MemoryRouter>,
    );
    expect(short).toMatch(/width:166px;height:52px/);
    expect(short).toMatch(/width:152px;height:44px/);
  });
});
