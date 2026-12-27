import { carryField } from "./fieldNames";

const signUp = {
  type: "object",
  properties: {
    accountType: { type: "string" },
    companyName: { type: "string", excluded: true },
    taxId: { type: "string" },
    address: { type: "object", properties: { country: { type: "string" } } },
    service: {
      type: "string",
      enum: { lookup: { variable: "services" }, key: { input: "address.country" } },
    },
  },
  required: ["accountType"],
  dependentRequired: { taxId: ["companyName"], companyName: ["taxId", "accountType"] },
  messages: { companyName: { required: "Tell us its name" }, taxId: { pattern: "No such number" } },
  annotations: { title: "Sign up", order: ["companyName", "accountType"] },
  mutations: [
    {
      key: "business",
      conditions: "input('accountType') == 'business' and input('companyName') exists",
      mutate: {
        "properties.companyName.excluded": false,
        "required:appendUnique": "companyName",
        "messages.companyName.required": "We need it",
      },
      mutations: [
        {
          key: "dutch",
          conditions: [{ input: "companyName", operator: "exists" }],
          mutate: { "required:append": ["companyName", "taxId"] },
        },
      ],
    },
  ],
  issues: [
    {
      key: "short",
      conditions: "input('companyName') == input('address.country')",
      path: "companyName",
      params: { name: { input: "companyName" } },
      message: "Too short",
    },
  ],
};

describe("carryField", () => {
  test("a field by another name has it wherever the schema says it", () => {
    const next = JSON.stringify(carryField(signUp, [], "companyName", "company"));
    expect(next).not.toContain("companyName.");
    // The property itself is renamed by whoever asks
    expect(next.match(/companyName/g)).toHaveLength(1);
    expect(JSON.parse(next).annotations.order).toEqual(["company", "accountType"]);
    expect(JSON.parse(next).dependentRequired).toEqual({
      taxId: ["company"],
      company: ["taxId", "accountType"],
    });
    expect(JSON.parse(next).mutations[0].conditions).toBe(
      "input('accountType') == 'business' and input('company') exists",
    );
  });

  test("one within another is known by the way there", () => {
    const next = carryField(signUp, ["properties", "address"], "country", "land") as typeof signUp;
    expect(next.issues[0].conditions).toBe("input('companyName') == input('address.land')");
    expect(next.properties.service.enum.key.input).toBe("address.land");
    expect(next.mutations).toEqual(signUp.mutations);
  });

  test("in a list, each item says it for itself, and the messages around it by `[]`", () => {
    const invites = {
      type: "object",
      properties: {
        invites: {
          type: "array",
          items: {
            type: "object",
            properties: { role: { type: "string" } },
            mutations: [
              {
                key: "admin",
                conditions: "input('role') == 'admin'",
                mutate: { "required:appendUnique": "role" },
              },
            ],
          },
        },
      },
      messages: { invites: { required: "Invite somebody", "[]": { role: { required: "Pick" } } } },
    };
    const next = carryField(invites, ["properties", "invites", "items"], "role", "as");
    expect(JSON.stringify(next)).not.toContain("'role'");
    expect(next.messages).toEqual({
      invites: { required: "Invite somebody", "[]": { as: { required: "Pick" } } },
    });
    expect(next).toHaveProperty("properties.invites.items.mutations.0.mutate", {
      "required:appendUnique": "as",
    });
  });

  test("one that is gone takes along what was only said of it", () => {
    const next = carryField(signUp, [], "companyName", undefined) as typeof signUp;
    expect(next.messages).toEqual({ taxId: { pattern: "No such number" } });
    expect(next.annotations).toEqual({ title: "Sign up", order: ["accountType"] });
    expect(next).not.toHaveProperty("dependentRequired");
    // The first has nothing left to change, but one within it does
    expect(next.mutations[0]).not.toHaveProperty("mutate");
    expect(next.mutations[0].mutations[0].mutate).toEqual({ "required:append": ["taxId"] });
    // What read it is left to be read
    expect(next.issues).toEqual(signUp.issues);
  });

  test("changes nothing that another field says", () => {
    expect(carryField(signUp, [], "company", "firm")).toEqual(signUp);
  });
});
