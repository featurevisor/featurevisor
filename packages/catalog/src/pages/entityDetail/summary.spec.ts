import type { EntityDetail, EntitySummary } from "../../types";
import { getDraftedRollout, getDraftedSummary, getForced } from "./summary";

jest.mock("react-markdown", () => () => null);

const everyone = (percentage: number) => ({ key: "everyone", conditions: "*", percentage });
const dutch = (percentage: number) => ({ key: "nl", conditions: "netherlands", percentage });
const inProduction = (...rules: unknown[]) => ({ rules: { production: rules } });

describe("how far a feature reaches while it is edited", () => {
  const read = (draft: object, saved: object, known?: [number, number]) =>
    getDraftedRollout(draft, saved, "production", known);

  test("is as the index has it until something it is made of changes", () => {
    const saved = inProduction(everyone(100));
    expect(read({ ...saved, description: "Another" }, saved, [0, 40])).toEqual([0, 40]);
    expect(read(inProduction(dutch(30), everyone(10)), saved, [0, 40])).toEqual([10, 30]);
  });

  test("stays nobody for as long as it requires what kept them out", () => {
    const requires = { conditions: { feature: "liveChat" } };
    const saved = { ...inProduction(everyone(100)), ...requires };
    expect(read({ ...inProduction(everyone(50)), ...requires }, saved, [0, 0])).toEqual([0, 0]);
    expect(read(inProduction(everyone(50)), saved, [0, 0])).toEqual([50, 50]);
    // It was the rules, and they let someone in now
    const off = { ...inProduction(everyone(0)), ...requires };
    expect(read({ ...inProduction(everyone(50)), ...requires }, off, [0, 0])).toEqual([0, 50]);
  });

  test("is nobody once it is archived or left out", () => {
    const saved = inProduction(everyone(100));
    expect(read({ ...saved, archived: true }, saved, [100, 100])).toEqual([0, 0]);
    expect(read({ ...saved, expose: { production: false } }, saved, [100, 100])).toEqual([0, 0]);
    expect(read({ ...saved, expose: { staging: false } }, saved, [100, 100])).toEqual([100, 100]);
  });

  test("is as a force entry for everyone says, and as the rules do once it is gone", () => {
    const saved = inProduction(everyone(40));
    const off = { ...saved, force: { production: [{ conditions: "*", enabled: false }] } };
    expect(read(off, saved, [40, 40])).toEqual([0, 0]);
    expect(read(saved, off, [0, 0])).toEqual([40, 40]);
    const on = { ...saved, force: { production: [{ conditions: "*", enabled: true }] } };
    expect(read(on, saved, [40, 40])).toEqual([100, 100]);
  });
});

test("only the first force entry for everyone counts, and only where it is about the flag", () => {
  const tester = { conditions: "userId == 'user-1'", enabled: true };
  const off = { conditions: "*", enabled: false };
  expect(getForced({ force: [tester, off] })).toBe(false);
  expect(getForced({ force: [{ conditions: "*", variation: "b" }, off] })).toBeUndefined();
  expect(getForced({ force: { staging: [off] } }, "production")).toBeUndefined();
  expect(getForced({})).toBeUndefined();
});

test("a page has the status and the deadlines of the draft", () => {
  const summary = {
    key: "checkout",
    href: "",
    rollouts: [
      [100, 100],
      [100, 100],
    ],
    environmentStatus: "production",
    environmentStatusEnvironment: "production",
    deadlines: ["remove\u001f2026-01-01"],
  } as EntitySummary;
  const saved = { rules: { staging: [everyone(100)], production: [everyone(100)] } };
  const draft = (entity: object, environments: string[] | undefined = ["staging", "production"]) =>
    getDraftedSummary(
      summary,
      { type: "feature", entity, saved } as unknown as EntityDetail,
      environments,
      undefined,
    );
  const off = [{ conditions: "*", enabled: false }];
  expect(draft({ ...saved, force: { production: off } }).environmentStatus).toBe("other");
  expect(draft({ ...saved, force: { staging: off } }).environmentStatus).toBe("production");
  expect(draft({ ...saved, archived: true })).toMatchObject({
    archived: true,
    environmentStatus: "disabled",
    deadlines: [],
  });
  expect(draft({ rules: [everyone(0)] }, undefined).environmentStatus).toBe("disabled");
});
