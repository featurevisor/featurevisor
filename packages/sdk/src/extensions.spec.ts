import type { DatafileContent } from "@featurevisor/types";

import {
  createFeaturevisor,
  type FeaturevisorDiagnostic,
  type FeaturevisorExtensions,
} from "./index";
import type { AnyEvaluation, FeaturevisorModuleApi, ObserveEvaluationOptions } from "./modules";

interface Greeter {
  greet(name: string): string;
  close?(): void;
}

declare module "./extensions" {
  interface FeaturevisorExtensions {
    greeter: Greeter;
  }
}

const datafile: DatafileContent = {
  schemaVersion: "4",
  revision: "7",
  segments: {},
  features: {},
  variables: {},
};

function setup() {
  const diagnostics: FeaturevisorDiagnostic[] = [];
  const f = createFeaturevisor({
    datafile,
    context: { country: "nl" },
    logLevel: "warn",
    onDiagnostic: (diagnostic) => void diagnostics.push(diagnostic),
  });
  let api!: FeaturevisorModuleApi;
  // Frozen and without hooks, as an extension adds its own.
  f.addModule(
    Object.freeze({ setup: (moduleApi: FeaturevisorModuleApi) => void (api = moduleApi) }),
  );
  return { f, api, diagnostics };
}

const greeter = (word: string): Greeter => ({ greet: (name) => `${word}, ${name}` });

// What the names of `conformance/sdk-extensions.json` cannot say in every language.
describe("extensions", () => {
  test("are typed by the name each adds", () => {
    const { f, api } = setup();
    api.registerExtension("greeter", greeter("Hello"));

    const found: Greeter | undefined = f.getExtension("greeter");
    expect(found?.greet("Frodo")).toBe("Hello, Frodo");
    const own: FeaturevisorExtensions["greeter"] | undefined = f.spawn().getExtension("greeter");
    expect(own).toBeUndefined();
    // @ts-expect-error No extension has this name.
    expect(f.getExtension("greeters")).toBeUndefined();
    // @ts-expect-error Nor this one, which every object has.
    expect(f.getExtension("constructor")).toBeUndefined();
  });

  test("the warning says what to write, and names the extension", () => {
    const { f, api, diagnostics } = setup();
    api.registerExtension("greeter", greeter("Hello"));
    api.registerExtension("greeter", greeter("Hi"));

    f.getExtension("greeter");
    expect(diagnostics).toEqual([
      expect.objectContaining({
        level: "warn",
        code: "duplicate_extension",
        message:
          'Several "greeter" extensions were made, and the first is shared. Give the one to share `register: true`, or the others `register: false`.',
        details: { extensionName: "greeter" },
      }),
    ]);
  });

  test("an instance that is closed goes on finding them, as its getters go on answering", async () => {
    const { f, api } = setup();
    api.registerExtension("greeter", greeter("Hello"));
    await f.close();

    expect(f.getExtension("greeter")!.greet("Sam")).toBe("Hello, Sam");
  });

  test("one made for a child is given the child, and may have nothing to close", () => {
    const { f, api } = setup();
    api.registerExtension("greeter", greeter("Hello"), {
      forChild: (child) => greeter(String(child.getContext().greeting)),
    });
    const child = f.spawn({ greeting: "Hallo" });

    expect(child.getExtension("greeter")!.greet("Arwen")).toBe("Hallo, Arwen");
    expect(() => child.close()).not.toThrow();
    expect(child.getExtension("greeter")!.greet("Arwen")).toBe("Hallo, Arwen");
  });

  test("a child asked again by whoever hears of several is given one", () => {
    const heard: unknown[] = [];
    const f = createFeaturevisor({
      logLevel: "warn",
      onDiagnostic: () => void heard.push(child.getExtension("greeter")),
    });
    let made = 0;
    f.addModule({
      setup: (api) => {
        const forChild = () => greeter(`Hello ${++made}`);
        api.registerExtension("greeter", greeter("first"), { forChild });
        api.registerExtension("greeter", greeter("second"), { forChild });
      },
    });
    const child = f.spawn();
    expect(heard).toEqual([]);
    const given = child.getExtension("greeter");
    expect(heard).toEqual([given]);
    expect(heard[0]).toBe(given);
    expect(made).toBe(1);
  });

  test("a child's evaluation reaches modules with its context, as its flags do", () => {
    const { f, api } = setup();
    const seen: Array<[AnyEvaluation, ObserveEvaluationOptions]> = [];
    const before: unknown[] = [];
    f.addModule({
      name: "observer",
      beforeEvaluation: (options) => {
        before.push(options.context);
        return options;
      },
      observeEvaluation: (evaluation, options) => void seen.push([evaluation, options]),
    });
    const child = f.spawn({ userId: "user-1" });
    const answer = api.evaluate(
      { type: "greeting" as never, key: "morning", child, context: { hour: 9 } },
      () => ({ reason: "answered" }) as never,
    );

    const context = { country: "nl", userId: "user-1", hour: 9 };
    expect(before).toEqual([context]);
    expect(seen).toEqual([[answer, { source: "application", context }]]);
  });

  test("a child's generation grows with its own changes and with the instance's", () => {
    const { f, api } = setup();
    const child = f.spawn();
    const other = f.spawn();
    const generations = () => [
      api.getGeneration(),
      api.getGeneration(child),
      api.getGeneration(other),
    ];
    const grew = (change: () => void) => {
      const previous = generations();
      change();
      return generations().map((generation, index) => generation > previous[index]);
    };

    expect(grew(() => child.setContext({ userId: "user-1" }))).toEqual([false, true, false]);
    expect(grew(() => child.setStickyFeatures({}))).toEqual([false, true, false]);
    expect(grew(() => child.setStickyVariables({}))).toEqual([false, true, false]);
    expect(grew(() => f.setContext({ country: "de" }))).toEqual([true, true, true]);
    expect(grew(() => f.setDatafile({ ...datafile, revision: "8" }))).toEqual([true, true, true]);
    expect(grew(() => {})).toEqual([false, false, false]);
  });
});

test("a child has the revision of its instance", () => {
  const { f } = setup();
  const child = f.spawn();

  expect(child.getRevision()).toBe("7");
  f.setDatafile({ ...datafile, revision: "8" });
  expect(child.getRevision()).toBe("8");
});
