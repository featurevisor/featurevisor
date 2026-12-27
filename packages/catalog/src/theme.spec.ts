import { getThemePreference, setThemePreference } from "./theme";

describe("changing the theme", () => {
  const globals = globalThis as unknown as Record<string, unknown>;
  let dataset: Record<string, string>;
  let stored: Record<string, string>;

  beforeEach(() => {
    dataset = { theme: "dark" };
    stored = {};
    globals.window = {
      localStorage: {
        getItem: (key: string) => stored[key] ?? null,
        setItem: (key: string, value: string) => (stored[key] = value),
      },
    };
    globals.document = { documentElement: { dataset } };
    globals.getComputedStyle = () => ({ color: "" });
  });

  afterEach(() => {
    for (const name of ["window", "document", "getComputedStyle"]) delete globals[name];
  });

  it("is dark until the reader chooses, and remembers what they chose", () => {
    expect(getThemePreference()).toBe("dark");
    setThemePreference("light");
    expect(getThemePreference()).toBe("light");
    // Without view transitions it changes at once, and colours may fade again
    expect(dataset).toEqual({ theme: "light" });
  });

  it("fades one picture into the other where the browser can", async () => {
    let finish = () => {};
    const start = jest.fn((change: () => void) => {
      change();
      return {
        ready: Promise.reject(new Error("hidden")),
        finished: new Promise<void>((resolve) => (finish = resolve)),
      };
    });
    (globals.document as Record<string, unknown>).startViewTransition = start;
    setThemePreference("light");
    expect(dataset).toEqual({ theme: "light", themeChanging: "" });
    finish();
    await new Promise((resolve) => setTimeout(resolve));
    expect(dataset).toEqual({ theme: "light" });
    // Light again is no change, so nothing fades
    setThemePreference("light");
    expect(start).toHaveBeenCalledTimes(1);
  });
});
