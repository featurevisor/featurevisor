/**
 * The shop of `examples/example-forms`, whose components the website's Forms
 * tutorial has people copy, with servers that are slow, refuse and fail. The
 * tutorial's own check follows what the chapters print, and renders nothing.
 * The datafiles come from the example, built by this checkout's CLI.
 */
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as React from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createFeaturevisor } from "@featurevisor/sdk";
import { FeaturevisorProvider } from "@featurevisor/react";

import { SchemasProvider } from "./index";

const root = path.resolve(__dirname, "../../..");
const example = path.join(root, "examples/example-forms");
const shop = (file: string) => require(path.join(example, "shop/src", file));

const NOW = new Date("2026-12-20T12:00:00Z");
const context = {
  country: "nl",
  plan: "free",
  today: "2026-12-20",
  eighteenYearsAgo: "2008-12-20",
};
const record = { id: 7, displayName: "Ada", interests: ["books"] };

let datafile: any;
let project: string;

beforeAll(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), "featurevisor-forms-"));
  for (const each of ["featurevisor.config.js", "attributes", "features", "schemas", "segments"])
    fs.cpSync(path.join(example, each), path.join(project, each), { recursive: true });
  for (const each of ["targets", "variables"])
    fs.cpSync(path.join(example, each), path.join(project, each), { recursive: true });
  execFileSync("node", [path.join(root, "packages/cli/bin.js"), "build"], { cwd: project });
  const built = (name: string) =>
    JSON.parse(fs.readFileSync(path.join(project, "datafiles", name), "utf8"));
  datafile = built("featurevisor-web.json");
  // The application bundles the one it copies there before it starts.
  jest.doMock(
    path.join(example, "shop/src/datafiles/featurevisor-web-forms.json"),
    () => built("featurevisor-web-forms.json"),
    { virtual: true },
  );
}, 60_000);
afterAll(() => fs.rmSync(project, { recursive: true, force: true }));

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  localStorage.clear();
  global.fetch = jest.fn(async (url: string) =>
    /usernames/.test(url)
      ? { ok: true, status: 200, json: async () => ({ free: true }) }
      : { ok: false, status: 503 },
  ) as never;
  navigator.sendBeacon = () => true;
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

/**
 * Lets time pass, with everything that was waiting for it. React renders at the
 * end of an act, so what is due now lands first, as it does in a browser.
 */
const pass = async (milliseconds = 10) => {
  await act(() => jest.advanceTimersByTimeAsync(0));
  await act(() => jest.advanceTimersByTimeAsync(milliseconds));
};
/** Longer than the pause before a draft is kept. */
const PAUSE = 900;

const instance = () => createFeaturevisor({ datafile, context, logLevel: "fatal" });

function within(child: React.ReactNode, f = instance(), locale = "en-GB") {
  const { LocaleContext, t } = shop("i18n.js");
  const translate = (issue: any) =>
    t(locale, issue.message, {
      ...issue.params,
      title: issue.params.title && t(locale, issue.params.title),
    });
  return (
    <FeaturevisorProvider instance={f}>
      <LocaleContext.Provider value={locale}>
        <SchemasProvider messages={{ required: "errors.required" }} translate={translate}>
          {child}
        </SchemasProvider>
      </LocaleContext.Provider>
    </FeaturevisorProvider>
  );
}

/** What someone does on the page. */
function on(container: HTMLElement) {
  const input = (name: string) =>
    container.querySelector<HTMLInputElement>(`[name="${name}"]`) as HTMLInputElement;
  return {
    input,
    says: (text: string) => container.textContent!.includes(text),
    type: async (name: string, value: string) => {
      fireEvent.change(input(name), { target: { value } });
      await pass(0);
    },
    leave: async (name: string) => {
      fireEvent.blur(input(name));
      await pass(0);
    },
    submit: async (wait?: number) => {
      fireEvent.submit(container.querySelector("form")!);
      await pass(wait);
    },
  };
}

/** A server that answers when the test says so, in the order it was asked. */
function server() {
  const asked: Array<{ value: any; answer: (found?: unknown) => void; fail: () => void }> = [];
  const save = (value: unknown) =>
    new Promise((answer, reject) =>
      asked.push({ value, answer, fail: () => reject(new Error("down")) }),
    );
  return { asked, save };
}

describe("saving a field at a time", () => {
  const open = () => {
    const { ProfileSettings } = shop("components/ProfileSettings.jsx");
    const api = server();
    const { container } = render(within(<ProfileSettings record={record} save={api.save} />));
    return { ...api, ...on(container) };
  };

  test("a second save waits for the first, and starts from it", async () => {
    const { asked, type, leave, says } = open();
    await type("displayName", "Grace");
    await leave("displayName");
    await type("bio", "Hello");
    await leave("bio");
    expect(asked).toHaveLength(1);

    // Changed again since, so it is not what was saved.
    await type("displayName", "Grace H");
    asked[0].answer();
    await pass();
    expect(says("Saved")).toBe(false);
    expect(asked[1].value).toMatchObject({ displayName: "Grace", bio: "Hello" });
    asked[1].answer();
    await pass();
    expect(says("Saved")).toBe(true);
  });

  test("every edit of a save that failed is tried again, with what it says by then", async () => {
    const { asked, type, leave, says } = open();
    await type("displayName", "Grace");
    await leave("displayName");
    asked[0].fail();
    await pass();
    expect(says("Not saved. Try again")).toBe(true);
    await type("bio", "Hello");
    await leave("bio");
    asked[1].fail();
    await pass();

    // One waiting field is changed again, and another is wrong, which says so itself.
    await type("displayName", "G");
    await leave("displayName");
    expect(says("Display name must be at least 2 characters long.")).toBe(true);
    expect(asked[2].value).toMatchObject({ displayName: "Ada", bio: "Hello" });
    asked[2].fail();
    await pass();
    await type("displayName", "Grace H");
    await leave("displayName");
    expect(asked[3].value).toMatchObject({ displayName: "Grace H", bio: "Hello" });
    asked[3].answer();
    await pass();
    expect([says("Not saved"), says("Saved")]).toEqual([false, true]);
  });
});

describe("a draft", () => {
  const KEY = "draft:profile:7";
  const stored = () => JSON.parse(localStorage.getItem(KEY) || "null")?.values;
  const open = () => {
    const { EditProfile } = shop("components/EditProfile.jsx");
    const api = server();
    const onSave = (_id: number, value: unknown) => api.save(value);
    const { container } = render(within(<EditProfile record={record} onSave={onSave} />));
    return { ...api, ...on(container) };
  };
  const refused = [{ path: ["displayName"], message: "Taken", code: "nameTaken" }];
  /** What the form starts with when the page is opened again. */
  const reopened = () => {
    cleanup();
    return open().input("displayName").value;
  };

  test("is kept once typing pauses, and is gone when nothing differs", async () => {
    const { type } = open();
    await pass(PAUSE);
    expect(stored()).toBeUndefined();

    await type("displayName", "Gr");
    await pass(400);
    await type("displayName", "Grace");
    expect(stored()).toBeUndefined();
    await pass(PAUSE);
    expect(stored().displayName).toBe("Grace");
    expect(reopened()).toBe("Grace");

    const again = on(document.body);
    await again.type("displayName", "Ada");
    await pass(PAUSE);
    expect(stored()).toBeUndefined();
    expect(reopened()).toBe("Ada");
  });

  test.each([
    ["inside the pause", 0],
    ["after it", PAUSE],
  ])("survives a refused save, sent %s", async (_name, wait) => {
    const { asked, type, submit, says } = open();
    await type("displayName", "Grace");
    await pass(wait);
    await submit();
    asked[0].answer(refused);
    await pass(PAUSE);
    expect(says("Taken")).toBe(true);
    expect(stored().displayName).toBe("Grace");
    expect(reopened()).toBe("Grace");
  });

  test("goes with an accepted save, which nothing brings back", async () => {
    const { asked, type, submit } = open();
    await type("displayName", "Grace");
    await submit();
    asked[0].answer();
    await pass(PAUSE);
    expect(stored()).toBeUndefined();
  });

  test("goes even when the page moves on as the save is accepted", async () => {
    const { asked, type, submit } = open();
    await type("displayName", "Grace");
    await pass(PAUSE);
    await submit();
    cleanup();
    asked[0].answer();
    await pass(PAUSE);
    expect(stored()).toBeUndefined();
  });

  test("of what was typed while an accepted save was on its way stays", async () => {
    const { asked, type, submit } = open();
    await type("displayName", "Grace");
    await submit();
    await type("displayName", "Hopper");
    asked[0].answer();
    await pass(PAUSE);
    expect(stored().displayName).toBe("Hopper");
    expect(reopened()).toBe("Hopper");
  });

  test("that cannot be read, or was written for other rules, is ignored", async () => {
    localStorage.setItem(KEY, "{broken");
    expect(open().input("displayName").value).toBe("Ada");
    localStorage.setItem(KEY, JSON.stringify({ values: { displayName: "Old" }, hash: "older" }));
    expect(reopened()).toBe("Ada");
  });

  test("leaves out a password, and a list with one in its rows", () => {
    const { forDraft } = shop("drafts.js");
    const field = (name: string, input?: string, rows?: any[]) => ({
      path: name,
      annotations: { input },
      renderAs: rows ? "list" : "text",
      fields: [],
      field: (row: string | number) => ({
        fields: rows!.map((each) => ({ ...each, path: `${name}.${row}.${each.path}` })),
      }),
    });
    const view = {
      hash: "h1",
      payload: { name: "Ada", secret: "x", keys: [{ code: "x" }], tags: [{ code: "y" }] },
      fields: [
        field("name"),
        field("secret", "password"),
        field("keys", undefined, [field("code", "oneTimeCode")]),
        field("tags", undefined, [field("code")]),
      ],
    };
    expect(forDraft(view).payload).toEqual({ name: "Ada", tags: [{ code: "y" }] });
  });
});

describe("sending a form", () => {
  const open = () => {
    const { SchemaForm } = shop("components/SchemaForm.jsx");
    const api = server();
    const f = instance();
    const form = <SchemaForm schemaKey="profile" record={record} onSubmit={api.save} />;
    const { container, rerender } = render(within(form, f));
    const speak = async (locale: string) => {
      rerender(within(form, f, locale));
      await pass();
    };
    return { ...api, ...on(container), speak };
  };
  const taken = (name: string) => [
    { path: ["displayName"], message: `${name} is taken`, code: "nameTaken" },
  ];

  test("sends once, and drops an answer about a value that changed meanwhile", async () => {
    const { asked, type, submit, says } = open();
    await type("displayName", "Grace");
    await submit();
    await submit();
    expect(asked).toHaveLength(1);

    await type("displayName", "Hopper");
    asked[0].answer(taken("Grace"));
    await pass();
    expect(says("is taken")).toBe(false);

    await submit();
    asked[1].answer(taken("Hopper"));
    await pass();
    expect(says("Hopper is taken")).toBe(true);
    expect((document.activeElement as HTMLInputElement).name).toBe("displayName");
  });

  test("words its messages in another language, and keeps the server's", async () => {
    const { asked, type, submit, says, speak } = open();
    await type("displayName", "");
    await submit();
    expect(says("Display name is required")).toBe(true);
    await speak("nl-NL");
    expect(says("Display name is verplicht")).toBe(true);

    await type("displayName", "Grace");
    await submit();
    asked[0].answer(taken("Grace"));
    await pass();
    await speak("en-GB");
    expect(says("Grace is taken")).toBe(true);
  });
});

describe("the sign up in steps", () => {
  const fillIn = async ({ type, submit, input }: ReturnType<typeof on>) => {
    await type("email", "user-2@example.com");
    await type("username", "grace_h");
    await type("password", "correct horse");
    await type("confirmPassword", "correct horse");
    await submit(500);
    await type("displayName", "Grace");
    await type("birthDate", "1990-12-09");
    await type("accountType", "personal");
    await submit(500);
    fireEvent.click(input("acceptTerms"));
    await pass();
  };

  test("goes back to the step of a problem that a new datafile brings", async () => {
    const { SignUpWizard } = shop("components/SignUpWizard.jsx");
    const f = instance();
    const onSubmit = jest.fn();
    const page = on(render(within(<SignUpWizard onSubmit={onSubmit} />, f)).container);
    await fillIn(page);
    expect(page.says("Confirm")).toBe(true);

    const stricter = JSON.parse(JSON.stringify({ ...datafile, revision: "next" }));
    stricter.schemas.signUp.hash = "next";
    stricter.schemas.signUp.properties.username.minLength = 12;
    act(() => f.setDatafile(stricter, true));
    await page.submit(500);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(page.says("Step 1")).toBe(true);
    expect((document.activeElement as HTMLInputElement).name).toBe("username");
  });

  test("shows what was sent without the password", async () => {
    const { f } = shop("featurevisor.js");
    const { App } = shop("App.jsx");
    const { container } = render(
      <FeaturevisorProvider instance={f}>
        <App />
      </FeaturevisorProvider>,
    );
    const page = on(container);
    await fillIn(page);
    await page.submit(500);
    expect([page.says("Grace"), page.says("correct horse")]).toEqual([true, false]);
  });
});

describe("what the shop relies on", () => {
  const answer = (status: number, body?: unknown) => {
    global.fetch = (async () => ({
      ok: status < 300,
      status,
      json: async () => {
        if (body === undefined) throw new SyntaxError("Unexpected token");
        return body;
      },
    })) as never;
  };
  const field = { path: ["email"], message: "Taken" };

  test("takes only a 2xx for a success, and shows only issues it can read", async () => {
    const { send } = shop("send.js");
    const { clearIssues } = shop("rows.js");
    const failed = [{ path: [], message: "Something went wrong. Try again." }];

    answer(201, {});
    expect(await send("sign-up", {})).toBeUndefined();
    for (const issues of [[field], [{ path: [], message: "No" }], [{ ...field, path: ["a", 0] }]]) {
      answer(422, { issues });
      expect(await send("sign-up", {})).toEqual(issues);
    }
    for (const issues of [
      undefined,
      [],
      "No",
      [{}],
      [field, null],
      [{ path: "a", message: "b" }],
    ]) {
      answer(422, { issues });
      const found = await send("sign-up", {});
      expect(found).toEqual(failed);
      expect(clearIssues(found, ["email"])).toEqual(failed);
    }
    answer(422);
    expect(await send("sign-up", {})).toEqual(failed);
    answer(500);
    expect(await send("sign-up", {})).toEqual(failed);
    global.fetch = (() => Promise.reject(new TypeError("Failed to fetch"))) as never;
    expect(await send("sign-up", {})).toEqual(failed);
  });

  test("counts eighteen years in days, 29 February included", () => {
    const { eighteenYearsAgo, today } = shop("dates.js");
    expect(
      ["2024-02-28", "2024-02-29", "2024-03-01", today()].map((day) => eighteenYearsAgo(day)),
    ).toEqual(["2006-02-28", "2006-02-28", "2006-03-01", "2008-12-20"]);
    jest.setSystemTime(new Date("2026-12-20T23:59:59Z"));
    expect(today()).toBe("2026-12-20");
    jest.setSystemTime(new Date("2026-12-21T00:00:00Z"));
    expect(today()).toBe("2026-12-21");
  });

  test("keeps a list as it was saved while one of its rows holds a locked field", () => {
    const { checkRecord } = shop("records.js");
    const { createSchemas } = require("@featurevisor/schemas");
    const properties = {
      rows: {
        type: "array",
        items: {
          type: "object",
          properties: { code: { type: "string", annotations: { readOnly: true } } },
        },
      },
      note: { type: "string" },
    };
    const s = createSchemas(
      createFeaturevisor({
        logLevel: "fatal",
        datafile: {
          schemaVersion: "4",
          revision: "1",
          segments: {},
          features: {},
          schemas: { x: { hash: "h", type: "object", properties } },
        } as never,
      }),
    );
    expect(
      checkRecord(
        s.get("x"),
        { rows: [{ code: "B" }], note: "new" },
        { rows: [{ code: "A" }], note: "old" },
      ).value,
    ).toEqual({ rows: [{ code: "A" }], note: "new" });
  });
});
