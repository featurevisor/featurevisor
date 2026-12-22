import * as React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { createFeaturevisor } from "@featurevisor/sdk";
import { FeaturevisorProvider, FeaturevisorScope } from "@featurevisor/react";
import type { DatafileContent, DatafileSchema } from "@featurevisor/types";

import { createSchemas, SchemaError } from "@featurevisor/schemas";
import {
  forgetAnswers,
  SchemasProvider,
  useSchema,
  useSchemas,
  useSearch,
  useValidation,
} from "./index";
import type { SchemaHandle } from "@featurevisor/schemas";

const signUp: DatafileSchema = {
  hash: "s1",
  type: "object",
  properties: {
    username: { type: "string", minLength: 3 },
    country: { type: "string", enum: ["GB", "NL"] },
  },
  required: ["username"],
};

const coupon: DatafileSchema = { hash: "c1", type: "string", pattern: "^[A-Z0-9]{8}$" };

function datafile(schemas: Record<string, DatafileSchema> = { signUp, coupon }, revision = "1") {
  return {
    schemaVersion: "4",
    revision,
    segments: {},
    features: {},
    variables: {},
    schemas,
  } as DatafileContent;
}

function sdk() {
  return createFeaturevisor({
    datafile: datafile(),
    logLevel: "fatal",
    context: { userId: "user-1" },
  });
}

/** In steps, so that a timer or a promise chained meanwhile has its turn on a busy machine too. */
async function wait(ms: number) {
  for (let step = 0; step < Math.max(ms, 1); step++)
    await new Promise((resolve) => setTimeout(resolve, 1));
}

describe("useSchema", () => {
  test("works under a FeaturevisorProvider alone, and renders again when the schema changes", () => {
    const f = sdk();
    let renders = 0;
    function Form() {
      renders++;
      const handle = useSchema("signUp");
      return <span data-testid="options">{JSON.stringify(handle.options)}</span>;
    }
    const view = render(
      <FeaturevisorProvider instance={f}>
        <Form />
      </FeaturevisorProvider>,
    );
    expect(view.getByTestId("options").textContent).toBe(
      '{"country":[{"value":"GB"},{"value":"NL"}]}',
    );

    // Context changes never render it again, since schemas do not depend on it here.
    act(() => f.setContext({ plan: "pro" }));
    // A datafile that leaves the schema as it was renders nothing again.
    act(() => void f.setDatafile(datafile({ signUp, coupon }, "2")));
    expect(renders).toBe(1);

    act(
      () =>
        void f.setDatafile(
          datafile(
            {
              signUp: {
                ...signUp,
                hash: "s2",
                properties: {
                  ...signUp.properties,
                  country: { type: "string", enum: ["GB", "NL", "BE"] },
                },
              },
            },
            "3",
          ),
        ),
    );
    expect(view.getByTestId("options").textContent).toBe(
      '{"country":[{"value":"GB"},{"value":"NL"},{"value":"BE"}]}',
    );
    expect(renders).toBe(2);
  });

  test("keeps one handle for the component, reading the latest inline options", () => {
    const f = sdk();
    const handles = new Set<unknown>();
    let setWording: (text: string) => void = () => {};
    let result: unknown;
    function Form() {
      const [wording, setter] = React.useState("first");
      setWording = setter;
      const handle = useSchema("signUp", { messages: { username: { minLength: wording } } });
      handles.add(handle);
      result = handle.validate({ username: "ab" });
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <Form />
      </FeaturevisorProvider>,
    );
    act(() => setWording("second"));

    expect(handles.size).toBe(1);
    expect((result as { issues: { message: string }[] }).issues[0].message).toBe("second");
  });

  test("gives a new handle when its rules change, and the same one until then", () => {
    const limited: DatafileSchema = {
      hash: "l1",
      type: "object",
      properties: { deposit: { type: "integer", maximum: { attribute: "limit" } as never } },
    };
    const f = createFeaturevisor({
      datafile: datafile({ signUp, limited }) as never,
      context: { limit: 5 },
    });
    const seen: Record<string, unknown[]> = { signUp: [], limited: [] };
    const fieldsSeen = new Set<unknown>();
    function Form({ name }: { name: string }) {
      const handle = useSchema(name);
      seen[name].push(handle);
      if (name === "signUp") fieldsSeen.add(handle.field("username"));
      return null;
    }
    let setScope: (context: Record<string, number>) => void = () => {};
    function Page() {
      const [scope, setter] = React.useState<Record<string, number>>({ other: 1 });
      setScope = setter;
      return (
        <FeaturevisorScope context={scope}>
          <Form name="signUp" />
          <Form name="limited" />
        </FeaturevisorScope>
      );
    }
    render(
      <FeaturevisorProvider instance={f}>
        <Page />
      </FeaturevisorProvider>,
    );
    const distinct = () => [new Set(seen.signUp).size, new Set(seen.limited).size];
    expect(distinct()).toEqual([1, 1]);

    // Only the schema whose rules read the context follows it, the scope's as the instance's.
    act(() => f.setContext({ limit: 6 }));
    expect(distinct()).toEqual([1, 2]);
    act(() => setScope({ limit: 7 }));
    expect(distinct()).toEqual([1, 3]);
    expect((seen.limited[seen.limited.length - 1] as any).field("deposit").constraints.max).toBe(7);

    act(
      () =>
        void f.setDatafile(datafile({ signUp: { ...signUp, hash: "s2" }, limited }, "2") as never),
    );
    expect(distinct()).toEqual([2, 3]);
    // A field's handle is as new as its schema's, so a field given to `memo` follows too.
    expect(fieldsSeen.size).toBe(2);
    // One kept from before still validates, with the rules as they are now.
    expect((seen.limited[0] as any).validate({ deposit: 8 }).issues[0].params.maximum).toBe(7);
  });

  test("a validation waiting when the rules change settles with the next one's result", async () => {
    const f = sdk();
    const answers: Array<(free: boolean) => void> = [];
    const refine = [
      {
        key: "free",
        path: "username",
        check: () => new Promise<boolean>((resolve) => answers.push(resolve)),
      },
    ];
    let current: any;
    function Form() {
      current = useSchema("signUp", { refine });
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <Form />
      </FeaturevisorProvider>,
    );
    const before = current;
    const first = before.validate({ username: "adalovelace", country: "GB" });
    act(() => void f.setDatafile(datafile({ signUp: { ...signUp, hash: "s2" }, coupon }, "2")));
    expect(current).not.toBe(before);

    const second = current.validate({ username: "gracehopper", country: "GB" });
    answers[answers.length - 1](false);
    expect((await first).issues).toHaveLength(1);
    expect(await first).toEqual(await second);
  });

  test("SchemasProvider's messages apply, and an instance can be passed in", () => {
    const f = sdk();
    let message = "";
    function Form() {
      const handle = useSchema("coupon");
      message = (handle.validate("x").issues || [])[0]?.message || "";
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <SchemasProvider messages={{ pattern: "Check the code" }}>
          <Form />
        </SchemasProvider>
      </FeaturevisorProvider>,
    );
    expect(message).toBe("Check the code");

    const own = createSchemas(sdk(), { messages: { pattern: "From elsewhere" } });
    render(
      <SchemasProvider schemas={own}>
        <Form />
      </SchemasProvider>,
    );
    expect(message).toBe("From elsewhere");
  });

  test("throws without a provider", () => {
    function Form() {
      useSchemas();
      return null;
    }
    jest.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<Form />)).toThrow("needs a SchemasProvider or a FeaturevisorProvider");
    jest.restoreAllMocks();
  });

  test("checks keep their answers per value, and the latest validation wins", async () => {
    const f = sdk();
    const asked: string[] = [];
    const answers = new Map<string, (free: boolean) => void>();
    let handle: any;
    function Form() {
      handle = useSchema("signUp", {
        refine: [
          {
            key: "usernameFree",
            path: "username",
            check: (username: string) =>
              new Promise<boolean>((resolve) => {
                asked.push(username);
                answers.set(username, resolve);
              }),
          },
        ],
      });
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <Form />
      </FeaturevisorProvider>,
    );

    const older = handle.validate({ username: "use" });
    const newer = handle.validate({ username: "user-1" });
    answers.get("user-1")!(false);
    answers.get("use")!(true);

    const [olderResult, newerResult] = await Promise.all([older, newer]);
    expect(newerResult.issues[0].params).toEqual({ refine: "usernameFree" });
    // The older validation settles with the newer one's result.
    expect(olderResult).toBe(newerResult);

    await handle.validate({ username: "user-1" });
    expect(asked).toEqual(["use", "user-1"]);
  });

  test("any number of overlapping validations settle with the newest one's result", async () => {
    const f = sdk();
    let handle: any;
    function Form() {
      handle = useSchema("signUp", {
        refine: [
          {
            key: "usernameFree",
            path: "username",
            check: async (username: string) => {
              await wait(5);
              return !username.startsWith("taken");
            },
          },
        ],
      });
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <Form />
      </FeaturevisorProvider>,
    );
    // Each name is new, since a kept answer would settle at once, before the next validation.
    const names = (...usernames: string[]) => usernames.map((username) => ({ username }));

    const results = await Promise.all(
      names("use", "user-1", "user-11", "taken").map((value) => handle.validate(value)),
    );
    expect(results[3].issues[0].params).toEqual({ refine: "usernameFree" });
    for (const result of results) expect(result).toBe(results[3]);

    // isValid, parse and Standard Schema validate through the same handle, so they settle alike.
    const valid = await Promise.all(
      names("taken2", "ada", "ada2").map((value) => handle.isValid(value)),
    );
    expect(valid).toEqual([true, true, true]);
    const parsed = await Promise.all(
      names("grace", "grace2", "taken3").map((value) =>
        handle.parse(value).then(
          () => "parsed",
          (error: unknown) => (error instanceof SchemaError ? "SchemaError" : error),
        ),
      ),
    );
    expect(parsed).toEqual(["SchemaError", "SchemaError", "SchemaError"]);
    const standard = await Promise.all(
      names("taken4", "alan", "alan2").map((value) => handle["~standard"].validate(value)),
    );
    expect(standard).toEqual([
      { value: { username: "alan2" } },
      { value: { username: "alan2" } },
      { value: { username: "alan2" } },
    ]);
  });
});

describe("scope context and kept answers", () => {
  const order: DatafileSchema = {
    hash: "o1",
    type: "object",
    properties: {
      quantity: { type: "integer" },
      total: { type: "number" },
      note: { type: "string" },
    },
  };

  test("a FeaturevisorScope's context reaches checks and messages, under the context given", async () => {
    const f = sdk();
    const seen: unknown[] = [];
    let handle: any;
    function Form() {
      handle = useSchema("coupon", {
        refine: [
          {
            key: "sameCountry",
            check: (_value: string, { context }) => {
              seen.push(context);
              return context.country === "nl";
            },
          },
        ],
      });
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={{ country: "nl", plan: "pro" }}>
          <Form />
        </FeaturevisorScope>
      </FeaturevisorProvider>,
    );

    expect(await handle.isValid("ABCD1234")).toBe(true);
    expect(await handle.isValid("ABCD1234", { context: { country: "de" } })).toBe(false);
    expect(await handle["~standard"].validate("ABCD1234")).toEqual({ value: "ABCD1234" });
    expect(seen).toEqual([
      { userId: "user-1", country: "nl", plan: "pro" },
      { userId: "user-1", country: "de", plan: "pro" },
    ]);
  });

  test("useValidation runs checks again when the scope's context changes", async () => {
    const f = sdk();
    let latest: any;
    function Field() {
      const handle = useSchema("coupon", {
        refine: [
          { key: "dutch", check: (_value: string, { context }) => context.country === "nl" },
        ],
      });
      latest = useValidation(handle, "ABCD1234");
      return null;
    }
    const tree = (country: string) => (
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={{ country }}>
          <Field />
        </FeaturevisorScope>
      </FeaturevisorProvider>
    );
    const view = render(tree("nl"));
    await act(() => wait(10));
    expect(latest).toEqual({ value: "ABCD1234", validating: false });

    view.rerender(tree("de"));
    await act(() => wait(10));
    expect(latest.issues[0].params).toEqual({ refine: "dutch" });
  });

  test("a check's kept answer follows the fields its reads name, and no others", async () => {
    const f = createFeaturevisor({ datafile: datafile({ order }), logLevel: "fatal" });
    const asked: unknown[] = [];
    let handle: any;
    function Form() {
      handle = useSchema("order", {
        refine: [
          {
            key: "totalMatches",
            path: "total",
            reads: ["quantity"],
            check: (total: number, { input }) => {
              asked.push(total);
              return total === (input as { quantity: number }).quantity * 5;
            },
          },
        ],
      });
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <Form />
      </FeaturevisorProvider>,
    );

    expect(handle.isValid({ quantity: 2, total: 10 })).toBe(true);
    expect(handle.isValid({ quantity: 3, total: 10 })).toBe(false);
    expect(handle.isValid({ quantity: 3, total: 10, note: "x" })).toBe(false);
    expect(asked).toEqual([10, 10]);
  });
});

describe("what a kept answer is kept by", () => {
  const team: DatafileSchema = {
    hash: "t1",
    type: "object",
    properties: {
      slug: { type: "string" },
      note: { type: "string" },
      invites: {
        type: "array",
        items: { type: "object", properties: { email: { type: "string" } } },
      },
    },
  };
  type Team = { slug?: string; note?: string; invites?: { email: string }[] };

  function mount(options: any) {
    const f = createFeaturevisor({
      datafile: datafile({ team }),
      logLevel: "fatal",
      context: { userId: "user-1" },
    });
    const found: { handle?: any } = {};
    function Form() {
      found.handle = useSchema("team", options);
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <Form />
      </FeaturevisorProvider>,
    );
    return { f, handle: () => found.handle };
  }
  const paths = (result: any) => (result.issues || []).map((issue: any) => issue.path.join("."));

  test("a check that reads the input is asked again for another input, as across rows", () => {
    const asked: string[] = [];
    const { handle } = mount({
      refine: [
        {
          key: "uniqueEmail",
          path: "invites[].email",
          check: (email: string, { input }: { input: Team }) => {
            asked.push(email);
            return input.invites!.filter((row) => row.email === email).length === 1;
          },
        },
      ],
    });
    const one = { invites: [{ email: "ada@example.com" }] };
    const two = { invites: [{ email: "ada@example.com" }, { email: "ada@example.com" }] };

    expect(paths(handle().validate(one))).toEqual([]);
    expect(paths(handle().validate(two))).toEqual(["invites.0.email", "invites.1.email"]);
    // The same input again is answered from what was kept.
    expect(paths(handle().validate({ ...two }))).toEqual(["invites.0.email", "invites.1.email"]);
    expect(asked).toEqual(["ada@example.com", "ada@example.com"]);
  });

  test("a check that reads neither the input nor the context keeps its answer through both", async () => {
    const asked: string[] = [];
    const { f, handle } = mount({
      refine: [
        {
          key: "slugFree",
          path: "slug",
          check: async (slug: string, { signal }: { signal: AbortSignal }) => {
            asked.push(slug);
            return !signal.aborted && slug !== "taken";
          },
        },
      ],
    });

    await handle().validate({ slug: "acme" });
    await handle().validate({ slug: "acme", note: "Hello" });
    await handle().validate({ slug: "acme" }, { context: { locale: "nl" } });
    act(() => f.setContext({ locale: "de" }));
    await handle().validate({ slug: "acme" });
    expect(asked).toEqual(["acme"]);
  });

  describe("a check that reads the input or the context after it has waited", () => {
    const late = (asked: string[], read: (info: any) => string, refuse: string) => ({
      key: "late",
      path: "slug",
      check: async (_slug: string, info: any) => {
        await Promise.resolve();
        asked.push(read(info));
        return read(info) !== refuse;
      },
    });
    const role = (info: any) => info.context.role;
    const note = (info: any) => info.input.note;

    test.each([
      [["guest", "admin"], []],
      [["admin", "guest"], ["slug"]],
    ])("validations at once, as %s, settle by the newest one's context", async (roles, found) => {
      const asked: string[] = [];
      const { handle } = mount({ refine: [late(asked, role, "guest")] });
      const ask = (as: string) => handle().validate({ slug: "acme" }, { context: { role: as } });

      const results = await Promise.all(roles.map(ask));
      expect(results.map(paths)).toEqual([found, found]);
      expect(asked).toEqual(roles);
      // Each answer is kept for the context it read.
      for (const as of roles) expect(paths(await ask(as))).toEqual(as === "guest" ? ["slug"] : []);
      expect(asked).toEqual(roles);
    });

    test.each([
      [["bad", "good"], []],
      [["good", "bad"], ["slug"]],
    ])(
      "validations at once, with a note of %s, settle by the newest input",
      async (notes, found) => {
        const asked: string[] = [];
        const { handle } = mount({ refine: [late(asked, note, "bad")] });
        const ask = (text: string) => handle().validate({ slug: "acme", note: text });

        expect((await Promise.all(notes.map(ask))).map(paths)).toEqual([found, found]);
        expect(asked).toEqual(notes);
      },
    );

    test("callers with the same input and context share one call, and so does a check that reads neither", async () => {
      const asked: string[] = [];
      const same = mount({ refine: [late(asked, role, "guest")] });
      const ask = () => same.handle().validate({ slug: "acme" }, { context: { role: "admin" } });
      expect((await Promise.all([ask(), ask(), ask()])).map(paths)).toEqual([[], [], []]);
      expect(asked).toEqual(["admin"]);

      const plain = mount({ refine: [late(asked, () => "asked", "never")] });
      await Promise.all([
        plain.handle().validate({ slug: "acme" }, { context: { role: "guest" } }),
        plain.handle().validate({ slug: "acme", note: "Hello" }, { context: { role: "admin" } }),
      ]);
      expect(asked).toEqual(["admin", "asked"]);
    });

    test("a failure for one context is not another's", async () => {
      const { handle } = mount({
        refine: [
          {
            key: "late",
            path: "slug",
            check: async (_slug: string, info: any) => {
              await Promise.resolve();
              if (role(info) === "guest") throw new Error("Guests may not ask");
              return true;
            },
          },
        ],
      });
      const ask = (as: string) => handle().validate({ slug: "acme" }, { context: { role: as } });

      expect((await Promise.all([ask("guest"), ask("admin")])).map(paths)).toEqual([[], []]);
    });

    test("a lookup answers each caller by its own context", async () => {
      const asked: string[] = [];
      const { handle } = mount({
        optionSources: [
          {
            key: "slugs",
            path: "slug",
            lookup: async (value: string, info: any) => {
              await Promise.resolve();
              asked.push(role(info));
              return { value, title: `${value} for ${role(info)}` };
            },
          },
        ],
      });
      const look = (as: string) =>
        handle()
          .field("slug")
          .lookup("a", { context: { role: as } });

      const found = await Promise.all(["guest", "admin", "guest"].map(look));
      expect(found.map(({ title }: any) => title)).toEqual([
        "a for guest",
        "a for admin",
        "a for guest",
      ]);
      expect(asked).toEqual(["guest", "admin"]);
    });

    test("useValidation shows the answer for the scope it is in, however late the last one lands", async () => {
      const f = createFeaturevisor({ datafile: datafile({ team }), logLevel: "fatal" });
      const waiting: Array<() => void> = [];
      const refine = [
        {
          key: "late",
          check: async (_slug: string, info: any) => {
            await new Promise<void>((done) => waiting.push(done));
            return role(info) === "admin";
          },
        },
      ];
      let latest: any;
      function Field() {
        const own = useSchema("team", { refine: [{ ...refine[0], path: "slug" }] });
        latest = useValidation(own.field("slug"), "acme");
        return null;
      }
      const tree = (as: string) => (
        <FeaturevisorProvider instance={f}>
          <FeaturevisorScope context={{ role: as }}>
            <Field />
          </FeaturevisorScope>
        </FeaturevisorProvider>
      );
      const settle = async () => {
        for (let round = 0; round < 4; round++)
          await act(async () => {
            waiting.splice(0).forEach((go) => go());
            await wait(2);
          });
      };
      const view = render(tree("guest"));
      view.rerender(tree("admin"));
      await settle();
      expect([latest.issues, latest.validating]).toEqual([undefined, false]);
      view.rerender(tree("guest"));
      await settle();
      expect(latest.issues).toHaveLength(1);
    });
  });

  describe("a lookup that a caller can cancel, beside one that cannot", () => {
    function mountLookup() {
      const aborted: string[] = [];
      const answers: Array<() => void> = [];
      const { handle } = mount({
        optionSources: [
          {
            key: "slugs",
            path: "slug",
            lookup: (value: string, { signal }: { signal: AbortSignal }) =>
              new Promise((resolve, reject) => {
                signal.addEventListener("abort", () => {
                  aborted.push(value);
                  reject(new Error("aborted upstream"));
                });
                answers.push(() => resolve({ value, title: "Acme" }));
              }),
          },
        ],
      });
      const look = (signal?: AbortSignal) =>
        handle()
          .field("slug")
          .lookup("acme", signal ? { signal } : {});
      return { look, aborted, answer: () => answers.forEach((go) => go()) };
    }
    const outcome = (results: PromiseSettledResult<any>[]) =>
      results.map((each) => (each.status === "fulfilled" ? each.value.title : "cancelled"));

    test.each([
      ["first", (look: any, signal: AbortSignal) => [look(), look(signal)], ["Acme", "cancelled"]],
      ["last", (look: any, signal: AbortSignal) => [look(signal), look()], ["cancelled", "Acme"]],
    ])("the one that cannot, asked %s, keeps the call going", async (_name, ask, expected) => {
      const { look, aborted, answer } = mountLookup();
      const controller = new AbortController();
      const calls = ask(look, controller.signal);
      controller.abort();
      answer();
      expect(outcome(await Promise.allSettled(calls))).toEqual(expected);
      expect(aborted).toEqual([]);
    });

    test("a call every caller cancels is aborted", async () => {
      const { look, aborted, answer } = mountLookup();
      const [one, two] = [new AbortController(), new AbortController()];
      const calls = [look(one.signal), look(two.signal)];
      one.abort();
      expect(aborted).toEqual([]);
      two.abort();
      expect(aborted).toEqual(["acme"]);
      answer();
      expect(outcome(await Promise.allSettled(calls))).toEqual(["cancelled", "cancelled"]);
    });

    test("the application's own still answers once the component is gone", async () => {
      const { look, aborted, answer } = mountLookup();
      const call = look();
      cleanup();
      answer();
      expect((await call).title).toBe("Acme");
      expect(aborted).toEqual([]);
    });
  });

  test("forgetAnswers forgets a check's kept answers, or every one", async () => {
    let taken: string[] = [];
    const asked: string[] = [];
    const { handle } = mount({
      refine: [
        {
          key: "slugFree",
          path: "slug",
          check: async (slug: string) => {
            asked.push(`slug ${slug}`);
            return taken.indexOf(slug) === -1;
          },
        },
        {
          key: "noteKind",
          path: "note",
          check: async (note: string) => {
            asked.push(`note ${note}`);
            return note !== "rude";
          },
        },
      ],
    });
    const value = { slug: "acme", note: "Hello" };

    expect(paths(await handle().validate(value))).toEqual([]);
    // The server says the slug is taken after the form checked it.
    taken = ["acme"];
    expect(paths(await handle().validate(value))).toEqual([]);
    act(() => forgetAnswers(handle(), "slugFree"));
    expect(paths(await handle().validate(value))).toEqual(["slug"]);
    expect(asked).toEqual(["slug acme", "note Hello", "slug acme"]);

    // A view's field shares the component's answers, and forgets them for it.
    act(() => forgetAnswers(handle().withInput(value).field("slug")));
    expect(paths(await handle().validate(value))).toEqual(["slug"]);
    expect(asked).toEqual(["slug acme", "note Hello", "slug acme", "slug acme", "note Hello"]);

    // A plain handle keeps nothing, so there is nothing to forget.
    expect(() => forgetAnswers(createSchemas(sdk()).get("signUp"))).not.toThrow();
  });

  test("a call forgotten while it runs settles for those waiting, and is asked again after", async () => {
    const asked: string[] = [];
    const answers: Array<(free: boolean) => void> = [];
    const { handle } = mount({
      refine: [
        {
          key: "slugFree",
          path: "slug",
          check: (slug: string) =>
            new Promise<boolean>((resolve, reject) => {
              asked.push(slug);
              answers.push((free) => (free ? resolve(true) : reject(new Error("down"))));
            }),
        },
      ],
    });

    const first = handle().validate({ slug: "acme" });
    act(() => forgetAnswers(handle()));
    // A newer validation asks anew, and the older one settles with it, as the latest wins.
    const second = handle().validate({ slug: "acme" });
    answers[0](false);
    answers[1](true);
    expect(paths(await second)).toEqual([]);
    expect(await first).toBe(await second);
    // The failed call that was forgotten leaves the newer answer kept.
    await handle().validate({ slug: "acme" });
    expect(asked).toEqual(["acme", "acme"]);
  });

  test("forgetting an answer makes useValidation ask again for the value on screen", async () => {
    const f = createFeaturevisor({ datafile: datafile({ team }), logLevel: "fatal" });
    let taken: string[] = [];
    const asked: string[] = [];
    const refine = [
      {
        key: "slugFree",
        path: "slug",
        check: async (slug: string) => {
          asked.push(`slug ${slug}`);
          await wait(5);
          return taken.indexOf(slug) === -1;
        },
      },
      {
        key: "noteKind",
        path: "note",
        check: async (note: string) => {
          asked.push(`note ${note}`);
          return note !== "rude";
        },
      },
    ];
    let handle: any;
    const shown: Record<string, string[]> = { slug: [], note: [] };
    const Field = React.memo(function Field(props: { field: any; value: string }) {
      const result = useValidation(props.field, props.value);
      const text = result.validating ? "checking" : result.issues ? "taken" : "free";
      shown[props.field.name].push(text);
      return null;
    });
    function Form() {
      handle = useSchema("team", { refine });
      return (
        <>
          <Field field={handle.field("slug")} value="acme" />
          <Field field={handle.field("note")} value="Hello" />
        </>
      );
    }
    render(
      <FeaturevisorProvider instance={f}>
        <Form />
      </FeaturevisorProvider>,
    );
    await act(() => wait(20));
    expect(shown.slug[shown.slug.length - 1]).toBe("free");

    // The server says the slug was taken after the form checked it, and nothing renders the form.
    taken = ["acme"];
    act(() => forgetAnswers(handle, "slugFree"));
    await act(() => wait(20));
    expect(shown.slug[shown.slug.length - 1]).toBe("taken");
    expect(shown.slug).toContain("checking");
    // The note's answer was kept, so its field never said it was checking again.
    expect(shown.note.filter((text) => text === "checking")).toHaveLength(1);
    expect(asked).toEqual(["slug acme", "note Hello", "slug acme"]);
  });
});

describe("the hook's handle", () => {
  test("has renderAs, option, parse and subscribe, and parses with the scope's context", async () => {
    const f = sdk();
    let handle: any;
    function Form() {
      handle = useSchema("coupon", {
        refine: [
          { key: "dutch", check: (_value: string, { context }) => context.country === "nl" },
        ],
      });
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={{ country: "nl" }}>
          <Form />
        </FeaturevisorScope>
      </FeaturevisorProvider>,
    );

    expect(handle.renderAs).toBe("text");
    expect(handle.parse("ABCD1234")).toBe("ABCD1234");
    expect(() => handle.parse("ABCD1234", { context: { country: "de" } })).toThrow(SchemaError);

    let signUpHandle: any;
    function SignUp() {
      signUpHandle = useSchema("signUp");
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <SignUp />
      </FeaturevisorProvider>,
    );
    expect(signUpHandle.field("country").option("NL")).toEqual({ value: "NL" });

    const calls: string[] = [];
    const stop = signUpHandle.subscribe(() => calls.push("changed"));
    act(() => void f.setDatafile(datafile({ signUp: { ...signUp, hash: "s2" }, coupon }, "2")));
    stop();
    act(() => void f.setDatafile(datafile({ signUp: { ...signUp, hash: "s3" }, coupon }, "3")));
    expect(calls).toEqual(["changed"]);
  });

  test("reads form data under the mutations of the scope's context, under one given, and refuses options it does not take", () => {
    const order = {
      hash: "o1",
      type: "object",
      properties: { quantity: { type: "integer" } },
      mutations: [
        {
          key: "gifts",
          conditions: [{ attribute: "plan", operator: "equals", value: "paid" }],
          operations: [{ op: "set", path: ["properties", "giftWrap"], value: { type: "boolean" } }],
        },
      ],
    } as unknown as DatafileSchema;
    const f = createFeaturevisor({ datafile: datafile({ order }), logLevel: "fatal" });
    let handle: any;
    function Form() {
      handle = useSchema("order");
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={{ plan: "paid" }}>
          <Form />
        </FeaturevisorScope>
      </FeaturevisorProvider>,
    );

    const posted = "quantity=2&giftWrap=on";
    expect(handle.fromFormData(posted)).toEqual({ quantity: 2, giftWrap: true });
    expect(handle.fromFormData(posted, { context: { plan: "free" } })).toEqual({ quantity: 2 });
    // A context given in place of `{ context }` would turn rules off unseen, so it is refused.
    expect(() => handle.fromFormData(posted, { plan: "free" })).toThrow(TypeError);
    const values = {};
    handle.withInput(values);
    expect(() => handle.withInput(values, { plan: "free" })).toThrow(TypeError);
    expect(() => handle.startingValues(undefined, { plan: "free" })).toThrow(TypeError);
  });

  test("gives starting values with the scope's context, under one given", () => {
    const team: DatafileSchema = {
      hash: "v1",
      type: "object",
      properties: {
        seats: { type: "integer", annotations: { default: { attribute: "seats" } as never } },
      },
    };
    const found: unknown[] = [];
    function Form() {
      const handle = useSchema("team") as any;
      found.push(handle.startingValues(), handle.startingValues({}, { context: { seats: 9 } }));
      found.push(
        handle.field("seats").startingValues(),
        handle.startingValues({ seats: 1, id: 3 }),
      );
      return null;
    }
    render(
      <FeaturevisorProvider
        instance={createFeaturevisor({ datafile: datafile({ team }) as never })}
      >
        <FeaturevisorScope context={{ seats: 4 }}>
          <Form />
        </FeaturevisorScope>
      </FeaturevisorProvider>,
    );
    expect(found).toEqual([{ seats: 4 }, { seats: 9 }, 4, { seats: 1 }]);
  });

  test("has annotations and fields, whose handles are the hook's own, with the scope's context", async () => {
    const f = createFeaturevisor({
      datafile: datafile({
        profile: {
          hash: "p1",
          type: "object",
          properties: {
            name: { type: "string", minLength: 2, annotations: { title: "Name" } },
            plan: {
              type: "string",
              enum: ["free", "pro"],
              annotations: { options: { pro: { title: "Pro" } } },
            },
          },
          annotations: { title: "Your profile", order: ["plan", "name"] },
        },
      }),
      logLevel: "fatal",
    });
    let handle: any;
    function Form() {
      handle = useSchema("profile", {
        refine: [
          {
            key: "dutch",
            path: "name",
            check: (_name: string, { context }) => context.country === "nl",
          },
        ],
      });
      return <h1>{handle.annotations.title}</h1>;
    }
    const view = render(
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={{ country: "nl" }}>
          <Form />
        </FeaturevisorScope>
      </FeaturevisorProvider>,
    );

    expect(view.container.textContent).toBe("Your profile");
    expect(handle.fields.map((field: any) => field.name)).toEqual(["plan", "name"]);
    expect(handle.fields[1]).toBe(handle.field("name"));
    expect(handle.fields[1].annotations.title).toBe("Name");
    expect(handle.fields[0].option("pro")).toEqual({ value: "pro", title: "Pro" });
    // The field's handle validates with the scope's context, as the hook's handle does.
    expect(await handle.fields[1].validate("Ada")).toEqual({ value: "Ada" });
    expect((await handle.fields[1].validate("A")).issues[0].params).toEqual({
      minLength: 2,
      length: 1,
      title: "Name",
    });
  });

  test("a validation that rejects fails the older one waiting on it, which stops listening", async () => {
    const f = sdk();
    let handle: any;
    function Form() {
      handle = useSchema("signUp", {
        refine: [{ key: "slow", path: "username", check: () => new Promise<boolean>(() => {}) }],
      });
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <SchemasProvider
          translate={(issue) => {
            if (issue.code === "minLength") throw new Error("translator broke");
            return undefined;
          }}
        >
          <Form />
        </SchemasProvider>
      </FeaturevisorProvider>,
    );
    const outer = new AbortController();
    const removed: string[] = [];
    const remove = outer.signal.removeEventListener.bind(outer.signal);
    outer.signal.removeEventListener = (type: string, listener: any, options?: any) => {
      removed.push(type);
      remove(type, listener, options);
    };

    const older = handle.validate({ username: "user-1" }, { signal: outer.signal });
    // A handle whose check can wait rejects for an error before its checks, as it does after them.
    await expect(handle.validate({ username: "fa" })).rejects.toThrow("translator broke");

    await expect(older).rejects.toThrow("translator broke");
    expect(removed).toEqual(["abort"]);
  });

  test("a validation that throws with no older one waiting leaves no rejection unhandled", async () => {
    const f = sdk();
    let handle: any;
    function Form() {
      handle = useSchema("signUp");
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <SchemasProvider
          translate={() => {
            throw new Error("translator broke");
          }}
        >
          <Form />
        </SchemasProvider>
      </FeaturevisorProvider>,
    );

    expect(() => handle.validate({ username: "fa" })).toThrow("translator broke");
    expect(() => handle.field("username").validate("fa")).toThrow("translator broke");
    // Jest fails a test in which a rejection goes unhandled.
    await wait(10);
  });
});

describe("views in React", () => {
  // A seat limit by plan, read from the scope's context, and a tax ID required by the value.
  const team = {
    hash: "t1",
    type: "object",
    properties: {
      accountType: { type: "string", enum: ["personal", "business"] },
      taxId: { type: "string" },
      seats: { type: "integer", maximum: 5 },
    },
    required: [],
    mutations: [
      {
        key: "business",
        conditions: [{ input: "accountType", operator: "equals", value: "business" }],
        operations: [{ op: "appendUnique", path: ["required"], value: "taxId" }],
      },
      {
        key: "businessPlan",
        conditions: [{ attribute: "plan", operator: "equals", value: "business" }],
        operations: [{ op: "set", path: ["properties", "seats", "maximum"], value: 50 }],
      },
    ],
  } as unknown as DatafileSchema;

  test("a view reads the scope's context, under one given to for, and validates with it", () => {
    const f = createFeaturevisor({
      datafile: datafile({ team }),
      logLevel: "fatal",
      context: { userId: "user-1" },
    });
    let handle: any;
    function Form({ accountType }: { accountType: string }) {
      handle = useSchema("team");
      const current = handle.withInput({ accountType });
      return (
        <span data-testid="rules">
          {JSON.stringify([current.constraints.taxId, current.field("seats").constraints.max])}
        </span>
      );
    }
    const view = render(
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={{ plan: "business" }}>
          <Form accountType="business" />
        </FeaturevisorScope>
      </FeaturevisorProvider>,
    );

    expect(view.getByTestId("rules").textContent).toBe('[{"required":true},50]');
    expect(handle.reads).toEqual(["accountType"]);
    expect(handle.withInput({}).field("seats").validate(20).issues).toBeUndefined();
    const free = handle.withInput({}, { context: { plan: "free" } });
    expect(free.field("seats").constraints.max).toBe(5);
    expect(
      free
        .field("seats")
        .validate(20)
        .issues.map((issue: any) => issue.code),
    ).toEqual(["maximum"]);

    view.rerender(
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={{ plan: "business" }}>
          <Form accountType="personal" />
        </FeaturevisorScope>
      </FeaturevisorProvider>,
    );
    expect(view.getByTestId("rules").textContent).toBe("[{},50]");
  });

  test("useValidation keeps a view's own context inside a FeaturevisorScope, and gives a plain handle the scope's", () => {
    const f = createFeaturevisor({
      datafile: datafile({ team }),
      logLevel: "fatal",
      context: { userId: "user-1" },
    });
    const s = createSchemas(f);
    const codes = (result: { issues?: ReadonlyArray<{ code: string }> }) =>
      (result.issues || []).map((issue) => issue.code);
    let seen: Record<string, string[]> = {};
    function Seats() {
      const handle = useSchema("team");
      const free = { context: { plan: "free" } };
      seen = {
        hookView: codes(useValidation(handle.withInput({}, free).field("seats"), 20)),
        plainView: codes(useValidation(s.get("team").withInput({}, free).field("seats"), 20)),
        hookHandle: codes(useValidation(handle, { seats: 20 })),
        plainHandle: codes(useValidation(s.get("team"), { seats: 20 })),
      };
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={{ plan: "business" }}>
          <Seats />
        </FeaturevisorScope>
      </FeaturevisorProvider>,
    );

    // A free plan allows 5 seats and a business plan 50.
    expect(seen).toEqual({
      hookView: ["maximum"],
      plainView: ["maximum"],
      hookHandle: [],
      plainHandle: [],
    });
  });
});

describe("a view kept for its input", () => {
  test("the same input object gives the same view and field handles, until the context or the rules change", () => {
    const f = createFeaturevisor({ datafile: datafile(), logLevel: "fatal" });
    let handle: any;
    function Form() {
      handle = useSchema("signUp");
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <Form />
      </FeaturevisorProvider>,
    );

    const values = { email: "ada@example.com" };
    const first = handle.withInput(values);
    expect(handle.withInput(values)).toBe(first);
    expect(handle.withInput(values).fields[0]).toBe(first.fields[0]);
    // Another input object, even an equal one, is another view.
    expect(handle.withInput({ ...values })).not.toBe(first);
    const again = handle.withInput(values);
    expect(handle.withInput(values, { context: { plan: "pro" } })).not.toBe(again);
    const withPlan = handle.withInput(values, { context: { plan: "pro" } });
    expect(handle.withInput(values, { context: { plan: "pro" } })).toBe(withPlan);
    // A datafile that leaves the schema as it is keeps the view.
    act(() => void f.setDatafile(datafile({ signUp, coupon }, "2")));
    expect(handle.withInput(values, { context: { plan: "pro" } })).toBe(withPlan);
    // One that changes it can change what the fields say, so their handles are new too.
    act(() => void f.setDatafile(datafile({ signUp: { ...signUp, hash: "s2" }, coupon }, "3")));
    expect(handle.withInput(values, { context: { plan: "pro" } })).not.toBe(withPlan);
  });

  describe("a view's field handles", () => {
    const profile = {
      hash: "p1",
      type: "object",
      properties: {
        accountType: { type: "string", enum: ["personal", "business"] },
        firstName: { type: "string", minLength: 1 },
        lastName: { type: "string", maxLength: 40, annotations: { title: "Last name" } },
        taxId: { type: "string" },
        password: { type: "string" },
        confirmPassword: { type: "string" },
        address: {
          type: "object",
          properties: { city: { type: "string" }, street: { type: "string" } },
          required: ["city"],
        },
      },
      required: [],
      mutations: [
        {
          key: "business",
          conditions: [{ input: "accountType", operator: "equals", value: "business" }],
          operations: [{ op: "appendUnique", path: ["required"], value: "taxId" }],
        },
      ],
    } as unknown as DatafileSchema;
    const start = {
      accountType: "personal",
      firstName: "Ada",
      lastName: "Lovelace",
      address: { city: "London", street: "St James's Square" },
    };

    function mount(options?: any) {
      const f = createFeaturevisor({ datafile: datafile({ profile }), logLevel: "fatal" });
      const found: { handle?: any } = {};
      function Form() {
        found.handle = useSchema("profile", options);
        return null;
      }
      render(
        <FeaturevisorProvider instance={f}>
          <Form />
        </FeaturevisorProvider>,
      );
      return () => found.handle;
    }

    test("stay the same while what they describe and their own value are", () => {
      const handle = mount();
      const before = handle().withInput(start);
      const after = handle().withInput({ ...start, firstName: "Bea" });

      expect(after).not.toBe(before);
      expect(after.field("lastName")).toBe(before.field("lastName"));
      expect(after.fields).toContain(before.field("lastName"));
      expect(after.field("lastName").constraints).toBe(before.field("lastName").constraints);
      expect(after.field("lastName").annotations).toBe(before.field("lastName").annotations);
      // Its own value changed, so what it holds can say otherwise.
      expect(after.field("firstName")).not.toBe(before.field("firstName"));

      // A value the rules read changes what any field can say, so every handle is new.
      const business = handle().withInput({ ...start, firstName: "Bea", accountType: "business" });
      expect(business.field("lastName")).not.toBe(after.field("lastName"));
      expect(business.field("taxId").constraints).toEqual({ required: true });
    });

    test("an object's handle is new when a field inside it changes, and its other fields stay", () => {
      const handle = mount();
      const before = handle().withInput(start);
      const after = handle().withInput({ ...start, address: { street: start.address.street } });

      expect(after.field("address")).not.toBe(before.field("address"));
      expect(after.field("address").field("street")).toBe(before.field("address").field("street"));
      expect(after.field("address").progress.missing).toEqual(["city"]);
      expect(before.field("address").progress.missing).toEqual([]);
    });

    test("a field whose checks read another field is new when that field changes", () => {
      const asked: unknown[] = [];
      const handle = mount({
        refine: [
          {
            key: "same",
            path: "confirmPassword",
            reads: ["password"],
            check: (confirm: string, { input }: { input: { password: string } }) =>
              confirm === input.password,
          },
          {
            key: "notTheName",
            path: "lastName",
            check: (lastName: string, { input }: { input: { firstName: string } }) => {
              asked.push(input.firstName);
              return lastName !== input.firstName;
            },
          },
        ],
      });
      const values = { ...start, password: "secret", confirmPassword: "secret" };
      const before = handle().withInput(values);
      const after = handle().withInput({ ...values, password: "secret2" });
      expect(after.field("confirmPassword")).not.toBe(before.field("confirmPassword"));
      expect(after.field("confirmPassword").validate("secret").issues).toHaveLength(1);

      // A kept handle validates with the latest view's input.
      const kept = after.field("lastName");
      expect(
        handle()
          .withInput({ ...values, password: "secret2", firstName: "Byron" })
          .field("lastName"),
      ).toBe(kept);
      expect(kept.validate("Byron").issues).toHaveLength(1);
      expect(asked).toEqual(["Byron"]);
    });

    describe("after a row is removed or moved", () => {
      // An admin invite requires a name, by a mutation each row reads on its own.
      const team = {
        hash: "t1",
        type: "object",
        properties: {
          invites: {
            type: "array",
            items: {
              type: "object",
              properties: {
                email: { type: "string" },
                name: { type: "string" },
                admin: { type: "boolean" },
              },
              required: ["email"],
              mutations: [
                {
                  key: "adminInvite",
                  conditions: [{ input: "admin", operator: "equals", value: true }],
                  operations: [{ op: "appendUnique", path: ["required"], value: "name" }],
                },
              ],
            },
          },
        },
      } as unknown as DatafileSchema;

      function mountTeam() {
        const f = createFeaturevisor({ datafile: datafile({ team }), logLevel: "fatal" });
        const found: { handle?: any } = {};
        function Form() {
          found.handle = useSchema("team");
          return null;
        }
        render(
          <FeaturevisorProvider instance={f}>
            <Form />
          </FeaturevisorProvider>,
        );
        return { handle: () => found.handle, plain: createSchemas(f).get("team") };
      }
      const required = (field: any) => field.constraints.required === true;

      test("a row's field says what the row now at its index says, once the row above is removed", () => {
        const { handle, plain } = mountTeam();
        const before = { invites: [{ email: "a@x" }, { email: "b@x", admin: true }] };
        const after = { invites: [{ email: "b@x", admin: true }] };

        expect(required(handle().withInput(before).field("invites.0.name"))).toBe(false);
        expect(required(handle().withInput(after).field("invites.0.name"))).toBe(true);
        expect(required(plain.withInput(after).field("invites.0.name"))).toBe(true);
      });

      test("and once rows are moved, through fields as a renderer walks them", () => {
        const { handle } = mountTeam();
        const name = (values: unknown) =>
          handle()
            .withInput(values)
            .field("invites")
            .field("0")
            .fields.find((field: any) => field.name === "name");

        expect(required(name({ invites: [{}, {}, { admin: true }] }))).toBe(false);
        expect(required(name({ invites: [{ admin: true }, {}, {}] }))).toBe(true);
        // A key that goes missing where it was read changes what the rows say too.
        expect(required(name({ invites: [{}, { admin: true }] }))).toBe(false);
        expect(required(name({ invites: [{ admin: true }, { admin: true }] }))).toBe(true);
        expect(required(name({ invites: [{}, { admin: true }] }))).toBe(false);
      });

      test("a row's handle by its index is the one its index as text gives", () => {
        const { handle } = mountTeam();
        const view = handle().withInput({ invites: [{ email: "a" }, { admin: true }] });
        const list = view.field("invites");

        expect(list.field(1)).toBe(list.field("1"));
        expect(list.field(1).field("name").path).toBe("invites.1.name");
        expect(required(list.field(1).field("name"))).toBe(true);
        expect(() => list.field(1.5)).toThrow(TypeError);
      });

      test("while typing in a row keeps the other fields' handles", () => {
        const { handle } = mountTeam();
        const before = handle().withInput({ invites: [{ email: "a" }, { admin: true }] });
        const after = handle().withInput({ invites: [{ email: "ad" }, { admin: true }] });

        expect(after.field("invites.1.name")).toBe(before.field("invites.1.name"));
        expect(after.field("invites.0.name")).toBe(before.field("invites.0.name"));
        expect(after.field("invites.0.email")).not.toBe(before.field("invites.0.email"));
      });
    });

    describe("identity", () => {
      test("dependents gives the same list while it says the same", () => {
        const handle = mount({
          refine: [
            {
              key: "same",
              path: "confirmPassword",
              reads: ["password"],
              check: () => true,
            },
          ],
        });
        expect(handle().dependents("accountType")).toBe(handle().dependents("accountType"));
        expect(handle().dependents("accountType")).toEqual(["taxId"]);
        expect(handle().dependents("lastName")).toBe(handle().dependents("lastName"));
        expect(handle().dependents("lastName")).toEqual([]);
        expect(handle().dependents("password")).toBe(handle().dependents("password"));
        expect(handle().withInput(start).dependents("password")).toBe(
          handle().dependents("password"),
        );
      });

      test("a field's handle stays the same when a scope's attribute the rules do not read changes", () => {
        const f = createFeaturevisor({ datafile: datafile({ profile }), logLevel: "fatal" });
        const seen: unknown[] = [];
        function Form() {
          seen.push(
            useSchema("profile")
              .withInput({ ...start })
              .field("lastName"),
          );
          return null;
        }
        const tree = (page: string) => (
          <FeaturevisorProvider instance={f}>
            <FeaturevisorScope context={{ page }}>
              <Form />
            </FeaturevisorScope>
          </FeaturevisorProvider>
        );
        const view = render(tree("one"));
        view.rerender(tree("two"));
        expect(seen).toHaveLength(2);
        expect(seen[1]).toBe(seen[0]);
      });

      test("one hook handle gives several views in a render, each keeping its fields", () => {
        const handle = mount();
        const saved = { ...start, lastName: "Byron" };
        const typed = (firstName: string) => ({ ...start, firstName });
        const first = [handle().withInput(typed("A")), handle().withInput(saved)];
        const second = [handle().withInput(typed("Ad")), handle().withInput(saved)];

        expect(second[0].field("lastName")).toBe(first[0].field("lastName"));
        expect(second[1]).toBe(first[1]);
        expect(second[1].field("lastName")).toBe(first[1].field("lastName"));
        expect(second[0].field("lastName")).not.toBe(second[1].field("lastName"));
      });

      test("a form with more fields than the handles kept keeps them while rendering", () => {
        const list: DatafileSchema = {
          hash: "l1",
          type: "object",
          properties: {
            note: { type: "string" },
            rows: {
              type: "array",
              items: {
                type: "object",
                properties: { a: { type: "string" }, b: { type: "string" }, c: { type: "string" } },
              },
            },
          },
        };
        const f = createFeaturevisor({ datafile: datafile({ list }), logLevel: "fatal" });
        let handle: any;
        function Form() {
          handle = useSchema("list");
          return null;
        }
        render(
          <FeaturevisorProvider instance={f}>
            <Form />
          </FeaturevisorProvider>,
        );
        // Each row's own handle and its three fields: more than the 10,000 a family keeps.
        const rows = Array.from({ length: 2600 }, (_, index) => ({ a: `a${index}`, b: "", c: "" }));
        const walk = (values: any) => {
          const view = handle.withInput(values);
          return rows.flatMap((_, index) => {
            const row = view.field("rows").field(String(index));
            return [row, ...row.fields];
          });
        };
        const before = walk({ note: "x", rows });
        const after = walk({ note: "xy", rows });
        expect(after.filter((field, index) => field === before[index]).length).toBe(before.length);
      });
    });

    test("so a field in memo renders again only when what it shows can", () => {
      const f = createFeaturevisor({ datafile: datafile({ profile }), logLevel: "fatal" });
      const renders: Record<string, number> = {};
      const Field = React.memo(function Field(props: { field: any; value: unknown }) {
        renders[props.field.name] = (renders[props.field.name] || 0) + 1;
        return <input name={props.field.name} {...props.field.constraints} />;
      });
      let type: (values: typeof start) => void = () => {};
      function Form() {
        const [values, setValues] = React.useState(start);
        type = setValues;
        const view = useSchema("profile").withInput(values);
        return (
          <>
            {view.fields.map((field: any) => (
              <Field
                key={field.name}
                field={field}
                value={(values as Record<string, unknown>)[field.name]}
              />
            ))}
          </>
        );
      }
      render(
        <FeaturevisorProvider instance={f}>
          <Form />
        </FeaturevisorProvider>,
      );
      const first = { ...renders };

      act(() => type({ ...start, firstName: "Ad" }));
      act(() => type({ ...start, firstName: "A" }));
      expect(renders.firstName).toBe(first.firstName + 2);
      expect(renders.lastName).toBe(first.lastName);
      expect(renders.address).toBe(first.address);

      act(() => type({ ...start, firstName: "A", accountType: "business" }));
      expect(renders.lastName).toBe(first.lastName + 1);
    });
  });

  test("a provider takes its messages or an instance, never both", () => {
    const f = createFeaturevisor({ datafile: datafile(), logLevel: "fatal" });
    const s = createSchemas(f);
    const both = () => (
      // @ts-expect-error an instance created elsewhere has its own messages
      <SchemasProvider schemas={s} messages={{ required: "Fill this in" }}>
        {null}
      </SchemasProvider>
    );
    void both;
    const either = [
      <SchemasProvider key="a" schemas={s}>
        {null}
      </SchemasProvider>,
      <SchemasProvider key="b" messages={{ required: "Fill this in" }}>
        {null}
      </SchemasProvider>,
    ];
    void either;
  });
});

describe("useValidation", () => {
  test("validates while rendering, and again when the value changes", () => {
    const f = sdk();
    let setCode: (code: string) => void = () => {};
    let latest: any;
    function CouponField() {
      const [code, setter] = React.useState("x");
      setCode = setter;
      latest = useValidation(useSchema("coupon"), code);
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <CouponField />
      </FeaturevisorProvider>,
    );

    expect(latest.issues[0].code).toBe("pattern");
    expect(latest.validating).toBe(false);
    act(() => setCode("ABCD1234"));
    expect(latest).toEqual({ value: "ABCD1234", validating: false });
  });

  test("gives the same result and issues until they change, so an effect can depend on them", () => {
    const f = sdk();
    const results: any[] = [];
    let again: () => void = () => {};
    let setName: (name: string) => void = () => {};
    function Field() {
      const [name, setter] = React.useState("a");
      setName = setter;
      again = React.useReducer((count: number) => count + 1, 0)[1];
      results.push(useValidation(useSchema("signUp").field("username"), name));
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <Field />
      </FeaturevisorProvider>,
    );
    act(() => again());
    expect(results).toHaveLength(2);
    expect(results[1]).toBe(results[0]);

    act(() => setName("b"));
    // Another value with the same issue is told apart by its issue's params alone, and they are equal.
    expect(results[2].issues).toEqual(results[0].issues);
    act(() => setName("adalovelace"));
    expect(results[3]).not.toBe(results[2]);
    expect(results[3].issues).toBeUndefined();
  });

  test("rules answer at once, and checks in code wait for the pause", async () => {
    const f = sdk();
    const asked: string[] = [];
    let setName: (name: string) => void = () => {};
    let latest: any;
    function UsernameField() {
      const [name, setter] = React.useState("ab");
      setName = setter;
      const handle = useSchema("signUp", {
        refine: [
          {
            key: "usernameFree",
            path: "username",
            check: async (username: string) => {
              asked.push(username);
              return username !== "taken";
            },
          },
        ],
      });
      latest = useValidation(handle.field("username"), name, { debounce: 20 });
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <UsernameField />
      </FeaturevisorProvider>,
    );

    // Too short: the rule's issue shows at once, and no check runs.
    expect(latest.issues[0].code).toBe("minLength");

    act(() => setName("taken"));
    expect(latest.validating).toBe(true);
    expect(latest.issues).toBeUndefined();

    await act(() => wait(40));
    expect(latest.validating).toBe(false);
    expect(latest.issues[0].code).toBe("refine");

    act(() => setName("user-1"));
    await act(() => wait(40));
    expect(latest).toEqual({ value: "user-1", validating: false });
    expect(asked).toEqual(["taken", "user-1"]);
  });
});

describe("useValidation and requests in flight", () => {
  /** A check that waits to be answered, and says which of its calls were aborted. */
  function usernames() {
    const aborted: string[] = [];
    const asked: string[] = [];
    const answers: Record<string, (free: boolean) => void> = {};
    const refine = [
      {
        key: "usernameFree",
        path: "username",
        check: (name: string, { signal }: { signal: AbortSignal }) => {
          asked.push(name);
          return new Promise<boolean>((resolve, reject) => {
            answers[name] = resolve;
            signal.addEventListener("abort", () => {
              aborted.push(name);
              reject(signal.reason);
            });
          });
        },
      },
    ];
    return { aborted, asked, answers, options: { refine } };
  }

  /** A field of a form, as a form renders one: from a view of what it holds. */
  function mountView(api: ReturnType<typeof usernames>, fields = 1) {
    const seen: { handle?: any; results: any[] } = { results: [] };
    function Field(props: { field: any; value: string; index: number }) {
      seen.results[props.index] = useValidation(props.field, props.value, { debounce: 5 });
      return null;
    }
    function Form(props: { name: string; fields: number }) {
      const signUp = useSchema("signUp", api.options);
      seen.handle = signUp;
      const field = signUp.withInput({ username: props.name }).field("username");
      return (
        <>
          {Array.from({ length: props.fields }, (_, index) => (
            <Field key={index} field={field} value={props.name} index={index} />
          ))}
        </>
      );
    }
    const f = sdk();
    const page = (name: string, count = fields) => (
      <FeaturevisorProvider instance={f}>
        <Form name={name} fields={count} />
      </FeaturevisorProvider>
    );
    const view = render(page("grace"));
    return { seen, view, page };
  }

  test("a newer value in a form's view aborts the older one's request", async () => {
    const api = usernames();
    const { seen, view, page } = mountView(api);
    await act(() => wait(15));
    expect(api.asked).toEqual(["grace"]);

    view.rerender(page("linus"));
    await act(() => wait(15));
    expect(api.asked).toEqual(["grace", "linus"]);
    expect(api.aborted).toEqual(["grace"]);

    await act(async () => api.answers.linus(false));
    expect(seen.results[0].issues[0].code).toBe("refine");
  });

  test("unmounting aborts the request nobody waits for", async () => {
    const api = usernames();
    const { view } = mountView(api);
    await act(() => wait(15));
    view.unmount();
    expect(api.aborted).toEqual(["grace"]);
  });

  test("a validation the application waits on keeps its request, whatever the field does", async () => {
    const api = usernames();
    const { seen, view, page } = mountView(api);
    const submitted = seen.handle.validate({ username: "grace" });
    const field = seen.handle.withInput({ username: "grace" }).field("username").validate("grace");
    await act(() => wait(15));
    // The field, the submit and the application's own validation share one request.
    expect(api.asked).toEqual(["grace"]);

    view.rerender(page("linus"));
    await act(() => wait(15));
    expect(api.aborted).toEqual([]);
    view.unmount();
    expect(api.aborted).toEqual(["linus"]);

    api.answers.grace(true);
    expect(await submitted).toEqual({ value: { username: "grace" } });
    expect(await field).toEqual({ value: "grace" });
  });

  test("two fields showing one value share its request, which lasts while either is there", async () => {
    const api = usernames();
    const { seen, view, page } = mountView(api, 2);
    await act(() => wait(15));
    view.rerender(page("grace", 1));
    expect(api.aborted).toEqual([]);

    await act(async () => api.answers.grace(false));
    expect(api.asked).toEqual(["grace"]);
    expect(seen.results[0].issues[0].code).toBe("refine");
  });

  test("a plain handle's older request is aborted too", async () => {
    const api = usernames();
    const f = sdk();
    const username = createSchemas(f).get("signUp", api.options).field("username");
    function Field(props: { name: string }) {
      useValidation(username, props.name, { debounce: 5 });
      return null;
    }
    const page = (name: string) => (
      <FeaturevisorProvider instance={f}>
        <Field name={name} />
      </FeaturevisorProvider>
    );
    const view = render(page("grace"));
    await act(() => wait(15));
    view.rerender(page("linus"));
    await act(() => wait(15));
    expect(api.aborted).toEqual(["grace"]);
  });
});

describe("a schema the datafile lacks", () => {
  function mount(content?: DatafileContent, key = "invites") {
    const reported: string[] = [];
    const f = createFeaturevisor({
      ...(content ? { datafile: content } : {}),
      logLevel: "warn",
      onDiagnostic: ({ code, details }: any) =>
        code === "schema_not_found" && reported.push(details.schemaKey),
    });
    const Form = () => <>{useSchema(key).hash ? "ready" : "waiting"}</>;
    const view = render(
      <FeaturevisorProvider instance={f}>
        <Form />
        <Form />
      </FeaturevisorProvider>,
    );
    return { f, reported, view };
  }

  test("is reported once by a form that waits for it, and again with a datafile that still lacks it", () => {
    const { f, reported, view } = mount(datafile());
    expect(view.container.textContent).toBe("waitingwaiting");
    expect(reported).toEqual(["invites"]);

    act(() => void f.setDatafile(datafile({ signUp }, "2")));
    expect(reported).toEqual(["invites", "invites"]);
    view.unmount();
    f.setDatafile(datafile({ signUp }, "3"));
    expect(reported).toHaveLength(2);
  });

  test("is not reported before a datafile arrives, nor when the first one has it", () => {
    const { f, reported, view } = mount(undefined, "signUp");
    expect(reported).toEqual([]);
    act(() => void f.setDatafile(datafile()));
    expect(view.container.textContent).toBe("readyready");
    expect(reported).toEqual([]);

    // A later datafile that drops it is told at once.
    act(() => void f.setDatafile(datafile({ coupon }, "2"), true));
    expect(view.container.textContent).toBe("waitingwaiting");
    expect(reported).toEqual(["signUp"]);
  });
});

describe("errors while checking", () => {
  class Boundary extends React.Component<{ children: React.ReactNode }, { error?: Error }> {
    state: { error?: Error } = {};
    static getDerivedStateFromError(error: Error) {
      return { error };
    }
    render() {
      return this.state.error ? `caught: ${this.state.error.message}` : this.props.children;
    }
  }

  const quiet = () => jest.spyOn(console, "error").mockImplementation(() => {});

  test("a validation that fails reaches the nearest error boundary, and the field stops checking", async () => {
    const f = sdk();
    // A handle as the hook reads one, whose validation rejects once the rules pass.
    const failing = {
      key: "signUp",
      checkDependencies: () => [],
      validateRules: (value: unknown) => ({ value }),
      hasChecks: () => true,
      validate: () => Promise.reject(new Error("validation broke")),
      viewValues: () => undefined,
      origin: (createSchemas(f).get("signUp") as any).origin,
    };
    function NameField() {
      const result = useValidation(failing as never, "grace", { debounce: 5 });
      return <>{result.validating ? "checking" : "ok"}</>;
    }
    const silence = quiet();
    const view = render(
      <FeaturevisorProvider instance={f}>
        <Boundary>
          <NameField />
        </Boundary>
      </FeaturevisorProvider>,
    );
    await act(() => wait(30));
    silence.mockRestore();

    expect(view.container.textContent).toBe("caught: validation broke");
  });

  test("a translate that throws for a check's issue reaches the error boundary too", async () => {
    const f = sdk();
    const refine = [
      { key: "free", path: "username", check: async (name: string) => name !== "grace" },
    ];
    const translate = (issue: { code: string }) => {
      if (issue.code === "refine") throw new Error("no words for refine");
      return undefined;
    };
    function NameField() {
      const signUp = useSchema("signUp", { refine });
      const result = useValidation(signUp.field("username"), "grace");
      return <>{result.validating ? "checking" : (result.issues?.[0].message ?? "ok")}</>;
    }
    const silence = quiet();
    const view = render(
      <FeaturevisorProvider instance={f}>
        <SchemasProvider translate={translate}>
          <Boundary>
            <NameField />
          </Boundary>
        </SchemasProvider>
      </FeaturevisorProvider>,
    );
    await act(() => wait(20));
    silence.mockRestore();

    expect(view.container.textContent).toBe("caught: no words for refine");
  });

  test("a check that throws fails closed with its issue, and the field stops checking", async () => {
    const f = sdk();
    const refine = [
      {
        key: "free",
        path: "username",
        check: async () => {
          throw new Error("down");
        },
      },
    ];
    let latest: any;
    function NameField() {
      const signUp = useSchema("signUp", { refine });
      latest = useValidation(signUp.field("username"), "grace");
      return null;
    }
    render(
      <FeaturevisorProvider
        instance={createFeaturevisor({ datafile: datafile(), logLevel: "fatal" })}
      >
        <NameField />
      </FeaturevisorProvider>,
    );
    await act(() => wait(20));
    void f;
    expect(latest.validating).toBe(false);
    expect(latest.issues[0].code).toBe("refineError");
  });
});

describe("useValidation on a whole form", () => {
  const booking: DatafileSchema = {
    hash: "b1",
    type: "object",
    properties: {
      promoCode: { type: "string", pattern: "^[A-Z0-9]+$" },
      guests: { type: "integer", minimum: 1 },
      acceptHouseRules: { type: "boolean" },
    },
    required: ["acceptHouseRules"],
  };
  const paths = (result: any) => (result.issues || []).map((issue: any) => issue.path.join("."));

  function mount(initial: Record<string, unknown>) {
    const f = createFeaturevisor({ datafile: datafile({ booking }), logLevel: "fatal" });
    const asked: string[] = [];
    const seen: { handle?: any; latest?: any; results: any[] } = { results: [] };
    function Form({ values }: { values: Record<string, unknown> }) {
      const schema = useSchema("booking", {
        refine: [
          {
            key: "promoValid",
            path: "promoCode",
            check: async (code: string) => {
              asked.push(code);
              await wait(10);
              return code === "GOOD";
            },
          },
        ],
      });
      seen.handle = schema;
      seen.latest = useValidation(schema, values);
      seen.results.push(seen.latest);
      return null;
    }
    const tree = (values: Record<string, unknown>) => (
      <FeaturevisorProvider instance={f}>
        <Form values={values} />
      </FeaturevisorProvider>
    );
    const view = render(tree(initial));
    return {
      asked,
      seen,
      rerender: (values: Record<string, unknown>) => view.rerender(tree(values)),
    };
  }

  test("runs every check whose own field is clean while other rules fail, as validate does", async () => {
    const values = { promoCode: "WINTER99", guests: 2 };
    const { asked, seen } = mount(values);

    // The rules answer at once, and nothing waits until a check runs.
    expect(paths(seen.latest)).toEqual(["acceptHouseRules"]);
    expect(seen.latest.validating).toBe(false);
    await act(() => wait(2));
    expect(seen.latest.validating).toBe(true);
    await act(() => wait(20));
    expect(seen.latest.validating).toBe(false);
    expect(paths(seen.latest)).toEqual(["acceptHouseRules", "promoCode"]);

    const direct = await seen.handle.validate(values);
    expect(seen.latest.issues).toEqual(direct.issues);
    expect(asked).toEqual(["WINTER99"]);
  });

  test("a field whose own rules fail asks nothing and never says it is checking", async () => {
    const { asked, seen } = mount({ promoCode: "winter 99", guests: 2 });

    await act(() => wait(20));
    expect(seen.results.every((result) => result.validating === false)).toBe(true);
    expect(paths(seen.latest)).toEqual(["acceptHouseRules", "promoCode"]);
    expect(asked).toEqual([]);
  });

  test("a check's issue stays while another field is typed in, until it is checked again", async () => {
    const { asked, seen, rerender } = mount({ promoCode: "WINTER99", guests: 2 });
    await act(() => wait(20));
    expect(paths(seen.latest)).toEqual(["acceptHouseRules", "promoCode"]);

    rerender({ promoCode: "WINTER99", guests: 3 });
    expect(paths(seen.latest)).toEqual(["acceptHouseRules", "promoCode"]);
    await act(() => wait(20));
    expect(paths(seen.latest)).toEqual(["acceptHouseRules", "promoCode"]);

    // A new code drops the old code's issue while the new one is checked.
    rerender({ promoCode: "GOOD", guests: 3 });
    expect(paths(seen.latest)).toEqual(["acceptHouseRules"]);
    await act(() => wait(20));
    expect(paths(seen.latest)).toEqual(["acceptHouseRules"]);
    expect(asked).toEqual(["WINTER99", "GOOD"]);
  });
});

describe("a language switch", () => {
  const words: Record<string, Record<string, string>> = {
    en: { fmt: "Wrong format", bad: "This promo code is not valid" },
    nl: { fmt: "Verkeerde vorm", bad: "Deze kortingscode is niet geldig" },
  };

  test("words the issues of checks again at once, without asking them again", async () => {
    const f = sdk();
    const asked: string[] = [];
    const seen: { latest?: any } = {};
    const promo = {
      key: "promo",
      check: async (code: string) => {
        asked.push(code);
        return code === "GOOD1234";
      },
      message: "bad",
    };
    function Promo({ value }: { value: string }) {
      const coupon = useSchema("coupon", { refine: [promo] });
      seen.latest = useValidation(coupon, value);
      return null;
    }
    const tree = (locale: string, value: string) => (
      <FeaturevisorProvider instance={f}>
        <SchemasProvider
          messages={{ pattern: "fmt" }}
          translate={(issue) => words[locale][issue.message]}
        >
          <Promo value={value} />
        </SchemasProvider>
      </FeaturevisorProvider>
    );
    const message = () => seen.latest.issues?.[0]?.message;

    const view = render(tree("en", "bad code"));
    expect(message()).toBe("Wrong format");
    view.rerender(tree("nl", "bad code"));
    expect(message()).toBe("Verkeerde vorm");

    view.rerender(tree("nl", "WRONG123"));
    await act(() => wait(10));
    expect(message()).toBe("Deze kortingscode is niet geldig");

    view.rerender(tree("en", "WRONG123"));
    await act(() => wait(0));
    expect(message()).toBe("This promo code is not valid");
    expect(seen.latest.validating).toBe(false);
    expect(asked).toEqual(["WRONG123"]);

    // The same words, written anew on every render, ask for nothing more.
    view.rerender(tree("en", "WRONG123"));
    await act(() => wait(0));
    expect(message()).toBe("This promo code is not valid");
    expect(asked).toEqual(["WRONG123"]);
  });

  test("a new translate renders only the fields whose words it changes, asking nothing", async () => {
    const f = sdk();
    const asked: string[] = [];
    const promo = {
      key: "promo",
      check: async (code: string) => {
        asked.push(code);
        return code === "GOOD1234";
      },
      message: "bad",
    };
    let renders = 0;
    const seen: { message?: string } = {};
    const Promo = React.memo(function Promo({ value }: { value: string }) {
      renders++;
      const coupon = useSchema("coupon", { refine: [promo] });
      seen.message = useValidation(coupon, value).issues?.[0]?.message;
      return null;
    });
    let setLocale: (locale: string) => void = () => {};
    let tick: () => void = () => {};
    function App() {
      const [locale, setter] = React.useState("en");
      setLocale = setter;
      tick = React.useReducer((count: number) => count + 1, 0)[1];
      return (
        // A translate written inline is another function on every render of the app.
        <SchemasProvider translate={(issue) => words[locale][issue.message]}>
          <Promo value="WRONG123" />
        </SchemasProvider>
      );
    }
    render(
      <FeaturevisorProvider instance={f}>
        <App />
      </FeaturevisorProvider>,
    );
    await act(() => wait(10));
    expect(seen.message).toBe("This promo code is not valid");

    // A translate that words the same renders no memoized field.
    renders = 0;
    act(() => tick());
    await act(() => wait(10));
    expect(renders).toBe(0);

    renders = 0;
    act(() => setLocale("nl"));
    expect(seen.message).toBe("Deze kortingscode is niet geldig");
    await act(() => wait(10));
    expect(renders).toBe(1);
    expect(asked).toEqual(["WRONG123"]);
  });
});

describe("a context only checks, sources or words read", () => {
  // A name that is too short, by a rule, and taken, by a check, which reads no context.
  const profile: DatafileSchema = {
    hash: "p1",
    type: "object",
    properties: {
      displayName: { type: "string", minLength: 3 },
      nickname: { type: "string" },
      slot: { type: "string" },
    },
  };
  const said: Record<string, Record<string, string>> = {
    en: { short: "Too short", taken: "That name is taken" },
    nl: { short: "Te kort", taken: "Die naam is bezet" },
  };
  const translate = (issue: { code: string }, { context }: { context: any }) =>
    said[context.locale][issue.code === "minLength" ? "short" : "taken"];

  function profileSdk(context: Record<string, unknown> = {}) {
    return createFeaturevisor({
      datafile: datafile({ profile }),
      logLevel: "fatal",
      context: { userId: "user-1", ...context },
    });
  }

  test("a language switch in a scope words a check's issue again at once, asking nothing", async () => {
    const f = profileSdk();
    const asked: string[] = [];
    const refine = [
      {
        key: "free",
        path: "nickname",
        check: async (name: string) => {
          asked.push(name);
          return name !== "ada";
        },
      },
    ];
    const shown: string[] = [];
    function Fields() {
      const profile = useSchema("profile", { refine });
      const values = { displayName: "Ad", nickname: "ada" };
      const short = useValidation(profile.withInput(values).field("displayName"), "Ad");
      const taken = useValidation(profile.withInput(values).field("nickname"), "ada");
      const text = [short, taken]
        .map((result) => (result.validating ? "checking" : result.issues?.[0].message))
        .join(", ");
      shown.push(text);
      return null;
    }
    const tree = (locale: string) => (
      <FeaturevisorProvider instance={f}>
        <SchemasProvider translate={translate}>
          <FeaturevisorScope context={{ locale }}>
            <Fields />
          </FeaturevisorScope>
        </SchemasProvider>
      </FeaturevisorProvider>
    );
    const view = render(tree("en"));
    await act(() => wait(10));
    expect(shown[shown.length - 1]).toBe("Too short, That name is taken");

    shown.length = 0;
    view.rerender(tree("nl"));
    expect(shown[0]).toBe("Te kort, Die naam is bezet");
    await act(() => wait(10));
    expect(shown.every((text) => text === "Te kort, Die naam is bezet")).toBe(true);
    expect(asked).toEqual(["ada"]);
  });

  test("a language switch in the instance's context words every issue again, though nothing else renders", async () => {
    const f = profileSdk({ locale: "en" });
    const s = createSchemas(f, { translate });
    const asked: string[] = [];
    const refine = [
      {
        key: "free",
        path: "nickname",
        check: async (name: string) => {
          asked.push(name);
          return name !== "ada";
        },
      },
    ];
    const shown: Record<string, string | undefined> = {};
    const Field = React.memo(function Field(props: { name: string; field: any; value: string }) {
      shown[props.name] = useValidation(props.field, props.value).issues?.[0].message;
      return null;
    });
    function Fields() {
      const profile = useSchema("profile", { refine });
      return (
        <>
          <Field name="provider" field={profile.field("displayName")} value="Ad" />
          <Field name="check" field={profile.field("nickname")} value="ada" />
        </>
      );
    }
    function Plain() {
      const own = s.get("profile", { refine });
      return <Field name="own" field={own.field("nickname")} value="ada" />;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <SchemasProvider translate={translate}>
          <Fields />
        </SchemasProvider>
        <SchemasProvider schemas={s}>
          <Plain />
        </SchemasProvider>
      </FeaturevisorProvider>,
    );
    await act(() => wait(10));
    expect(shown).toEqual({
      provider: "Too short",
      check: "That name is taken",
      own: "That name is taken",
    });

    act(() => f.setContext({ locale: "nl" }));
    await act(() => wait(10));
    expect(shown).toEqual({
      provider: "Te kort",
      check: "Die naam is bezet",
      own: "Die naam is bezet",
    });
    // The hook's handle kept its answer, and a plain handle keeps none.
    expect(asked).toEqual(["ada", "ada", "ada"]);
  });

  // However the schemas reach the hooks, they follow the instance the schemas come from.
  const around: Array<[string, (f: any, other: any) => (children: React.ReactNode) => any]> = [
    [
      "under its FeaturevisorProvider",
      (f) => (children) => <FeaturevisorProvider instance={f}>{children}</FeaturevisorProvider>,
    ],
    [
      "given to a SchemasProvider alone",
      (f) => {
        const s = createSchemas(f);
        return (children) => <SchemasProvider schemas={s}>{children}</SchemasProvider>;
      },
    ],
    [
      "given under another instance's FeaturevisorProvider",
      (f, other) => {
        const s = createSchemas(f);
        return (children) => (
          <FeaturevisorProvider instance={other}>
            <SchemasProvider schemas={s}>{children}</SchemasProvider>
          </FeaturevisorProvider>
        );
      },
    ],
  ];

  test.each(around)(
    "a source and a check that read the instance's context ask again when it changes, %s",
    async (_name, within) => {
      const f = profileSdk({ clinicId: "gp-1" });
      const other = profileSdk({ clinicId: "elsewhere" });
      const wrap = within(f, other);
      const calls: string[] = [];
      const slots: Record<string, string[]> = { "gp-1": ["gp-0930"], "derm-1": ["derm-1000"] };
      const source = {
        key: "slots",
        path: "slot",
        search: async (query: string, { context }: { context: any }) => {
          calls.push(`search ${context.clinicId}`);
          return slots[context.clinicId].filter((slot) => slot.startsWith(query));
        },
        lookup: async (slot: string, { context }: { context: any }) => {
          calls.push(`lookup ${context.clinicId}`);
          return slots[context.clinicId].indexOf(slot) !== -1;
        },
      };
      const options = { optionSources: [source] };
      let state: any = {};
      function Slots() {
        const field = useSchema("profile", options).field("slot");
        const found = useSearch(field, "derm");
        const live = useValidation(field, "derm-1000");
        state = { found: found.options.map((option) => option.value), code: live.issues?.[0].code };
        return null;
      }
      render(wrap(<Slots />));
      await act(() => wait(10));
      expect(state).toEqual({ found: [], code: "enum" });

      // Another instance's context is none of theirs.
      act(() => other.setContext({ clinicId: "derm-1" }));
      await act(() => wait(10));
      expect(calls.sort()).toEqual(["lookup gp-1", "search gp-1"]);

      act(() => f.setContext({ clinicId: "derm-1" }));
      await act(() => wait(10));
      expect(state).toEqual({ found: ["derm-1000"], code: undefined });
      expect(calls.sort()).toEqual([
        "lookup derm-1",
        "lookup gp-1",
        "search derm-1",
        "search gp-1",
      ]);
    },
  );

  test.each(around)(
    "an answer for the last account never lands after the next one's, %s",
    async (_name, within) => {
      const f = profileSdk({ account: "one" });
      const wrap = within(f, profileSdk({ account: "elsewhere" }));
      const answers: Array<[string, () => void]> = [];
      const later = (account: string, value: unknown) =>
        new Promise<any>((done) => answers.push([account, () => done(value)]));
      // Neither listens to its signal, as a careless one would not.
      const source = {
        key: "slots",
        path: "slot",
        search: (query: string, { context }: any) =>
          later(context.account, [`${context.account} ${query}`]),
        lookup: (_slot: string, { context }: any) =>
          later(context.account, context.account === "one"),
      };
      const options = { optionSources: [source] };
      let state: any;
      function Slots() {
        const field = useSchema("profile", options).field("slot");
        const found = useSearch(field, "a");
        const live = useValidation(field, "slot-1");
        state = {
          found: found.options.map((option) => option.value),
          searching: found.searching,
          refused: Boolean(live.issues),
          validating: live.validating,
        };
        return null;
      }
      const answer = (account: string) =>
        act(async () => {
          for (const [asked, go] of answers) if (asked === account) go();
          await wait(5);
        });
      render(wrap(<Slots />));
      await act(() => wait(5));
      await answer("one");
      expect(state).toEqual({
        found: ["one a"],
        searching: false,
        refused: false,
        validating: false,
      });

      // Asked for one account, then for the next before the first answers.
      act(() => f.setContext({ account: "two" }));
      expect([state.found, state.searching]).toEqual([[], true]);
      await act(() => wait(5));
      act(() => f.setContext({ account: "three" }));
      await act(() => wait(5));
      await answer("three");
      await answer("two");
      expect(state).toEqual({
        found: ["three a"],
        searching: false,
        refused: true,
        validating: false,
      });
    },
  );

  test("the hooks follow the next provider's instance when it is replaced", async () => {
    const [one, two] = ["one", "two"].map((account) => createSchemas(profileSdk({ account })));
    const source = {
      key: "slots",
      path: "slot",
      search: async (query: string, { context }: any) => [`${context.account} ${query}`],
      lookup: async (_slot: string, { context }: any) => context.account === "one",
    };
    const options = { optionSources: [source] };
    let state: any;
    function Slots() {
      const field = useSchema("profile", options).field("slot");
      const { options: found } = useSearch(field, "a");
      const live = useValidation(field, "slot-1");
      state = [found.map((option) => option.value), Boolean(live.issues)];
      return null;
    }
    const tree = (schemas: any) => (
      <SchemasProvider schemas={schemas}>
        <Slots />
      </SchemasProvider>
    );
    const view = render(tree(one));
    await act(() => wait(10));
    expect(state).toEqual([["one a"], false]);
    view.rerender(tree(two));
    expect(state[0]).toEqual([]);
    await act(() => wait(10));
    expect(state).toEqual([["two a"], true]);
  });

  test("a handle of another instance than the provider's is followed by its own", async () => {
    const f = profileSdk({ account: "one" });
    const s = createSchemas(f);
    const source = {
      key: "slots",
      path: "slot",
      search: async (query: string, { context }: any) => [`${context.account} ${query}`],
    };
    const field = s.get("profile", { optionSources: [source] }).field("slot");
    let found: any;
    function Slots() {
      found = useSearch(field, "a").options.map((option) => option.value);
      return null;
    }
    render(
      <FeaturevisorProvider instance={profileSdk({ account: "elsewhere" })}>
        <Slots />
      </FeaturevisorProvider>,
    );
    await act(() => wait(10));
    expect(found).toEqual(["one a"]);
    act(() => f.setContext({ account: "two" }));
    await act(() => wait(10));
    expect(found).toEqual(["two a"]);
  });
});

describe("option sources in React", () => {
  const profile: DatafileSchema = {
    hash: "p1",
    type: "object",
    properties: {
      country: { type: "string", enum: ["nl", "de"] },
      city: { type: "string" },
    },
  };
  const names: Record<string, string[]> = {
    nl: ["Amsterdam", "Amersfoort", "Rotterdam", "The Hague", "Utrecht"],
    de: ["Berlin", "Hamburg", "Munich"],
  };

  function profileSdk() {
    return createFeaturevisor({
      datafile: datafile({ profile }),
      logLevel: "fatal",
      context: { userId: "user-1" },
    });
  }

  test("useSearch waits for the pause and enough letters, aborts a stale search, and keeps the last choices while searching", async () => {
    const f = profileSdk();
    const calls: string[] = [];
    const aborted: string[] = [];
    const cities = {
      key: "cities",
      path: "city",
      reads: ["country"],
      search: (query: string, { input, signal }: { input: any; signal: AbortSignal }) =>
        new Promise<string[]>((done) => {
          calls.push(`${input.country}:${query}`);
          signal.addEventListener("abort", () => aborted.push(query));
          setTimeout(
            () => done(names[input.country].filter((city) => city.toLowerCase().startsWith(query))),
            20,
          );
        }),
    };
    function City(props: { query: string; country: string }) {
      const city = useSchema("profile", { optionSources: [cities] })
        .withInput({ country: props.country })
        .field("city");
      const state = useSearch(city, props.query, { debounce: 10, minLength: 2 });
      return (
        <span data-testid="state">
          {JSON.stringify([state.options.map((option) => option.value), state.searching])}
        </span>
      );
    }
    const page = (query: string, country = "nl") => (
      <FeaturevisorProvider instance={f}>
        <City query={query} country={country} />
      </FeaturevisorProvider>
    );
    const view = render(page("a"));
    const state = () => view.getByTestId("state").textContent;

    expect(state()).toBe("[[],false]");
    view.rerender(page("am"));
    expect(state()).toBe("[[],true]");
    await act(() => wait(15));
    expect(calls).toEqual(["nl:am"]);

    // A newer query aborts the search in flight, and waits for its own pause.
    view.rerender(page("ams"));
    expect(aborted).toEqual(["am"]);
    await act(() => wait(50));
    expect(state()).toBe('[["Amsterdam"],false]');

    // The last choices stay while the next search runs.
    view.rerender(page("am"));
    expect(state()).toBe('[["Amsterdam"],true]');
    await act(() => wait(50));
    expect(state()).toBe('[["Amsterdam","Amersfoort"],false]');

    // A field the source reads searches again, with none of the other country's cities meanwhile,
    // and a query too short gives no choices.
    view.rerender(page("am", "de"));
    expect(state()).toBe("[[],true]");
    await act(() => wait(50));
    expect(calls).toEqual(["nl:am", "nl:ams", "nl:am", "de:am"]);
    expect(state()).toBe("[[],false]");
    view.rerender(page("a", "de"));
    expect(state()).toBe("[[],false]");
  });

  test("useSearch never shows one account's choices to the next, and keeps them through a new datafile", async () => {
    const f = profileSdk();
    const answers: Array<() => void> = [];
    const answer = () => act(async () => answers.splice(0).forEach((go) => go()));
    const accounts = {
      key: "accounts",
      path: "city",
      search: (query: string, { context }: any) =>
        new Promise<string[]>((done) => {
          answers.push(() => done([`${context.account ?? "none"} ${query}`]));
        }),
    };
    let shown: unknown;
    function City(props: { query: string }) {
      const field = useSchema("profile", { optionSources: [accounts] }).field("city");
      const { options, searching } = useSearch(field, props.query);
      shown = [options.map((option) => option.value), searching];
      return null;
    }
    const page = (account: string, query = "am") => (
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={{ account }}>
          <City query={query} />
        </FeaturevisorScope>
      </FeaturevisorProvider>
    );
    const view = render(page("one"));
    await act(() => wait(2));
    await answer();
    expect(shown).toEqual([["one am"], false]);

    // Another account, by the scope and by the instance's context.
    view.rerender(page("two"));
    expect(shown).toEqual([[], true]);
    await act(() => wait(2));
    await answer();
    expect(shown).toEqual([["two am"], false]);
    act(() => f.setContext({ userId: "user-2" }));
    expect(shown).toEqual([[], true]);
    await act(() => wait(2));
    await answer();

    // The next query, and a new datafile, keep what is there until they answer.
    view.rerender(page("two", "ams"));
    expect(shown).toEqual([["two am"], true]);
    await act(() => wait(2));
    await answer();
    act(() => f.setDatafile(datafile({ profile: { ...profile, hash: "p2" } })));
    expect(shown).toEqual([["two ams"], true]);
    await act(() => wait(2));
    await answer();
    expect(shown).toEqual([["two ams"], false]);
  });

  test("useSearch says it is searching for a query typed again, until it answers", async () => {
    const f = profileSdk();
    const answers: Array<() => void> = [];
    let fail = false;
    const cities = {
      key: "cities",
      path: "city",
      search: (query: string) =>
        new Promise<string[]>((done, failed) =>
          answers.push(() => (fail ? failed(new Error("down")) : done([query]))),
        ),
    };
    let shown: unknown;
    function City(props: { query: string }) {
      const field = useSchema("profile", { optionSources: [cities] }).field("city");
      const { options, searching, error } = useSearch(field, props.query, { minLength: 2 });
      shown = [options.map((option) => option.value), searching, (error as Error)?.message];
      return null;
    }
    const page = (query: string) => (
      <FeaturevisorProvider instance={f}>
        <City query={query} />
      </FeaturevisorProvider>
    );
    const view = render(page("am"));
    const type = (query: string) => {
      view.rerender(page(query));
      return act(() => wait(2));
    };
    const answer = () => act(async () => answers.splice(0).forEach((go) => go()));
    await act(() => wait(2));
    await answer();
    expect(shown).toEqual([["am"], false, undefined]);

    // Too short, and back. What was found is there while it is asked for again.
    await type("a");
    expect(shown).toEqual([[], false, undefined]);
    await type("am");
    expect(shown).toEqual([["am"], true, undefined]);
    await answer();
    expect(shown).toEqual([["am"], false, undefined]);

    // On to the next query and back before it answers.
    await type("ams");
    await type("am");
    expect(shown).toEqual([["am"], true, undefined]);
    await answer();
    expect(shown).toEqual([["am"], false, undefined]);

    // A query that failed shows no old error while it is tried again.
    fail = true;
    await type("ams");
    await answer();
    expect(shown).toEqual([[], false, "down"]);
    fail = false;
    await type("a");
    await type("ams");
    expect(shown).toEqual([[], true, undefined]);
    await answer();
    expect(shown).toEqual([["ams"], false, undefined]);
  });

  test("useSearch ends a failed search with its error and no choices, and a field without a source never searches", async () => {
    const f = profileSdk();
    const broken = { key: "cities", path: "city", search: () => Promise.reject(new Error("down")) };
    function City(props: { field: "city" | "country" }) {
      const handle = useSchema("profile", { optionSources: [broken] }).field(props.field);
      const { options, searching, error } = useSearch(handle, "ams");
      return (
        <span data-testid="state">
          {JSON.stringify([options.length, searching, error ? (error as Error).message : null])}
        </span>
      );
    }
    const view = render(
      <FeaturevisorProvider instance={f}>
        <City field="city" />
      </FeaturevisorProvider>,
    );
    await act(() => wait(10));
    expect(view.getByTestId("state").textContent).toBe('[0,false,"down"]');

    view.rerender(
      <FeaturevisorProvider instance={f}>
        <City field="country" />
      </FeaturevisorProvider>,
    );
    expect(view.getByTestId("state").textContent).toBe("[0,false,null]");
  });

  test("useValidation checks a field in a view by what it reads, without rendering in a loop", async () => {
    const f = profileSdk();
    const calls: string[] = [];
    const cities = {
      key: "cities",
      path: "city",
      reads: ["country"],
      lookup: async (city: string, { input }: { input: any }) => {
        calls.push(`${input.country}:${city}`);
        return names[input.country]?.includes(city) ? { title: city } : undefined;
      },
    };
    let renders = 0;
    function City(props: { city: string; country: string }) {
      renders++;
      const field = useSchema("profile", { optionSources: [cities] })
        .withInput({ country: props.country })
        .field("city");
      const result = useValidation(field, props.city);
      return (
        <span data-testid="state">
          {JSON.stringify([result.validating, result.issues?.[0]?.code ?? null])}
        </span>
      );
    }
    const page = (city: string, country = "nl") => (
      <FeaturevisorProvider instance={f}>
        <City city={city} country={country} />
      </FeaturevisorProvider>
    );
    const view = render(page("Atlantis"));
    await act(() => wait(20));
    expect(view.getByTestId("state").textContent).toBe('[false,"enum"]');

    view.rerender(page("Utrecht"));
    await act(() => wait(20));
    expect(view.getByTestId("state").textContent).toBe("[false,null]");

    // A new country checks again, and the same answers are never asked twice.
    view.rerender(page("Utrecht", "de"));
    await act(() => wait(20));
    expect(view.getByTestId("state").textContent).toBe('[false,"enum"]');
    expect(calls).toEqual(["nl:Atlantis", "nl:Utrecht", "de:Utrecht"]);
    expect(renders).toBeLessThan(12);
  });

  test("useValidation checks a field in a view again only for its value or a value its checks read", async () => {
    const contact: DatafileSchema = {
      hash: "k1",
      type: "object",
      properties: {
        email: { type: "string" },
        country: { type: "string", enum: ["nl", "de"] },
        city: { type: "string" },
      },
    };
    const f = createFeaturevisor({ datafile: datafile({ contact }), logLevel: "fatal" });
    const calls: string[] = [];
    const cities = {
      key: "cities",
      path: "city",
      reads: ["country"],
      lookup: async (city: string, { input }: { input: any }) => {
        calls.push(`${input.country}:${city}`);
        return names[input.country]?.includes(city);
      },
    };
    let latest: any;
    function City(props: { values: { email: string; country: string; city: string } }) {
      const field = useSchema("contact", { optionSources: [cities] })
        .withInput(props.values)
        .field("city");
      latest = useValidation(field, props.values.city, { debounce: 20 });
      return null;
    }
    const page = (email: string, country: string, city: string) => (
      <FeaturevisorProvider instance={f}>
        <City values={{ email, country, city }} />
      </FeaturevisorProvider>
    );
    const view = render(page("a", "nl", "Utrecht"));
    await act(() => wait(40));
    expect(latest).toEqual({ value: "Utrecht", validating: false });

    // Typing in a field the lookup never reads keeps the city's result, with no pause.
    view.rerender(page("ad", "nl", "Utrecht"));
    expect(latest).toEqual({ value: "Utrecht", validating: false });

    // A value the lookup reads checks again, and so does the city itself.
    view.rerender(page("ad", "de", "Utrecht"));
    expect(latest.validating).toBe(true);
    await act(() => wait(40));
    expect(latest.issues[0].code).toBe("enum");
    view.rerender(page("ad", "de", "Berlin"));
    expect(latest.validating).toBe(true);
    await act(() => wait(40));
    expect(latest).toEqual({ value: "Berlin", validating: false });
    expect(calls).toEqual(["nl:Utrecht", "de:Utrecht", "de:Berlin"]);
  });

  test("useSearch searches a plain handle with the scope's context, as a hook's handle does", async () => {
    const f = profileSdk();
    const s = createSchemas(f);
    const seen: unknown[] = [];
    const cities = {
      key: "cities",
      path: "city",
      search: async (query: string, { context }: { context: any }) => {
        seen.push(context.country);
        return [query];
      },
    };
    const plain = s.get("profile", { optionSources: [cities] }).field("city");
    function City() {
      const own = useSchema("profile", { optionSources: [cities] }).field("city");
      useSearch(plain, "ams");
      useSearch(own, "rot");
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={{ country: "de" }}>
          <City />
        </FeaturevisorScope>
      </FeaturevisorProvider>,
    );
    await act(() => wait(10));
    expect(seen).toEqual(["de", "de"]);
  });

  test("useSearch takes an undefined query as an empty one", () => {
    const f = profileSdk();
    const cities = { key: "cities", path: "city", search: async () => ["Amsterdam"] };
    function City() {
      const field = useSchema("profile", { optionSources: [cities] }).field("city");
      const { options, searching } = useSearch(field, undefined, { minLength: 1 });
      return <span data-testid="state">{JSON.stringify([options.length, searching])}</span>;
    }
    const view = render(
      <FeaturevisorProvider instance={f}>
        <City />
      </FeaturevisorProvider>,
    );
    expect(view.getByTestId("state").textContent).toBe("[0,false]");
  });

  test("a lookup's answer is kept for the component, by validation and by lookup alike", async () => {
    const f = profileSdk();
    const calls: string[] = [];
    const cities = {
      key: "cities",
      path: "city",
      lookup: async (city: string) => {
        calls.push(city);
        return city === "Amsterdam" ? { title: "Amsterdam" } : undefined;
      },
    };
    let handle!: ReturnType<typeof useSchema>;
    function Form() {
      handle = useSchema("profile", { optionSources: [cities] });
      return null;
    }
    render(
      <FeaturevisorProvider instance={f}>
        <Form />
      </FeaturevisorProvider>,
    );

    expect((await handle.validate({ city: "Atlantis" })).issues![0].code).toBe("enum");
    expect((await handle.validate({ city: "Atlantis" })).issues![0].code).toBe("enum");
    expect(await handle.field("city").lookup("Amsterdam")).toEqual({
      value: "Amsterdam",
      title: "Amsterdam",
    });
    expect(await handle.validate({ city: "Amsterdam" })).toEqual({ value: { city: "Amsterdam" } });
    expect(calls).toEqual(["Atlantis", "Amsterdam"]);
  });

  test("a form open all day keeps the answers asked for last, never each one it had", async () => {
    const calls: string[] = [];
    const served = {
      key: "served",
      path: "city",
      check: async (city: string) => calls.push(city) > 0,
    };
    let handle!: ReturnType<typeof useSchema>;
    function Form() {
      handle = useSchema("profile", { refine: [served] });
      return null;
    }
    render(
      <FeaturevisorProvider instance={profileSdk()}>
        <Form />
      </FeaturevisorProvider>,
    );

    for (let at = 0; at < 2_500; at++) {
      await handle.validate({ city: `city-${at}` });
      // Asked for all along, as a value the form keeps is.
      await handle.validate({ city: "city-0" });
    }
    expect(calls).toHaveLength(2_500);
    await handle.validate({ city: "city-2400" });
    expect(calls).toHaveLength(2_500);
    await handle.validate({ city: "city-1" });
    expect(calls).toHaveLength(2_501);
  });
});

describe("concurrent rendering", () => {
  // Real roots and timers, so a transition can suspend while effects run.
  let root: ReturnType<typeof import("react-dom/client").createRoot> | undefined;
  beforeEach(() => {
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = false;
  });
  afterEach(() => {
    root?.unmount();
    root = undefined;
    (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  });
  function mount(element: React.ReactElement) {
    const host = document.createElement("div");
    root = require("react-dom/client").createRoot(host);
    root!.render(element);
    return host;
  }
  /** Suspends while `gate.pending` is set and its value is the one asked for. */
  const gate: { pending?: Promise<void>; release?: () => void; when?: unknown } = {};
  function Gate({ value }: { value: unknown }) {
    if (gate.pending && value === gate.when) {
      // React 18 has no `use`, and suspends on a promise thrown.
      if (!(React as any).use) throw gate.pending;
      (React as any).use(gate.pending);
    }
    return null;
  }
  function hold(when: unknown) {
    gate.when = when;
    gate.pending = new Promise((resolve) => (gate.release = resolve));
  }
  function letGo() {
    const release = gate.release;
    gate.pending = undefined;
    release?.();
  }

  test("a suspended transition's value is never checked for the value on screen", async () => {
    const f = sdk();
    const asked: string[] = [];
    const refine = [
      {
        key: "free",
        path: "username",
        check: async (name: string) => {
          asked.push(name);
          await wait(5);
          return name !== "grace";
        },
        message: "That name is taken",
      },
    ];
    const shown: string[] = [];
    let type: (value: string) => void = () => {};
    function NameField() {
      const [value, setValue] = React.useState("grace");
      type = setValue;
      const signUp = useSchema("signUp", { refine });
      const result = useValidation(signUp.field("username"), value, { debounce: 30 });
      const text = `${value}=${result.validating ? "checking" : (result.issues?.[0].message ?? "ok")}`;
      React.useEffect(() => void shown.push(text));
      return (
        <>
          {text}
          <Gate value={value} />
        </>
      );
    }
    const host = mount(
      <FeaturevisorProvider instance={f}>
        <React.Suspense fallback="loading">
          <NameField />
        </React.Suspense>
      </FeaturevisorProvider>,
    );
    await wait(5);
    expect(host.textContent).toBe("grace=checking");

    // While grace waits for its pause, a transition moves to a free name and suspends.
    hold("ada_lovelace");
    React.startTransition(() => type("ada_lovelace"));
    await wait(80);
    expect(shown).not.toContain("grace=ok");
    expect(host.textContent).toBe("grace=That name is taken");
    expect(asked).toEqual(["grace"]);

    letGo();
    await wait(80);
    expect(host.textContent).toBe("ada_lovelace=ok");
  });

  test("a committed form never validates with a scope a suspended transition rendered", async () => {
    const f = createFeaturevisor({
      datafile: datafile({ signUp }),
      logLevel: "fatal",
      context: { userId: "user-1" },
    });
    const plans: unknown[] = [];
    const refine = [
      {
        key: "plan",
        path: "username",
        check: async (_name: string, { context }: { context: any }) => {
          plans.push(context.plan);
          return true;
        },
      },
    ];
    let handle: any;
    function Form() {
      handle = useSchema("signUp", { refine });
      useValidation(handle.field("username"), "ada", { debounce: 20 });
      return null;
    }
    let choose: (plan: string) => void = () => {};
    function Page() {
      const [plan, setPlan] = React.useState("paid");
      choose = setPlan;
      return (
        <FeaturevisorScope context={{ plan }}>
          <Form />
          <Gate value={plan} />
        </FeaturevisorScope>
      );
    }
    mount(
      <FeaturevisorProvider instance={f}>
        <React.Suspense fallback="loading">
          <Page />
        </React.Suspense>
      </FeaturevisorProvider>,
    );
    await wait(5);
    hold("free");
    React.startTransition(() => choose("free"));
    await wait(60);
    // A submit while the transition waits validates with what is on screen.
    await handle.validate({ username: "ada2" });
    expect(plans).toEqual(["paid", "paid"]);
    letGo();
    await wait(60);
  });

  test("a submit while a transition waits uses the committed options and words", async () => {
    const f = sdk();
    let handle: any;
    function Form({ locale }: { locale: string }) {
      handle = useSchema("signUp", {
        messages: { username: { minLength: locale === "nl" ? "Te kort" : "Too short" } },
      });
      return <Gate value={locale} />;
    }
    let choose: (locale: string) => void = () => {};
    function Page() {
      const [locale, setLocale] = React.useState("en");
      choose = setLocale;
      return (
        <SchemasProvider translate={(issue) => `${locale}: ${issue.message}`}>
          <Form locale={locale} />
        </SchemasProvider>
      );
    }
    mount(
      <FeaturevisorProvider instance={f}>
        <React.Suspense fallback="loading">
          <Page />
        </React.Suspense>
      </FeaturevisorProvider>,
    );
    await wait(5);
    hold("nl");
    React.startTransition(() => choose("nl"));
    await wait(30);
    expect(handle.validate({ username: "ab" }).issues[0].message).toBe("en: Too short");
    letGo();
    await wait(30);
    expect(handle.validate({ username: "ab" }).issues[0].message).toBe("nl: Te kort");
  });

  test("a kept field checks with the input on screen, not a suspended transition's", async () => {
    const person: DatafileSchema = {
      hash: "p1",
      type: "object",
      properties: { firstName: { type: "string" }, lastName: { type: "string" } },
    };
    const f = createFeaturevisor({ datafile: datafile({ person }), logLevel: "fatal" });
    const read: string[] = [];
    const refine = [
      {
        key: "notTheName",
        path: "lastName",
        check: async (lastName: string, { input }: { input: any }) => {
          read.push(input.firstName);
          return lastName !== input.firstName;
        },
      },
    ];
    const LastName = React.memo(function LastName(props: { field: any; value: string }) {
      useValidation(props.field, props.value, { debounce: 30 });
      return null;
    });
    let type: (firstName: string) => void = () => {};
    let renderLastName: (value: string) => void = () => {};
    function Form() {
      const [firstName, setFirstName] = React.useState("Ada");
      const [lastName, setLastName] = React.useState("Lovelace");
      type = setFirstName;
      renderLastName = setLastName;
      const view = useSchema("person", { refine }).withInput({ firstName, lastName });
      return (
        <>
          <LastName field={view.field("lastName")} value={lastName} />
          <Gate value={firstName} />
        </>
      );
    }
    mount(
      <FeaturevisorProvider instance={f}>
        <React.Suspense fallback="loading">
          <Form />
        </React.Suspense>
      </FeaturevisorProvider>,
    );
    await wait(50);
    expect(read).toEqual(["Ada"]);

    // The last name changes, and while its pause runs, a transition renders another first name.
    renderLastName("Byron");
    await wait(5);
    hold("Grace");
    React.startTransition(() => type("Grace"));
    await wait(60);
    expect(read).toEqual(["Ada", "Ada"]);
    letGo();
    await wait(30);
  });
});

describe("StrictMode and older React", () => {
  const longer = datafile(
    {
      signUp: {
        ...signUp,
        hash: "s2",
        properties: { ...signUp.properties, username: { type: "string", minLength: 5 } },
      },
      coupon,
    },
    "2",
  );

  test("useSchema and useValidation work in StrictMode, asking a check once per value", async () => {
    const f = sdk();
    const asked: string[] = [];
    let latest: any;
    function UsernameField(props: { name: string }) {
      const handle = useSchema("signUp", {
        refine: [
          {
            key: "usernameFree",
            path: "username",
            check: async (username: string) => {
              asked.push(username);
              return username !== "taken";
            },
          },
        ],
      });
      latest = useValidation(handle.field("username"), props.name);
      return <span data-testid="minLength">{handle.field("username").constraints.minLength}</span>;
    }
    const tree = (name: string) => (
      <React.StrictMode>
        <FeaturevisorProvider instance={f}>
          <UsernameField name={name} />
        </FeaturevisorProvider>
      </React.StrictMode>
    );
    const view = render(tree("user-1"));
    await act(() => wait(10));
    expect(latest).toEqual({ value: "user-1", validating: false });

    view.rerender(tree("taken"));
    await act(() => wait(10));
    expect(latest.issues[0].params).toEqual({ refine: "usernameFree" });
    view.rerender(tree("user-1"));
    await act(() => wait(10));
    expect(latest).toEqual({ value: "user-1", validating: false });
    expect(asked).toEqual(["user-1", "taken"]);

    // A datafile that changes the schema renders it again, and its rules apply at once.
    expect(view.getByTestId("minLength").textContent).toBe("3");
    act(() => void f.setDatafile(longer));
    expect(view.getByTestId("minLength").textContent).toBe("5");
    view.rerender(tree("fahd"));
    expect(latest.issues[0].code).toBe("minLength");
  });

  test("renders again when the schema changes without useSyncExternalStore, as React 16.8 and 17 do", () => {
    jest.isolateModules(() => {
      // The same React that react-dom renders with, without useSyncExternalStore.
      jest.doMock("react", () => ({ ...React, useSyncExternalStore: undefined }));
      const hooks = require("./index") as typeof import("./index");
      const { FeaturevisorProvider: Provider } =
        require("@featurevisor/react") as typeof import("@featurevisor/react");
      const f = sdk();
      let latest: any;
      function UsernameField(props: { name: string }) {
        const handle = hooks.useSchema("signUp");
        latest = hooks.useValidation(handle, { username: props.name });
        return <span data-testid="old">{handle.field("username").constraints.minLength}</span>;
      }
      const tree = (name: string) => (
        <React.StrictMode>
          <Provider instance={f}>
            <UsernameField name={name} />
          </Provider>
        </React.StrictMode>
      );
      const view = render(tree("fahd"));
      expect(view.getByTestId("old").textContent).toBe("3");
      expect(latest).toEqual({ value: { username: "fahd" }, validating: false });

      act(() => void f.setDatafile(longer));
      expect(view.getByTestId("old").textContent).toBe("5");
      expect(latest.issues[0].code).toBe("minLength");
      view.unmount();
    });
  });
});

describe("types", () => {
  type IsAny<T> = 0 extends 1 & T ? true : false;
  type IsExact<TActual, TExpected> =
    IsAny<TActual> extends true
      ? IsAny<TExpected>
      : [TActual] extends [TExpected]
        ? [TExpected] extends [TActual]
          ? true
          : false
        : false;
  function expectExactType<T extends true>(value: T): void {
    expect(value).toBe(true);
  }
  type SignUp = { username: string; country?: "GB" | "NL" };

  test("a handle typed by hand takes an asynchronous check, and inferred handles stay as they were", () => {
    function Form() {
      const typed = useSchema<SignUp>("signUp", {
        refine: [{ key: "free", path: "username", check: async (name) => name.length > 2 }],
      });
      expectExactType<IsExact<typeof typed, SchemaHandle<SignUp, true>>>(true);
      const quick = useSchema<SignUp>("signUp", {
        refine: [{ key: "long", path: "username", check: (name) => name.length > 2 }],
      });
      expectExactType<IsExact<typeof quick, SchemaHandle<SignUp>>>(true);
      const described = useSchema<SignUp, { annotations: { hint?: string } }>("signUp");
      expectExactType<
        IsExact<typeof described, SchemaHandle<SignUp, false, { annotations: { hint?: string } }>>
      >(true);
      useSchema<SignUp>("signUp", {
        // @ts-expect-error a path the schema lacks
        refine: [{ key: "typo", path: "usernme", check: async () => true }],
      });

      const inferred = useSchema("signUp", {
        refine: [{ key: "free", path: "username", check: async (name) => name.length > 2 }],
      });
      expectExactType<IsExact<typeof inferred, SchemaHandle<unknown, true>>>(true);
      const plain = useSchema("signUp");
      expectExactType<IsExact<typeof plain, SchemaHandle>>(true);
      const looking = useSchema("signUp", {
        optionSources: [{ key: "countries", path: "country", lookup: () => true }],
      });
      expectExactType<IsExact<typeof looking, SchemaHandle<unknown, true>>>(true);
      // A check can fail with params, at once or later, and one handle can hold both kinds.
      const withParams = useSchema<SignUp>("signUp", {
        refine: [
          {
            key: "free",
            path: "username",
            check: async (name) => (name === "taken" ? { params: { name } } : true),
          },
        ],
      });
      expectExactType<IsExact<typeof withParams, SchemaHandle<SignUp, true>>>(true);
      const quickParams = useSchema<SignUp>("signUp", {
        refine: [
          { key: "long", path: "username", check: (name) => name.length > 2 || { params: {} } },
        ],
      });
      expectExactType<IsExact<typeof quickParams, SchemaHandle<SignUp>>>(true);
      const mixed = useSchema<SignUp>("signUp", {
        refine: [
          { key: "long", path: "username", check: (name) => name.length > 2 },
          { key: "free", path: "username", check: async (name) => name !== "taken" },
        ],
      });
      expectExactType<IsExact<typeof mixed, SchemaHandle<SignUp, true>>>(true);
      void [typed, quick, described, inferred, plain, looking, withParams, quickParams, mixed];
      return null;
    }
    render(
      <FeaturevisorProvider instance={sdk()}>
        <Form />
      </FeaturevisorProvider>,
    );
  });
});

describe("fields that do not apply, and inputs left empty", () => {
  test("a form renders what applies, and sends it without what is hidden or empty", () => {
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {},
        schemas: {
          signUp: {
            hash: "s1",
            type: "object",
            properties: {
              kind: { type: "string", enum: ["personal", "business"] },
              company: { type: "string", excluded: true, trim: true, blank: "absent" },
              seats: { type: "integer", minimum: 1, blank: "absent" },
            },
            required: ["kind", "company"],
            mutations: [
              {
                key: "business",
                conditions: [{ input: "kind", operator: "equals", value: "business" }],
                operations: [
                  { op: "set", path: ["properties", "company", "excluded"], value: false },
                ],
              },
            ],
          },
        },
      } as never,
    });
    let form: any;
    const SignUp = ({ values }: { values: object }) => {
      const signUp = useSchema("signUp") as any;
      const view = signUp.withInput(values);
      const live = useValidation(signUp, values);
      form = { view, live, result: signUp["~standard"].validate(values), plain: signUp };
      return view.fields
        .filter((field: any) => !field.excluded)
        .map((field: any) => <i key={field.name}>{field.name}</i>);
    };
    const at = (values: object) => (
      <FeaturevisorProvider instance={f}>
        <SignUp values={values} />
      </FeaturevisorProvider>
    );

    // What React Hook Form holds for a number left empty, and a company typed before switching back.
    const { container, rerender } = render(at({ kind: "personal", company: "Acme", seats: NaN }));
    expect(container.textContent).toBe("kindseats");
    // What a resolver hands to the form's submit, without a line of its own.
    expect(form.result).toEqual({ value: { kind: "personal" } });
    expect(form.live).toEqual({ value: { kind: "personal" }, validating: false });
    expect(form.view.payload).toEqual({ kind: "personal" });
    expect(form.view.field("company").excluded).toBe(true);
    expect(form.plain.payload).toBeUndefined();

    rerender(at({ kind: "business", company: " Acme ", seats: 2 }));
    expect(container.textContent).toBe("companykindseats");
    expect(form.view.payload).toEqual({ kind: "business", company: "Acme", seats: 2 });
  });
});

describe("keywords that read the context", () => {
  test("a form shows a limit that arrives in the context, and renders for no other schema", () => {
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {},
        schemas: {
          checkout: {
            hash: "c1",
            type: "object",
            properties: { deposit: { type: "integer", maximum: { attribute: "depositLimit" } } },
          },
          coupon: { hash: "c2", type: "string", minLength: 8 },
        },
      } as never,
    });
    const renders = { checkout: 0, coupon: 0 };
    let max: number | undefined;
    const Checkout = () => {
      renders.checkout++;
      max = useSchema("checkout").constraints.deposit.max;
      return null;
    };
    const Coupon = () => {
      renders.coupon++;
      void useSchema("coupon").constraints;
      return null;
    };
    render(
      <FeaturevisorProvider instance={f}>
        <Checkout />
        <Coupon />
      </FeaturevisorProvider>,
    );
    expect(max).toBeUndefined();

    act(() => f.setContext({ depositLimit: 500 }));
    expect(max).toBe(500);
    expect(renders).toEqual({ checkout: 2, coupon: 1 });
  });

  test("a form follows the context its mutations and issues read, and no other schema's does", () => {
    const when = (conditions: unknown) => ({
      type: "object",
      properties: { deposit: { type: "integer" } },
      mutations: [
        {
          key: "m",
          conditions,
          operations: [{ op: "set", path: ["properties", "deposit", "maximum"], value: 5 }],
        },
      ],
    });
    const paid = { attribute: "plan", operator: "equals", value: "paid" };
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: { paid: { conditions: [paid] } },
        features: {},
        schemas: {
          attribute: { hash: "1", ...when([paid]) },
          segment: { hash: "2", ...when(JSON.stringify({ and: ["paid"] })) },
          nested: { hash: "3", type: "object", properties: { terms: { schema: "attribute" } } },
          issue: {
            hash: "4",
            type: "object",
            properties: { deposit: { type: "integer" } },
            issues: [
              {
                key: "i",
                conditions: [
                  { input: "deposit", operator: "greaterThan", valueFrom: { attribute: "limit" } },
                ],
                message: "No",
              },
            ],
          },
          input: {
            hash: "5",
            ...when([{ input: "deposit", operator: "equals", valueFrom: { input: "other" } }, "*"]),
          },
        },
      } as never,
    });
    const renders: Record<string, number> = {};
    let max: unknown;
    const Form = ({ name }: { name: string }) => {
      renders[name] = (renders[name] || 0) + 1;
      const view = (useSchema(name) as any).withInput({});
      if (name === "segment") max = view.field("deposit").constraints.max;
      return null;
    };
    render(
      <FeaturevisorProvider instance={f}>
        {["attribute", "segment", "nested", "issue", "input"].map((name) => (
          <Form key={name} name={name} />
        ))}
      </FeaturevisorProvider>,
    );
    expect(max).toBeUndefined();

    act(() => f.setContext({ plan: "paid" }));
    expect(max).toBe(5);
    // `issue` reads `limit`, not `plan`.
    expect(renders).toEqual({ attribute: 2, segment: 2, nested: 2, issue: 1, input: 1 });

    act(() => f.setContext({ limit: 3 }));
    expect(renders).toEqual({ attribute: 2, segment: 2, nested: 2, issue: 2, input: 1 });
  });

  test("`version` changes when the same values could validate otherwise, so a form can validate again", () => {
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {},
        schemas: {
          transfer: {
            hash: "t1",
            type: "object",
            properties: {
              amount: { type: "integer", maximum: { attribute: "limit", ifMissing: "skip" } },
            },
          },
          coupon: { hash: "c1", type: "string" },
        },
      } as never,
    });
    const shown: (string | undefined)[] = [];
    const values = { amount: 900 };
    const Transfer = () => {
      const transfer = useSchema("transfer") as any;
      const coupon = useSchema("coupon") as any;
      const [message, setMessage] = React.useState<string>();
      // As a form that has been submitted once would.
      React.useEffect(() => {
        setMessage(transfer.validate(values).issues?.[0].code);
      }, [transfer.version]);
      shown.push(message);
      return <i>{coupon.version}</i>;
    };
    const at = (limit?: number) => (
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={limit === undefined ? {} : { limit }}>
          <Transfer />
        </FeaturevisorScope>
      </FeaturevisorProvider>
    );
    const { container, rerender } = render(at());
    const coupon = container.textContent;
    expect(shown.pop()).toBeUndefined();

    act(() => f.setContext({ limit: 500 }));
    expect(shown.pop()).toBe("maximum");
    rerender(at(1000));
    expect(shown.pop()).toBeUndefined();
    act(() => f.setContext({ limit: 5 }));
    expect(shown.pop()).toBeUndefined();
    // Its rules read nothing, so neither the context nor the scope changes it.
    expect(container.textContent).toBe(coupon);
  });

  test("a hook's version holds no context in clear, and its handle follows only what the rules read", () => {
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {},
        schemas: {
          transfer: {
            hash: "t1",
            type: "object",
            properties: { amount: { type: "integer", maximum: { attribute: "limit" } } },
          },
        },
      } as never,
    });
    const seen: any[] = [];
    const Transfer = () => {
      seen.push(useSchema("transfer"));
      return null;
    };
    const at = (context: Record<string, string | number>) => (
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={context}>
          <Transfer />
        </FeaturevisorScope>
      </FeaturevisorProvider>
    );
    const { rerender } = render(at({ limit: 500, email: "ada@example.com" }));
    const first = seen[seen.length - 1];
    const version = first.version;
    expect(version).not.toContain("ada@example.com");
    expect(version).not.toContain("500");

    // A key the rules do not read keeps the handle, and one they read gives a new one.
    rerender(at({ limit: 500, email: "grace@example.com" }));
    expect(seen[seen.length - 1]).toBe(first);
    rerender(at({ limit: 300, email: "grace@example.com" }));
    expect(seen[seen.length - 1]).not.toBe(first);
    expect(seen[seen.length - 1].version).not.toBe(version);
    expect(seen[seen.length - 1].field("amount").constraints.max).toBe(300);
  });

  test("a limit shown reads the scope's context, as validating does, in a view and outside one", () => {
    const f = createFeaturevisor({
      datafile: {
        schemaVersion: "4",
        revision: "1",
        segments: {},
        features: {},
        schemas: {
          checkout: {
            hash: "c1",
            type: "object",
            properties: { deposit: { type: "integer", maximum: { attribute: "depositLimit" } } },
          },
        },
      } as never,
      context: { depositLimit: 100 },
    });
    let seen: unknown[] = [];
    const Checkout = () => {
      const checkout = useSchema("checkout") as any;
      const max = (handle: any) => handle.constraints.max;
      seen = [
        max(checkout.field("deposit")),
        max(checkout.fields[0]),
        max(checkout.withInput({}).field("deposit")),
        checkout.isValid({ deposit: 400 }),
      ];
      return null;
    };
    const at = (depositLimit: number) => (
      <FeaturevisorProvider instance={f}>
        <FeaturevisorScope context={{ depositLimit }}>
          <Checkout />
        </FeaturevisorScope>
      </FeaturevisorProvider>
    );
    const { rerender } = render(at(500));
    expect(seen).toEqual([500, 500, 500, true]);

    rerender(at(300));
    expect(seen).toEqual([300, 300, 300, false]);
  });
});

describe("peer dependencies", () => {
  const manifest = require("../package.json");

  test("the range on @featurevisor/sdk names the release the SDK check asks for", () => {
    const { FIRST_SDK_RELEASE } = require("@featurevisor/schemas/internal");

    expect(manifest.peerDependencies["@featurevisor/sdk"]).toBe(`^${FIRST_SDK_RELEASE}`);
  });

  // Another copy of the schemas package could not read the handles of the application's.
  test("the schemas package is the application's own, never a dependency", () => {
    expect(manifest.dependencies["@featurevisor/schemas"]).toBeUndefined();
    expect(manifest.peerDependencies["@featurevisor/schemas"]).toMatch(/^\^4\./);
  });
});

describe("what an application changes, and what a kept answer cannot tell apart", () => {
  const passwords: DatafileSchema = {
    hash: "p1",
    type: "object",
    properties: { password: { type: "string" }, confirm: { type: "string" } },
  };
  const upload: DatafileSchema = {
    hash: "u1",
    type: "object",
    properties: { avatar: {}, name: { type: "string" } },
  };

  function forms(content = datafile({ signUp, passwords, upload })) {
    return createFeaturevisor({ datafile: content, logLevel: "fatal" });
  }

  function mountHandle(key: string, options: any) {
    const found: { handle?: any } = {};
    function Form() {
      found.handle = useSchema(key, options);
      return null;
    }
    render(
      <React.StrictMode>
        <FeaturevisorProvider instance={forms()}>
          <Form />
        </FeaturevisorProvider>
      </React.StrictMode>,
    );
    return () => found.handle;
  }

  const codes = (result: any) => (result.issues || []).map((issue: any) => issue.code);
  const matches = {
    key: "matches",
    path: "confirm",
    check: (confirm: string, { input }: { input: any }) => confirm === input.password,
  };

  test("React Hook Form's live values, changed in place, are asked about again", async () => {
    const handle = mountHandle("passwords", { refine: [matches] });
    // React Hook Form hands its resolver its own values, and changes them as people type.
    const values = { password: "abc", confirm: "abc" };
    const resolve = async () => codes(await handle()["~standard"].validate(values));

    expect(await resolve()).toEqual([]);
    values.password = "zzz";
    expect(await resolve()).toEqual(["refine"]);
    // Twice without waiting in between, too.
    values.password = "abc";
    expect(codes(handle().validate(values))).toEqual([]);
    values.password = "zzz";
    expect(codes(handle().validate(values))).toEqual(["refine"]);
  });

  test("an input changed while a check waits keeps no answer for either", async () => {
    const answers: Array<() => void> = [];
    let asked = 0;
    const handle = mountHandle("passwords", {
      refine: [
        {
          key: "later",
          path: "confirm",
          // Reads the input after waiting, so it judges what is there by then.
          check: async (confirm: string, info: { input: any }) => {
            asked++;
            await new Promise<void>((done) => answers.push(done));
            return confirm === info.input.password;
          },
        },
      ],
    });
    const values = { password: "abc", confirm: "abc" };
    const first = handle().validate(values);
    values.password = "zzz";
    answers.shift()!();
    expect(codes(await first)).toEqual(["refine"]);

    values.password = "abc";
    const second = handle().validate(values);
    expect(asked).toBe(2);
    answers.shift()!();
    expect(codes(await second)).toEqual([]);
  });

  test("another file is asked about, and the same file is not", async () => {
    const asked: string[] = [];
    const handle = mountHandle("upload", {
      refine: [
        {
          key: "small",
          path: "avatar",
          check: async (file: File) => {
            asked.push(file.name);
            return file.name !== "big.png";
          },
        },
      ],
    });
    const ok = new File(["a"], "ok.png");
    expect(codes(await handle().validate({ avatar: ok }))).toEqual([]);
    expect(codes(await handle().validate({ avatar: ok }))).toEqual([]);
    const big = new File(["bbbb"], "big.png");
    expect(codes(await handle().validate({ avatar: big }))).toEqual(["refine"]);
    expect(asked).toEqual(["ok.png", "big.png"]);
  });

  test("a Set and a date are keyed by what they are, at any depth", () => {
    let asked = 0;
    const handle = mountHandle("upload", {
      refine: [
        {
          key: "any",
          path: "name",
          // Reads the input, which holds what the rules refuse at another field.
          check: (_: string, info: { input: unknown }) => {
            asked++;
            return info.input !== null;
          },
        },
      ],
    });
    const validate = (avatar: unknown) => void handle().validate({ name: "a", avatar });

    validate({ tags: new Set(["a"]) });
    validate({ tags: new Set(["b"]) });
    expect(asked).toBe(2);
    // The same instant is the same date, however often it is made, and no text.
    validate([new Date(0)]);
    validate([new Date(0)]);
    expect(asked).toBe(3);
    validate(["1970-01-01T00:00:00.000Z"]);
    expect(asked).toBe(4);
  });

  test("a message function written inline renders nothing again, and words with the newest", async () => {
    let renders = 0;
    let handle: any;
    let setName: (name: string) => void = () => {};
    function Form() {
      renders++;
      const [name, setter] = React.useState("first");
      setName = setter;
      handle = useSchema("signUp", {
        messages: { username: { minLength: () => `${name}: too short` } },
      });
      return null;
    }
    render(
      <FeaturevisorProvider instance={forms()}>
        <Form />
      </FeaturevisorProvider>,
    );
    act(() => setName("second"));
    await act(() => wait(5));

    expect(renders).toBe(2);
    expect(handle.validate({ username: "a" }).issues[0].message).toBe("second: too short");
  });

  test("a form moved to another instance asks that one", async () => {
    const asked: string[] = [];
    const options = (account: string) => ({
      refine: [
        {
          key: "free",
          path: "username",
          check: async () => (asked.push(account), account === "a"),
        },
      ],
      optionSources: [{ key: "cities", path: "city", search: async () => [`from ${account}`] }],
    });
    const first = forms();
    const second = forms();
    let shown: unknown;
    function Form({ account }: { account: string }) {
      const handle = useSchema("signUp", options(account));
      const name = useValidation(handle.field("username"), "adalace");
      const cities = useSearch(handle.field("city"), "Am");
      shown = [codes(name), cities.options.map((option) => option.value)];
      return null;
    }
    const page = (account: string) => (
      <React.StrictMode>
        <FeaturevisorProvider instance={account === "a" ? first : second}>
          <Form account={account} />
        </FeaturevisorProvider>
      </React.StrictMode>
    );
    const view = render(page("a"));
    await act(() => wait(10));
    expect(shown).toEqual([[], ["from a"]]);

    view.rerender(page("b"));
    await act(() => wait(10));
    expect(asked).toEqual(["a", "b"]);
    expect(shown).toEqual([["refine"], ["from b"]]);
  });

  function mountConfirm(
    check: (confirm: string, info: { input: any }) => Promise<boolean>,
    memoized = false,
  ) {
    const options = { refine: [{ key: "matches", path: "confirm", check }] };
    let type: (password: string) => void = () => {};
    const seen: { latest?: any } = {};
    const Confirm = ({ field }: { field: any }) => {
      seen.latest = useValidation(field, "abc");
      return null;
    };
    const Field = memoized ? React.memo(Confirm) : Confirm;
    function Form() {
      const [password, setter] = React.useState("abc");
      type = setter;
      const view = useSchema("passwords", options).withInput({ password, confirm: "abc" });
      return <Field field={view.field("confirm")} />;
    }
    render(
      <FeaturevisorProvider instance={forms()}>
        <Form />
      </FeaturevisorProvider>,
    );
    return {
      type: (password: string) => act(() => type(password)),
      shown: () => [codes(seen.latest), seen.latest.validating],
    };
  }

  test.each([
    ["before it waits", false, false],
    ["after it has waited", true, false],
    ["before it waits, in a memoized field", false, true],
    ["after it has waited, in a memoized field", true, true],
  ])("useValidation follows the input a check reads %s, without reads", async (_, waits, memo) => {
    let asked = 0;
    const form = mountConfirm(async (confirm, info) => {
      asked++;
      if (waits) await wait(1);
      return confirm === info.input.password;
    }, memo);
    await act(() => wait(15));
    expect([...form.shown(), asked]).toEqual([[], false, 1]);

    form.type("zzz");
    await act(() => wait(15));
    expect([...form.shown(), asked]).toEqual([["refine"], false, 2]);
    // An input seen before is answered from what was kept.
    form.type("abc");
    await act(() => wait(15));
    expect([...form.shown(), asked]).toEqual([[], false, 2]);
  });

  test("useValidation asks again for an input changed before the first answer", async () => {
    const answers: Array<() => void> = [];
    const form = mountConfirm(async (confirm, { input }) => {
      const same = confirm === input.password;
      await new Promise<void>((done) => answers.push(done));
      return same;
    });
    await act(() => wait(5));
    form.type("zzz");
    await act(() => wait(5));
    await act(async () => void answers.shift()!());
    await act(() => wait(5));
    await act(async () => answers.splice(0).forEach((done) => done()));
    await act(() => wait(5));

    expect(form.shown()).toEqual([["refine"], false]);
  });

  test("useValidation refuses a key, which would skip the form's own checks", () => {
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    function Form() {
      useValidation("signUp" as never, {});
      return null;
    }
    expect(() =>
      render(
        <FeaturevisorProvider instance={forms()}>
          <Form />
        </FeaturevisorProvider>,
      ),
    ).toThrow("useValidation takes a handle");
    error.mockRestore();
  });

  test("a typed handle's constraints and options take its field paths alone", () => {
    type Account = {
      city: "a" | "b";
      address: { line: string };
      rows: Array<{ size: "s" | "m" }>;
      labels: Record<string, string>;
      "member.joined"?: string;
    };
    function Form() {
      const { constraints, options } = useSchema<Account>("signUp");
      void [
        constraints.city,
        constraints["address.line"],
        constraints["rows.0.size"],
        constraints["rows[].size"],
        constraints["labels.team"],
        constraints["labels.*"],
        constraints['["member.joined"]'],
        options.city?.[0].value,
      ];
      // @ts-expect-error a key the schema lacks
      void constraints.citty;
      // @ts-expect-error a nested key the schema lacks, asked of the keys, as the repository is not strict
      const path: keyof typeof constraints = "address.lines";
      // @ts-expect-error a key the schema lacks
      void options.citty;
      const size: "s" | "m" | undefined = options["rows.0.size"]?.[0].value;
      // @ts-expect-error an option keeps its field's type
      const wrong: number | undefined = options.city?.[0].value;
      const open = useSchema<Record<string, string>>("signUp");
      const untyped = useSchema("signUp");
      void [path, size, wrong, open.constraints.anything, untyped.constraints.anything];
      return null;
    }
    render(
      <FeaturevisorProvider instance={forms()}>
        <Form />
      </FeaturevisorProvider>,
    );
  });
});
