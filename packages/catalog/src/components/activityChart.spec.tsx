import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import type { ActivityDay } from "../types";
import { parsePeriod } from "../pages/HistoryPage";
import { ActivityChart, describePeriodRange, getActivityPeriods } from "./activityChart";

jest.mock("react-markdown", () => () => null);

const commits = (periods: Array<{ commits: number }>) =>
  periods.reduce((sum, period) => sum + period.commits, 0);

describe("the activity chart's periods", () => {
  it("takes the finest unit that fits, and counts every commit once", () => {
    const days: ActivityDay[] = [
      ["2026-01-01", 1, 3],
      ["2026-01-20", 2, 4],
    ];
    const byDay = getActivityPeriods(days, 40);
    expect(byDay.unit).toBe("day");
    expect(commits(byDay.periods)).toBe(3);

    const byWeek = getActivityPeriods([...days, ["2026-06-30", 5, 5]], 40);
    expect(byWeek.unit).toBe("week");
    expect(commits(byWeek.periods)).toBe(8);
    // Weeks start on Monday, and the quiet ones between are kept
    expect(byWeek.periods[0]).toMatchObject({ from: "2025-12-29", to: "2026-01-04", commits: 1 });
    expect(byWeek.periods.some((period) => period.commits === 0)).toBe(true);

    const byMonth = getActivityPeriods([...days, ["2028-06-30", 5, 5]], 40);
    expect(byMonth.unit).toBe("month");
    expect(byMonth.periods).toHaveLength(30);
    expect(byMonth.periods[1]).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
  });

  it("runs to the day the Catalog was made, so a quiet project looks quiet", () => {
    const { periods } = getActivityPeriods([["2026-01-01", 1, 1]], 40, "2026-02-01T10:00:00Z");
    expect(periods[periods.length - 1].to).toBe("2026-02-01");
    expect(getActivityPeriods([], 40).periods).toEqual([]);
  });

  it("is as tall as its busiest period needs, and names that period's count", () => {
    const chart = (commits: number) =>
      renderToStaticMarkup(
        <MemoryRouter>
          <ActivityChart
            activity={[
              ["2026-01-01", 1, 1],
              ["2026-01-02", commits, commits],
            ]}
            limit={40}
            hrefOf={() => ""}
          />
        </MemoryRouter>,
      );
    expect(chart(1)).toContain("height:25px");
    expect(chart(2)).toContain("height:50px");
    expect(chart(4)).toContain("height:100px");
    expect(chart(40)).toContain("height:100px");
    expect(chart(1)).toContain(">1 commit<");
    expect(chart(40)).toContain(">40 commits<");
  });

  it("names a period by what it is", () => {
    expect(describePeriodRange({ from: "2026-02-01", to: "2026-02-28" })).toMatch(/^February/);
    expect(describePeriodRange({ from: "2026-02-02", to: "2026-02-08" })).toContain(" to ");
    expect(describePeriodRange({ from: "2026-02-02", to: "2026-02-02" })).not.toContain(" to ");
  });

  it("ignores a period in the address that is none", () => {
    expect(parsePeriod("2026-02-02..2026-02-08")).toEqual({ from: "2026-02-02", to: "2026-02-08" });
    for (const value of [null, "", "2026-02", "2026-99-99..2026-99-99", "2026-02-08..2026-02-02"])
      expect(parsePeriod(value)).toBeUndefined();
  });
});
