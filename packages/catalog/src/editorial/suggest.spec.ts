import type { EntityType } from "@featurevisor/types";

import type { UncommittedFile } from "../repository";
import { suggestBranch, suggestMessage, toBranchName } from "./suggest";

function file(
  change: UncommittedFile["change"],
  kind: EntityType | undefined,
  key: string,
  more: Partial<UncommittedFile> = {},
): UncommittedFile {
  return {
    file: `${key}.yml`,
    change,
    ...(kind && { definition: { kind, key } }),
    hash: "",
    diff: "",
    hints: [],
    ...more,
  };
}

const share = (from: number, to: number, place = "/rules/production/@everyone") =>
  file("update", "feature", "checkout", {
    diff: [
      "--- a/features/checkout.yml",
      "+++ b/features/checkout.yml",
      `@@ -7,3 +7,3 @@ ${place}`,
      "     - key: everyone",
      `-      percentage: ${from}`,
      `+      percentage: ${to}`,
      "",
    ].join("\n"),
  });

describe("the message that is suggested for a commit", () => {
  test("says how a rollout goes on, and for whom", () => {
    expect(suggestMessage([share(5, 10)])).toBe("Roll out checkout to 10% in production");
    expect(suggestMessage([share(50, 10)])).toBe("Roll back checkout to 10% in production");
    expect(suggestMessage([share(50, 0)])).toBe("Pause checkout in production");
    expect(suggestMessage([share(0, 2.5, "/rules/@everyone")])).toBe("Roll out checkout to 2.5%");
    expect(suggestMessage([share(5, 10, "/rules/production/@netherlands")])).toBe(
      "Roll out checkout to 10% in production, for netherlands",
    );
  });

  test("names what was changed, as far as it fits", () => {
    expect(suggestMessage([file("update", "feature", "checkout")])).toBe("Update feature checkout");
    expect(
      suggestMessage([file("create", "segment", "beta"), file("update", "feature", "checkout")]),
    ).toBe("Add segment beta and update feature checkout");
    expect(
      suggestMessage([file("update", "feature", "one"), file("update", "feature", "two")]),
    ).toBe("Update features one and two");
    expect(suggestMessage([file("rename", "feature", "two", { previousKey: "one" })])).toBe(
      "Rename feature one to two",
    );
    expect(suggestMessage([file("delete", "query", "old")])).toBe("Remove saved query old");
    expect(suggestMessage([file("update", undefined, "featurevisor.config.js")])).toBe(
      "Update the configuration",
    );
  });

  test("says in which sets", () => {
    const inSet = (set: string, key = "checkout") =>
      file("update", "feature", key, { definition: { kind: "feature", key, set } });
    expect(suggestMessage([inSet("dev"), inSet("staging")])).toBe(
      "Update feature checkout in dev and staging",
    );
    expect(suggestMessage([inSet("dev"), inSet("dev", "payment")])).toBe(
      "Update features checkout and payment in dev",
    );
    const inShop = { ...share(5, 10), definition: inSet("shop").definition };
    expect(suggestMessage([inShop])).toBe("Roll out checkout to 10% in production of shop");
  });

  test("counts them where their names are too much", () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      file("update", "feature", `checkout.payments.method${index}`),
    );
    expect(suggestMessage(many)).toBe("Update 12 features");
    expect(suggestMessage([...many, file("create", "attribute", "country")])).toBe(
      "Add an attribute and update 12 features",
    );
    expect(
      suggestMessage([
        ...many,
        file("update", "variable", "fees"),
        file("create", "attribute", "country"),
      ]),
    ).toBe("Add an attribute, and update 12 features and a variable");
  });

  test("leaves specs to what they are for, unless there is nothing else", () => {
    const spec = file("update", "test", "checkout");
    expect(suggestMessage([share(5, 10), spec])).toBe("Roll out checkout to 10% in production");
    expect(suggestMessage([spec])).toBe("Update test checkout");
    expect(suggestMessage([])).toBe("");
  });
});

describe("a name for a branch", () => {
  test("is what was typed, as far as Git takes it", () => {
    const names = {
      "checkout tweaks ": "checkout-tweaks",
      "frodo/ABC-1": "frodo/ABC-1",
      "a..b~c^d:e?f*g[h\\i": "a-b-c-d-e-f-g-h-i",
      "-f": "f",
      "/.hidden//x.lock/": "hidden/x",
      "@{-1}": "1}",
      länder: "länder",
      "@": undefined,
      " .. ": undefined,
    };
    for (const [typed, name] of Object.entries(names)) {
      expect([typed, toBranchName(typed)]).toEqual([typed, name]);
    }
  });

  test("is suggested by what the commit says", () => {
    const names = {
      "Roll out checkoutFlow to 12.5% in production, for germany": "roll-out-checkoutFlow-to-12.5",
      "Roll out checkoutFlow to 20% in dev": "roll-out-checkoutFlow-to-20-in-dev",
      "ABC-1: Reach a few more": "ABC-1-reach-a-few-more",
      "Add a segment, update 2 features and a variable, and rename a feature": "add-a-segment",
      "Say on every page of the checkout who it is that sells what is in there":
        "say-on-every-page-of-the-checkout-who",
      [`Add feature ${"x".repeat(60)}`]: "add-feature",
      ["x".repeat(60)]: "x".repeat(38),
      "": undefined,
      "…": undefined,
    };
    for (const [message, name] of Object.entries(names)) {
      expect([message, suggestBranch(message, [])]).toEqual([message, name]);
    }
    expect(suggestBranch("Add city", ["add-city", "add-city-2"])).toBe("add-city-3");
  });
});
