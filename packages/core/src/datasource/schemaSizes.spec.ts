import { gzipSync } from "zlib";

import { getLargestSchemas } from "../list/datafileSchemas";
import { measureSchemas } from "./schemaSizes";

const schema = (fields: number) => ({
  type: "object",
  properties: Object.fromEntries(
    Array.from({ length: fields }, (_, index) => [`field${index}`, { type: "string" }]),
  ),
});
const rest = { schemaVersion: "4", revision: "1", features: {}, segments: {} };

describe("measureSchemas", () => {
  it.each([undefined, 2])(
    "gives what a file would save without its schemas, indented by %s",
    (indent) => {
      const schemas = { small: schema(1), large: schema(40) };
      const content = JSON.stringify({ ...rest, schemas }, null, indent);
      const without = JSON.stringify(rest, null, indent);

      const measured = measureSchemas(content)!;
      expect(measured.count).toBe(2);
      expect(measured.size).toBe(content.length - without.length);
      expect(measured.gzipSize).toBe(gzipSync(content).length - gzipSync(without).length);
      expect(measured.byKey.map(({ key }) => key)).toEqual(["large", "small"]);
      expect(measured.byKey[0].size).toBe(JSON.stringify(schemas.large, null, indent).length);
    },
  );

  it("gives nothing for a datafile without schemas, and for a file that is no datafile", () => {
    expect(measureSchemas(JSON.stringify(rest))).toBeUndefined();
    expect(measureSchemas(JSON.stringify({ ...rest, schemas: {} }))).toBeUndefined();
    expect(measureSchemas("null")).toBeUndefined();
    expect(measureSchemas("not JSON")).toBeUndefined();
  });

  it("names each of the largest schemas once, with the most it takes in any datafile", () => {
    const file = (sizes: Record<string, number>) => ({
      count: 1,
      size: 0,
      gzipSize: 0,
      byKey: Object.entries(sizes).map(([key, gzipSize]) => ({ key, size: 0, gzipSize })),
    });

    expect(
      getLargestSchemas([file({ signUp: 300, coupon: 50 }), file({ signUp: 400, address: 80 })], 2),
    ).toEqual([
      { key: "signUp", gzipSize: 400 },
      { key: "address", gzipSize: 80 },
    ]);
  });
});
