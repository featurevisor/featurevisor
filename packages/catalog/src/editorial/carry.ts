import { changeSchema, inItems, inOthers, inProperty, type Reshape } from "./reshape";
import type { Read, Schema } from "./schemas";
import { getAt, isObject, type Path, type Value } from "./values";

/**
 * What becomes of a value that goes by `schema`, as another schema that is named somewhere in it
 * changes. Nothing does, where it is not. Of several kinds a value may be, it is not said which one
 * it was, so those are left to the reader.
 */
function reshapeWithin(
  schema: unknown,
  key: string,
  reshape: Reshape,
  read: Read,
  passed: string[] = [],
): Reshape | undefined {
  if (!isObject(schema)) return undefined;
  if (typeof schema.schema === "string") {
    if (schema.schema === key) return reshape;
    // One that holds itself is gone through once
    if (passed.includes(schema.schema)) return undefined;
    const named = read("schema", schema.schema);
    return reshapeWithin(named, key, reshape, read, [...passed, schema.schema]);
  }
  const inner = (part: unknown, lift: (reshape: Reshape) => Reshape) => {
    const found = reshapeWithin(part, key, reshape, read, passed);
    return found ? [lift(found)] : [];
  };
  const properties = isObject(schema.properties) ? schema.properties : {};
  const names = Object.keys(properties);
  const all = [
    ...names.flatMap((name) => inner(properties[name], (each) => inProperty(name, each))),
    ...inner(schema.additionalProperties, (each) => inOthers(names, each)),
    ...inner(schema.items, inItems),
  ];
  if (all.length === 0) return undefined;
  return (part) => all.reduce<ReturnType<Reshape>>((now, each) => now && each(now), part);
}

/** A definition with every value in it that goes by a schema as that comes to be */
export function carryInto(file: Value, key: string, reshape: Reshape, read: Read): Value {
  const variables = isObject(file.variablesSchema) ? Object.keys(file.variablesSchema) : undefined;
  const places: Path[] = variables ? variables.map((name) => ["variablesSchema", name]) : [[]];
  return places.reduce((now, at) => {
    const schema = getAt(now, at) as Schema;
    const inside = reshapeWithin(schema, key, reshape, read);
    return inside ? changeSchema(now, at, schema, inside, read) : now;
  }, file);
}
