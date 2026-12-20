import { pathsWhere } from './paths.js'
import { valueAt, withValueAt } from './values.js'

const isLocked = (field) => Boolean(field.annotations.readOnly)

// The posted record with every field this role may not change as it was saved,
// validated.
export function checkRecord(handle, posted, saved, options) {
  const { fields } = handle.withInput(saved, options)
  let record = posted
  for (const path of pathsWhere(fields, saved, isLocked)) {
    const stored = valueAt(saved, path)
    if (valueAt(record, path) !== stored)
      record = withValueAt(record, path, stored)
  }

  return handle.validate(record, options)
}
