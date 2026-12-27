import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { EntitySummary } from "../types";
import { getRolloutState, matchesRolloutFilter, orderEnvironments } from "../rolloutState";
import { countTicks, describeRollout, formatPercentage, RolloutValue, Ticks } from "./rollout";

const feature = (rollouts?: Array<[number, number]>) =>
  ({ key: "checkout", href: "", rollouts }) as unknown as EntitySummary;

describe("a rollout in ticks", () => {
  it("never shows a small share as off, nor a large one as done", () => {
    expect([0, 0.1, 1, 5, 50, 99, 99.99, 100].map(countTicks)).toEqual([
      0, 1, 1, 1, 10, 19, 19, 20,
    ]);
    expect(countTicks(Number.NaN)).toBe(0);
  });

  it("draws what narrower rules reach beyond everyone's share in lighter ticks", () => {
    const html = renderToStaticMarkup(<Ticks everyone={10} highest={50} />);
    expect(html).toContain("calc(var(--tick-step) * 2)");
    expect(html).toContain("calc(var(--tick-step) * 10)");
    // Alone it says nothing to a screen reader, as the number beside it does
    expect(html).toContain('aria-hidden="true"');
    expect(renderToStaticMarkup(<Ticks everyone={50} />).match(/bg-accent/g)).toHaveLength(1);
  });

  it("says the same in words", () => {
    expect(describeRollout([0, 0], "production")).toBe("Off for everyone in production");
    expect(describeRollout([100, 100])).toBe("On for everyone");
    expect(describeRollout([10, 10], "production")).toBe("10% of everyone in production");
    expect(describeRollout([0, 30])).toBe("30% of users matching its rules");
    expect(describeRollout([10, 50], "staging")).toBe(
      "10% of everyone in staging, up to 50% for users matching a rule",
    );
    expect(formatPercentage(100 / 3)).toBe("33.33%");
  });

  it("marks a share of those a rule matches, which is not a share of everyone", () => {
    expect(renderToStaticMarkup(<RolloutValue rollout={[0, 30]} />)).toMatch(/30%.*<svg/);
    expect(renderToStaticMarkup(<RolloutValue rollout={[30, 30]} />)).not.toContain("<svg");
    expect(renderToStaticMarkup(<RolloutValue rollout={[0, 0]} />)).toContain("Off");
  });
});

describe("the state of a rollout", () => {
  it("tells a finished rollout from one still going", () => {
    expect(getRolloutState([0, 0])).toBe("off");
    expect(getRolloutState([100, 100])).toBe("everyone");
    expect(getRolloutState([10, 10])).toBe("partial");
    // Everyone's share is what is still going, however far a rule reaches
    expect(getRolloutState([10, 100])).toBe("partial");
    expect(getRolloutState([0, 50])).toBe("partial");
    expect(getRolloutState([0, 100])).toBe("some");
  });

  it("filters by an environment, production when none is named", () => {
    const environments = ["production", "staging"];
    const checkout = feature([
      [10, 10],
      [100, 100],
    ]);
    expect(orderEnvironments(environments)).toEqual(["staging", "production"]);
    expect(matchesRolloutFilter(checkout, "production=partial", environments)).toBe(true);
    expect(matchesRolloutFilter(checkout, "staging=everyone", environments)).toBe(true);
    expect(matchesRolloutFilter(checkout, "staging=partial", environments)).toBe(false);
    expect(matchesRolloutFilter(checkout, "partial", environments)).toBe(true);
    expect(matchesRolloutFilter(checkout, "nowhere=partial", environments)).toBe(false);
    expect(matchesRolloutFilter(feature(), "partial", environments)).toBe(false);
    // A project without environments has one rollout
    expect(matchesRolloutFilter(feature([[0, 0]]), "off", undefined)).toBe(true);
  });
});
