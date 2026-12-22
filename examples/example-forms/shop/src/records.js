import { pathsWhere } from './paths.js'
import { valueAt, withValueAt } from './values.js'

const isLocked = (field) => Boolean(field.annotations.readOnly)
const isHidden = (field) => Boolean(field.excluded)

// The posted record, validated, with what this role may not change or see as it
// was saved.
export function checkRecord(handle, posted, saved, options) {
  const { fields } = handle.withInput(saved, options)
  let record = posted
  for (const path of pathsWhere(fields, saved, isLocked)) {
    const stored = valueAt(saved, path)
    if (valueAt(record, path) !== stored)
      record = withValueAt(record, path, stored)
  }

  const result = handle.validate(record, options)
  if (result.issues) return result

  // Validation leaves out a hidden field, so its stored value goes back on.
  let { value } = result
  for (const path of pathsWhere(fields, saved, isHidden)) {
    const stored = valueAt(saved, path)
    if (stored !== undefined && valueAt(value, path) === undefined)
      value = withValueAt(value, path, stored)
  }

  return { value }
}
