import * as React from "react";
import { createFeaturevisor } from "@featurevisor/sdk";
import type { DatafileContent, DatafileSchema } from "@featurevisor/types";

import { createSchemas, formAction, initialFormState, type FormActionState } from "./index";

const invites: DatafileSchema = {
  hash: "i1",
  type: "object",
  properties: {
    email: { type: "string" },
    tags: { type: "array", items: { type: "string" } },
    invites: {
      type: "array",
      maxItems: 3,
      items: {
        type: "object",
        properties: { email: { type: "string" }, admin: { type: "boolean" } },
      },
    },
    grid: {
      type: "array",
      items: {
        type: "object",
        properties: {
          cells: {
            type: "array",
            items: { type: "object", properties: { x: { type: "string" } } },
          },
        },
      },
    },
  },
  required: ["email"],
};

const prefs: DatafileSchema = {
  hash: "p1",
  type: "object",
  properties: {
    name: { type: "string" },
    notifications: {
      type: "object",
      properties: { email: { type: "boolean" }, sms: { type: "boolean" } },
    },
    settings: {
      type: "object",
      properties: {
        privacy: { type: "object", properties: { public: { type: "boolean" } } },
        topics: { type: "array", items: { type: "string" } },
      },
      required: ["topics"],
    },
    address: { schema: "address" },
  },
  required: ["notifications"],
};

const address: DatafileSchema = {
  hash: "a1",
  type: "object",
  properties: { city: { type: "string" }, zip: { type: "string" } },
  required: ["city"],
};

// A person's manager is a person, so the schema references itself.
const person = {
  hash: "m1",
  type: "object",
  properties: {
    name: { type: "string" },
    active: { type: "boolean" },
    manager: { schema: "person" },
  },
} as DatafileSchema;

function setup() {
  const f = createFeaturevisor({
    datafile: {
      schemaVersion: "4",
      revision: "1",
      segments: {},
      features: {},
      variables: {},
      schemas: { invites, prefs, address, person },
    } as DatafileContent,
    logLevel: "fatal",
  });
  return createSchemas(f);
}

function read(key: string, data: string) {
  return setup().get(key).fromFormData(new URLSearchParams(data)) as Record<string, any>;
}

type IsExact<TActual, TExpected> = [TActual] extends [TExpected]
  ? [TExpected] extends [TActual]
    ? true
    : false
  : false;

function expectExactType<T extends true>(value: T): void {
  expect(value).toBe(true);
}

describe("indices in form data", () => {
  test("an index no smaller than the number of entries is left out, so one name never fills millions of rows", () => {
    expect(read("invites", "email=a&invites.5000000.email=x")).toEqual({ email: "a" });
    expect(read("invites", "tags.100000000=x")).toEqual({});
    expect(read("invites", "invites.2.email=x&email=a")).toEqual({ email: "a" });
    // A row below it keeps its index, as rows do.
    expect(read("invites", "email=a&invites.1.email=x")).toEqual({
      email: "a",
      invites: [{ admin: false }, { email: "x", admin: false }],
    });
    // An empty input's row too.
    expect(read("invites", "email=a&invites.3.email=&invites.4.email=")).toEqual({ email: "a" });
  });

  test("the lists together leave no more gaps than there are entries", () => {
    // Each index is below the 50 entries, but each row's cells would leave 49 gaps.
    const entries = Array.from({ length: 50 }, (_, row) => `grid.${row}.cells.49.x=1`);
    const value = read("invites", entries.join("&"));
    expect(value.grid.length).toBe(1);
    expect(value.grid[0].cells.length).toBe(50);
    expect(value.grid[0].cells[49]).toEqual({ x: "1" });

    // A form's rows, in any order, leave none.
    expect(
      read("invites", "grid.1.cells.0.x=c&grid.0.cells.1.x=b&grid.0.cells.0.x=a").grid,
    ).toEqual([{ cells: [{ x: "a" }, { x: "b" }] }, { cells: [{ x: "c" }] }]);
    expect(
      read("invites", "email=a&invites.2.email=c&invites.0.email=a&invites.1.email=b").invites,
    ).toEqual([
      { email: "a", admin: false },
      { email: "b", admin: false },
      { email: "c", admin: false },
    ]);
  });

  test("formAction validates a request with a far index as if the name were not sent", async () => {
    const s = setup();
    const saved: unknown[] = [];
    const action = formAction(s.get("invites"), (value) => void saved.push(value));

    const state = await action(
      initialFormState,
      new URLSearchParams("email=a&invites.2000000.email=x&tags.100000000=x"),
    );

    expect(state.ok).toBe(true);
    expect(saved).toEqual([{ email: "a" }]);
  });
});

describe("checkboxes in form data", () => {
  test("a required object made only of checkboxes reads as unchecked when nothing under it is sent", () => {
    const s = setup();
    const value = s.get("prefs").fromFormData(new URLSearchParams("name=Ada"));

    expect(value).toEqual({
      name: "Ada",
      notifications: { email: false, sms: false },
      // At every depth, with a required list as [], while an optional object that needs a
      // text field, such as an address with a required city, stays absent.
      settings: { privacy: { public: false }, topics: [] },
    });
    expect(s.get("prefs").validate(value)).toEqual({ value });

    expect(read("prefs", "notifications.sms=on").notifications).toEqual({
      email: false,
      sms: true,
    });
  });

  test("a schema that references itself is not filled in below itself, in a view too", () => {
    const s = setup();
    const handle = s.get("person");

    expect(handle.fromFormData(new URLSearchParams("name=Ada"))).toEqual({
      name: "Ada",
      active: false,
    });
    expect(handle.withInput({}).fromFormData(new URLSearchParams("name=Ada"))).toEqual({
      name: "Ada",
      active: false,
    });
    const managed = { name: "Ada", active: false, manager: { name: "Grace", active: false } };
    const data = new URLSearchParams("name=Ada&manager.name=Grace");
    expect(handle.fromFormData(data)).toEqual(managed);
    expect(handle.withInput({}).fromFormData(data)).toEqual(managed);
  });
});

describe("formAction calls", () => {
  test("it takes the form data alone, as a form's action passes it, or after the previous state", async () => {
    const s = setup();
    const seen: unknown[] = [];
    const action = formAction(s.get("prefs"), (value, { previousState }) => {
      seen.push(previousState);
      return { saved: (value as { name?: string }).name };
    });
    const data = new FormData();
    data.append("name", "Ada");
    const passed = { ok: true, errors: { formErrors: [], fieldErrors: {} }, saved: "Ada" };

    // It answers as ever, though a form's action ignores the answer.
    expect(await action(data)).toEqual(passed);
    expect(seen[0]).toBe(initialFormState);
    expect(await action(new URLSearchParams("name=Grace"))).toEqual({ ...passed, saved: "Grace" });

    const previous = await action(initialFormState, data);
    expect(previous).toEqual(passed);
    expect(await action(previous, data)).toEqual(passed);
    expect(seen[3]).toBe(previous);

    // It types as a form's action, and useActionState infers its state from the call after one.
    const asFormAction: (formData: FormData) => void | Promise<void> = action;
    expectExactType<
      IsExact<
        Parameters<typeof action>,
        [FormActionState<{ saved: string | undefined }>, FormData | URLSearchParams]
      >
    >(true);
    void asFormAction;
    // Type checked only, since a hook runs in a component.
    const inComponent = () => {
      const [state, dispatch] = React.useActionState(action, initialFormState);
      expectExactType<IsExact<Parameters<typeof dispatch>, [FormData | URLSearchParams]>>(true);
      return [state.ok, dispatch];
    };
    void inComponent;
  });
});
