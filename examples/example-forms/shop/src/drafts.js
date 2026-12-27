import { pathsWhere } from './paths.js'
import { withValueAt } from './values.js'

const SECRETS = ['password', 'newPassword', 'oneTimeCode']
const isSecret = (field) => SECRETS.includes(field.annotations.input)

// A draft stays on the device, so what must not stay there is left out.
export function forDraft(view) {
  let { payload } = view
  for (const path of pathsWhere(view.fields, payload, isSecret))
    payload = withValueAt(payload, path, undefined)

  return { payload, hash: view.hash }
}

// Keeps a draft, or forgets the one that is there.
export function keepDraft(key, draft) {
  if (draft) localStorage.setItem(key, draft)
  else localStorage.removeItem(key)
}

// The values of a draft, unless the schema has changed since or the text is broken.
export function readDraft(key, hash) {
  try {
    const draft = JSON.parse(localStorage.getItem(key))

    return draft?.hash === hash ? draft?.values : undefined
  } catch {
    return undefined
  }
}
