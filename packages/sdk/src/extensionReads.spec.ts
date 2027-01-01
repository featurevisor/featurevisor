import { createFeaturevisor } from "./instance";
import type { FeaturevisorModuleApi, ExtensionEvaluationScope, ExtensionRead } from "./modules";

const datafile = {
  schemaVersion: "4",
  revision: "1",
  segments: {},
  features: {
    checkout: {
      bucketBy: "userId",
      traffic: [{ key: "everyone", conditions: "*", percentage: 100000 }],
      variablesSchema: { limits: { type: "object", defaultValue: { rows: 5 } } },
    },
  },
  variables: {
    limit: {
      type: "integer",
      defaultValue: 10,
      overrides: [
        {
          key: "nl",
          conditions: [{ attribute: "country", operator: "equals", value: "nl" }],
          value: 20,
        },
      ],
    },
    list: { type: "object", defaultValue: { items: ["a", "b"] } },
    loop: {
      type: "integer",
      defaultValue: 1,
      overrides: [
        { key: "self", conditions: [{ variable: "loop", operator: "equals", value: 1 }], value: 2 },
      ],
    },
  },
};

function setup() {
  const diagnostics: { code: string; details: unknown }[] = [];
  const f = createFeaturevisor({
    datafile: JSON.parse(JSON.stringify(datafile)),
    context: { userId: "user-1", country: "nl", account: { plan: "paid" } },
    logLevel: "error",
    onDiagnostic: ({ code, details }) => diagnostics.push({ code, details }),
  });
  let api: FeaturevisorModuleApi | undefined;
  f.addModule({ name: "extension", setup: (given) => (api = given) as never });
  const read = (source: ExtensionRead, context = {}) =>
    api!.read({ type: "schema", key: "signUp", context }, (scope) => scope.read(source));
  return { f, api: api!, read, diagnostics };
}

describe("what an extension's evaluation reads", () => {
  it("reads attributes, global variables and features' variables as valueFrom does", () => {
    const { read } = setup();

    expect(read({ attribute: "country" })).toBe("nl");
    expect(read({ attribute: "account.plan" })).toBe("paid");
    expect(read({ attribute: "missing" })).toBeUndefined();
    expect(read({ variable: "limit" })).toBe(20);
    expect(read({ variable: "limit" }, { country: "de" })).toBe(10);
    expect(read({ variable: "list", path: ["items", 1] })).toBe("b");
    expect(read({ feature: "checkout", variable: "limits", path: ["rows"] })).toBe(5);
    expect(read({ variable: "missing" })).toBeUndefined();
  });

  it("reads sticky values, and what it reads is tracked and depends on the entry", () => {
    const { f, api, read } = setup();
    const seen: unknown[] = [];
    f.addModule({
      name: "observer",
      beforeEvaluation: (options) => {
        if (options.type === "variable") seen.push(options.dependencyOf);
        return options;
      },
    });

    const { result, reads } = api.track(() => read({ variable: "limit" }));
    expect(result).toBe(20);
    expect(reads.variables).toEqual(["limit"]);
    expect(reads.attributes).toContain("country");
    expect(seen).toEqual([{ type: "schema", key: "signUp" }]);

    f.setStickyVariables({ limit: 7 });
    expect(read({ variable: "limit" })).toBe(7);
  });

  it("a read that fails answers nothing in read, and fails the whole of evaluate", () => {
    const { api, read, diagnostics } = setup();

    expect(read({ variable: "loop" })).toBeUndefined();
    expect(diagnostics).toEqual([
      { code: "evaluation_error", details: { type: "schema", key: "signUp" } },
    ]);

    const evaluation = api.evaluate({ type: "schema" as never, key: "signUp", context: {} }, ((
      scope: ExtensionEvaluationScope,
    ) => {
      try {
        scope.read({ variable: "loop" });
      } catch {
        // What the callback does with it changes nothing.
      }
      return { reason: "valid", details: {} };
    }) as never) as unknown as { reason: string };
    expect(evaluation.reason).toBe("error");
  });
});
