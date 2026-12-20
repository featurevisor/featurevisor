import { useRef, useState } from 'react'
import { useSchema } from '@featurevisor/schemas-react'
import { saveField } from '../autosave'
import { clearIssues } from '../rows'
import { valueAt, withValueAt } from '../values'
import { Field } from './Field'
import { Fields } from './Fields'

export function ProfileSettings({ record, save }) {
  const profile = useSchema('profile')
  const [values, setValues] = useState(() => profile.startingValues(record))
  const [issues, setIssues] = useState([])
  const [done, setDone] = useState()
  // The last record the server accepted.
  const saved = useRef(values)
  // Fields that are not saved yet. Each is tried again when another one saves.
  const waiting = useRef([])
  const queue = useRef(Promise.resolve())

  const change = (path, value) => {
    setValues((values) => withValueAt(values, path, value))
    setIssues((issues) =>
      clearIssues(issues, [path, ...profile.dependents(path)]),
    )
  }

  const store = async (path, values) => {
    let next = saved.current
    const sent = []
    const failed = []
    const found = []

    for (const each of new Set([path, ...waiting.current])) {
      const value = valueAt(values, each)
      if (value === valueAt(next, each)) continue

      const result = saveField(profile, next, each, value)
      if (result.issues) {
        failed.push(each)
        found.push(...result.issues)
      } else {
        sent.push(each)
        next = result.value
      }
    }

    waiting.current = failed
    setIssues(found)
    if (sent.length === 0) return

    try {
      await save(next)
      saved.current = next
      setDone({ paths: sent, values })
    } catch {
      // Nothing of it was stored, so all of it waits.
      waiting.current = [...failed, ...sent]
      const message = 'Not saved. Try again'
      setIssues([
        ...found,
        ...sent.map((each) => ({ path: each.split('.'), message })),
      ])
    }
  }

  // One save at a time, so each starts from the record the one before it left.
  const commit = (path) => {
    queue.current = queue.current.then(() => store(path, values))
  }

  // A list's issue is at one of its items, such as `interests.1`.
  const errorOf = ({ path }) =>
    issues.find((issue) => `${issue.path.join('.')}.`.startsWith(`${path}.`))
      ?.message

  // Not for a field that was changed again since.
  const isDone = ({ path }) =>
    done?.paths.includes(path) &&
    valueAt(done.values, path) === valueAt(values, path)

  return (
    <form noValidate>
      <Fields
        fields={profile.withInput(values).fields}
        renderField={(field) => (
          <Field
            field={field}
            value={valueAt(values, field.path)}
            onChange={(value) => change(field.path, value)}
            onBlur={() => commit(field.path)}
            error={errorOf(field)}
            status={isDone(field) ? 'Saved' : undefined}
          />
        )}
      />
    </form>
  )
}
