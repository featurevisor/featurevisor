import * as React from "react";
import { act, render } from "@testing-library/react";
import { createFeaturevisor } from "@featurevisor/sdk";
import { FeaturevisorProvider, FeaturevisorScope } from "@featurevisor/react";
import type { DatafileContent, DatafileSchema } from "@featurevisor/types";

import { createSchemas, SchemaError } from "./index";
import { SchemasProvider, useSchema, useSchemas, useSearch, useValidation } from "./react";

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

function wait(ms: number) {
  return new Promise((done) => setTimeout(done, ms));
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

    const older = handle.validate({ username: "fah" });
    const newer = handle.validate({ username: "fahad" });
    answers.get("fahad")!(false);
    answers.get("fah")!(true);

    const [olderResult, newerResult] = await Promise.all([older, newer]);
    expect(newerResult.issues[0].params).toEqual({ refine: "usernameFree" });
    // The older validation settles with the newer one's result.
    expect(olderResult).toBe(newerResult);

    await handle.validate({ username: "fahad" });
    expect(asked).toEqual(["fah", "fahad"]);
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

describe("the hook's handle", () => {
  test("has kind, option, parse and subscribe, and parses with the scope's context", async () => {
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

    expect(handle.kind).toBe("text");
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
    expect(signUpHandle.at("country").option("NL")).toEqual({ value: "NL" });

    const calls: string[] = [];
    const stop = signUpHandle.subscribe(() => calls.push("changed"));
    act(() => void f.setDatafile(datafile({ signUp: { ...signUp, hash: "s2" }, coupon }, "2")));
    stop();
    act(() => void f.setDatafile(datafile({ signUp: { ...signUp, hash: "s3" }, coupon }, "3")));
    expect(calls).toEqual(["changed"]);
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
    expect(handle.fields[1]).toBe(handle.at("name"));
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

  test("a validation that throws fails the older one waiting on it, which stops listening", async () => {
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
          message={(issue) => {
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

    const older = handle.validate({ username: "fahad" }, { signal: outer.signal });
    expect(() => handle.validate({ username: "fa" })).toThrow("translator broke");

    await expect(older).rejects.toThrow("translator broke");
    expect(removed).toEqual(["abort"]);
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
          {JSON.stringify([current.constraints.taxId, current.at("seats").constraints.max])}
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
    expect(handle.withInput({}).at("seats").validate(20).issues).toBeUndefined();
    const free = handle.withInput({}, { context: { plan: "free" } });
    expect(free.at("seats").constraints.max).toBe(5);
    expect(
      free
        .at("seats")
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
});

describe("useValidation", () => {
  test("validates while rendering, and again when the value changes", () => {
    const f = sdk();
    let setCode: (code: string) => void = () => {};
    let latest: any;
    function CouponField() {
      const [code, setter] = React.useState("x");
      setCode = setter;
      latest = useValidation("coupon", code);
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
      latest = useValidation(handle.at("username"), name, { debounce: 20 });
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

    act(() => setName("fahad"));
    await act(() => wait(40));
    expect(latest).toEqual({ value: "fahad", validating: false });
    expect(asked).toEqual(["taken", "fahad"]);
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
        .at("city");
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

    // A field the source reads searches again, and a query too short gives no choices.
    view.rerender(page("am", "de"));
    await act(() => wait(50));
    expect(calls).toEqual(["nl:am", "nl:ams", "nl:am", "de:am"]);
    expect(state()).toBe("[[],false]");
    view.rerender(page("a", "de"));
    expect(state()).toBe("[[],false]");
  });

  test("useSearch ends a failed search with its error and no choices, and a field without a source never searches", async () => {
    const f = profileSdk();
    const broken = { key: "cities", path: "city", search: () => Promise.reject(new Error("down")) };
    function City(props: { field: "city" | "country" }) {
      const handle = useSchema("profile", { optionSources: [broken] }).at(props.field);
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
        .at("city");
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

  test("useSearch takes an undefined query as an empty one", () => {
    const f = profileSdk();
    const cities = { key: "cities", path: "city", search: async () => ["Amsterdam"] };
    function City() {
      const field = useSchema("profile", { optionSources: [cities] }).at("city");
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
    expect(await handle.at("city").lookup("Amsterdam")).toEqual({
      value: "Amsterdam",
      title: "Amsterdam",
    });
    expect(await handle.validate({ city: "Amsterdam" })).toEqual({ value: { city: "Amsterdam" } });
    expect(calls).toEqual(["Atlantis", "Amsterdam"]);
  });
});
