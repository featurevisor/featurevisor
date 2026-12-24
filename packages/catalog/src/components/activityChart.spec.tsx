import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";

import type { ActivityDay } from "../types";
import { parsePeriod } from "../pages/HistoryPage";
import {
  ActivityChart,
  describePeriodRange,
  getActivityPeriods,
  getAxisLabels,
} from "./activityChart";

jest.mock("react-markdown", () => () => null);

const commits = (periods: Array<{ commits: number }>) =>
  periods.reduce((sum, period) => sum + period.commits, 0);

/** A commit on the first day, and one on the last of so many */
const lasting = (days: number): ActivityDay[] => {
  const last = new Date(Date.UTC(2026, 0, days)).toISOString().slice(0, 10);
  return days > 1
    ? [
        ["2026-01-01", 1, 3],
        [last, 2, 4],
      ]
    : [["2026-01-01", 1, 3]];
};

describe("the activity chart's periods", () => {
  it("takes the unit whose bars fill the width best, and counts every commit once", () => {
    const drawn = (days: number, width: number) => {
      const { unit, periods } = getActivityPeriods(lasting(days), width);
      expect(commits(periods)).toBe(days > 1 ? 3 : 1);
      return `${periods.length} ${unit}s`;
    };
    // The box on the overview
    expect(drawn(5, 430)).toBe("13 days");
    expect(drawn(40, 430)).toBe("40 days");
    expect(drawn(100, 430)).toBe("15 weeks");
    expect(drawn(300, 430)).toBe("44 weeks");
    expect(drawn(900, 430)).toBe("30 months");
    expect(drawn(2600, 430)).toBe("29 quarters");
    // The page of the history has more room, and a phone has less
    expect(drawn(100, 1100)).toBe("100 days");
    expect(drawn(900, 1100)).toBe("129 weeks");
    expect(drawn(2600, 1100)).toBe("86 months");
    expect(drawn(70, 320)).toBe("11 weeks");
  });

  it("never draws bars too thin to point at, nor few with much room between", () => {
    for (const width of [280, 330, 430, 700, 1100, 1600])
      for (let days = 1; days < 3650; days += 13) {
        const slot = width / getActivityPeriods(lasting(days), width).periods.length;
        expect(slot).toBeGreaterThan(5);
        expect(slot).toBeLessThan(42);
      }
  });

  it("starts weeks on Monday and months on the first, with the quiet ones between", () => {
    const { periods } = getActivityPeriods(lasting(100), 430);
    expect(periods[0]).toMatchObject({ from: "2025-12-29", to: "2026-01-04", commits: 1 });
    expect(periods.filter((period) => period.commits === 0)).toHaveLength(13);
    const months = getActivityPeriods(lasting(900), 430).periods;
    expect(months[1]).toMatchObject({ from: "2026-02-01", to: "2026-02-28" });
    const quarters = getActivityPeriods(lasting(2600), 430).periods;
    expect(quarters[1]).toMatchObject({ from: "2026-04-01", to: "2026-06-30" });
  });

  it("runs to the day the Catalog was made, so a quiet project looks quiet", () => {
    const { periods } = getActivityPeriods([["2026-01-01", 1, 1]], 430, "2026-02-01T10:00:00Z");
    expect(periods[periods.length - 1].to).toBe("2026-02-01");
    expect(getActivityPeriods([], 430).periods).toEqual([]);
  });

  it("names the dates that fit below, never two on top of each other", () => {
    for (const width of [280, 430, 1100])
      for (let days = 1; days < 3650; days += 13) {
        const { unit, periods } = getActivityPeriods(lasting(days), width);
        const labels = getAxisLabels(periods, unit, width);
        expect(labels.length).toBeGreaterThan(0);
        labels.forEach(({ left, text }, index) => {
          const room = (labels[index + 1]?.left ?? width) - left;
          expect(room).toBeGreaterThanOrEqual(text.length * 6);
        });
      }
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
            hrefOf={() => ""}
          />
        </MemoryRouter>,
      );
    expect(chart(1)).toContain("height:25px");
    expect(chart(2)).toContain("height:50px");
    expect(chart(4)).toContain("height:100px");
    expect(chart(40)).toContain("height:100px");
    expect(chart(1)).toContain(">1 commit in a day<");
    expect(chart(40)).toContain(">40 commits in a day<");
  });

  it("names a period by what it is", () => {
    expect(describePeriodRange({ from: "2026-02-01", to: "2026-02-28" })).toMatch(/^February/);
    expect(describePeriodRange({ from: "2026-04-01", to: "2026-06-30" })).toMatch(
      /^April to June 2026/,
    );
    expect(describePeriodRange({ from: "2026-02-02", to: "2026-02-08" })).toContain(" to ");
    expect(describePeriodRange({ from: "2026-02-02", to: "2026-02-02" })).not.toContain(" to ");
  });

  it("ignores a period in the address that is none", () => {
    expect(parsePeriod("2026-02-02..2026-02-08")).toEqual({ from: "2026-02-02", to: "2026-02-08" });
    for (const value of [null, "", "2026-02", "2026-99-99..2026-99-99", "2026-02-08..2026-02-02"])
      expect(parsePeriod(value)).toBeUndefined();
  });
});
