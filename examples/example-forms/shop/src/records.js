import { valueAt, withValueAt } from './values.js'

// The fields nobody may change here: a read only object stands for all it holds.
export function lockedPaths(fields) {
  return fields.flatMap((field) => {
    if (field.annotations.readOnly) return [field.path]

    return lockedPaths(field.fields)
  })
}

export function checkRecord(handle, posted, saved, options) {
  let record = posted
  for (const path of lockedPaths(handle.withInput(saved, options).fields))
    record = withValueAt(record, path, valueAt(saved, path))

  return handle.validate(record, options)
}
