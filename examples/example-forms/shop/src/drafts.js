import { withValueAt } from './values.js'

const SECRETS = ['password', 'newPassword', 'oneTimeCode']

// A draft stays on the device, so what must not stay there is left out.
function secretPaths(fields) {
  return fields.flatMap((field) =>
    SECRETS.includes(field.annotations.input)
      ? [field.path]
      : secretPaths(field.fields),
  )
}

export function forDraft(view) {
  let payload = view.payload
  for (const path of secretPaths(view.fields))
    payload = withValueAt(payload, path, undefined)

  return { payload, hash: view.hash }
}

// The values of a draft, unless the schema has changed since.
export function readDraft(key, hash) {
  const text = localStorage.getItem(key)
  if (!text) return undefined

  const draft = JSON.parse(text)
  return draft.hash === hash ? draft.values : undefined
}
