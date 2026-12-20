import { valueAt, withValueAt } from './values'

export function changeChoice(schema, values, path, value) {
  let next = withValueAt(values, path, value)

  for (const child of schema.dependents(path)) {
    const current = valueAt(next, child)
    const field = schema.withInput(next).field(child)
    const isChoice = schema.field(child).renderAs === 'select'
    if (
      isChoice &&
      current !== undefined &&
      field.option(current) === undefined
    )
      next = changeChoice(schema, next, child, undefined)
  }

  return next
}
