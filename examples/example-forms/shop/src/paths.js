import { valueAt } from './values.js'

// The paths of the fields that match, with the groups around them searched too.
// Rows have no name to tell them apart by, so a list with a match inside one of
// them counts as a whole.
export function pathsWhere(fields, values, matches) {
  return fields.flatMap((field) => {
    if (matches(field)) return [field.path]
    if (field.renderAs !== 'list')
      return pathsWhere(field.fields, values, matches)

    const rows = valueAt(values, field.path) ?? []
    const inside = ['[]', ...rows.keys()].flatMap((row) =>
      pathsWhere(field.field(row).fields, values, matches),
    )
    return inside.length > 0 ? [field.path] : []
  })
}
