import { renameReferences } from "./references";

const rename = (type: string, from: string, to: string, conditions: string) =>
  (
    renameReferences(
      "segment",
      { description: "x", conditions },
      { type: type as never, from, to },
      {},
    ) as { conditions: unknown } | undefined
  )?.conditions;

describe("renaming inside condition expressions", () => {
  const source = [
    "# signed in",
    "loggedIn == true",
    "",
    "# and in a market",
    "and (markets.benelux or account.country in [",
    "  'dk', # Denmark",
    "  'fi'",
    "])",
    "and accountType == 'pro'",
    "and feature('checkout').layout == 'compact'",
    "and feature('checkout').variation == 'b'",
    "and variable('maintenanceMode') == false",
    "",
  ].join("\n");

  it("changes only the key, keeping every comment, blank line and line break", () => {
    expect(rename("segment", "markets.benelux", "markets.lowCountries", source)).toBe(
      source.replace("markets.benelux", "markets.lowCountries"),
    );
    expect(rename("attribute", "account", "customer", source)).toBe(
      source.replace("account.country", "customer.country"),
    );
    expect(rename("feature", "checkout", "purchase", source)).toBe(
      source.replace(/feature\('checkout'\)/g, "feature('purchase')"),
    );
    expect(rename("variable", "maintenanceMode", "downtime", source)).toBe(
      source.replace("variable('maintenanceMode')", "variable('downtime')"),
    );
  });

  it("writes the expression again from its tree when the new key cannot be written bare", () => {
    const renamed = rename("segment", "markets.benelux", "not", source);
    expect(renamed).toBeDefined();
    expect(JSON.stringify(renamed)).not.toContain("# signed in");
    expect(JSON.stringify(renamed)).toContain('"not"');
  });
});
