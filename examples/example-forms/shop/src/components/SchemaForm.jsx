import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { flattenIssues, orderIssues } from '@featurevisor/schemas'
import { useSchema } from '@featurevisor/schemas-react'
import { changeChoice } from '../choices'
import { forDraft } from '../drafts'
import { useLocale, useT } from '../i18n'
import { focusIssue } from '../focusIssue'
import { clearIssues, moveIssues } from '../rows'
import { useDraft } from '../useDraft'
import { valueAt, withValueAt } from '../values'
import { Field } from './Field'
import { Fields } from './Fields'
import { Rows } from './Rows'

// The same problem of the same field, whatever language it is worded in.
const isSame = (a, b) =>
  a.code === b.code &&
  a.params?.refine === b.params?.refine &&
  a.path.join('.') === b.path.join('.')

// Renders again only when its own value or issue changes, or what it shows.
const FormField = memo(function FormField({ field, value, error, change }) {
  return (
    <Field
      field={field}
      value={value}
      onChange={(next) => change(field.path, next)}
      error={error}
    />
  )
})

// Waits for the schema, so the form starts with its starting values.
export function SchemaForm({ schemaKey, ...props }) {
  const { hash } = useSchema(schemaKey)
  const [ready, setReady] = useState(Boolean(hash))
  if (hash && !ready) setReady(true)

  return ready ? <Form schemaKey={schemaKey} {...props} /> : <Waiting />
}

// Says so when the schema does not arrive, instead of waiting for ever.
function Waiting() {
  const t = useT()
  const [late, setLate] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => setLate(true), 8000)

    return () => clearTimeout(timer)
  }, [])

  return late ? (
    <p role="alert">{t('errors.unavailable')}</p>
  ) : (
    <p>{t('form.loading')}</p>
  )
}

// Keeps the form's draft while someone types.
function Draft({ view, saved, keep }) {
  useDraft(forDraft(view), forDraft(saved), keep)
  return null
}

function Form({
  schemaKey,
  record,
  draft,
  components = {},
  onSubmit,
  onDraft,
}) {
  const t = useT()
  const locale = useLocale()
  const schema = useSchema(schemaKey)
  // What the server has, which needs no draft: the record, then what it accepts.
  const [saved, setSaved] = useState(() => schema.startingValues(record))
  const [values, setValues] = useState(() =>
    draft ? schema.startingValues(draft) : saved,
  )
  const [issues, setIssues] = useState([])
  // How many fields were wrong at the last submit.
  const [toFix, setToFix] = useState(0)
  const [sending, setSending] = useState(false)
  // The fields that changed since the form was last sent.
  const edited = useRef([])
  const ref = useRef(null)
  const form = schema.withInput(values)
  const { formErrors, fieldErrors } = flattenIssues(issues)

  const change = useCallback((path, value) => {
    edited.current.push(path)
    setValues((values) => withValueAt(values, path, value))
  }, [])

  // A corrected field loses its message, and so do the fields its value decides.
  const edit = useCallback(
    (path, value) => {
      const changed = [path, ...schema.dependents(path)]
      edited.current.push(...changed)
      setValues((values) => changeChoice(schema, values, path, value))
      setIssues((issues) => clearIssues(issues, changed))
    },
    [schema],
  )

  // A multiple select's choices report at their own index, such as `interests.1`.
  const errorOf = (path) =>
    fieldErrors[path]?.[0] ??
    Object.entries(fieldErrors).find(([key]) =>
      key.startsWith(`${path}.`),
    )?.[1][0]

  const renderField = (field) => {
    const Custom = components[field.path]

    return Custom ? (
      <Custom
        values={values}
        value={valueAt(values, field.path)}
        error={errorOf(field.path)}
        onChange={(value) => edit(field.path, value)}
      />
    ) : (
      <FormField
        field={field}
        value={valueAt(values, field.path)}
        error={errorOf(field.path)}
        change={edit}
      />
    )
  }

  const renderList = (list) => {
    const rows = valueAt(values, list.path) ?? []

    return (
      <Rows
        list={list}
        count={rows.length}
        error={fieldErrors[list.path]?.[0]}
        onAdd={() => {
          change(list.path, [...rows, list.field('[]').startingValues()])
          setIssues((issues) => moveIssues(issues, list.path, [...rows.keys()]))
        }}
        onReorder={(order) => {
          change(
            list.path,
            order.map((index) => rows[index]),
          )
          setIssues((issues) => moveIssues(issues, list.path, order))
        }}
      >
        {(row) => (
          <Fields
            fields={row.fields}
            renderField={renderField}
            renderList={renderList}
            errorOf={(object) => fieldErrors[object.path]?.[0]}
          />
        )}
      </Rows>
    )
  }

  // The messages on show are worded again when the language changes.
  useEffect(() => {
    if (issues.length === 0) return
    const reword = async () => {
      const { issues: found = [] } = await schema.validate(values)
      // One only the server found is not among them, and stays as it is.
      setIssues((issues) =>
        issues.map(
          (issue) => found.find((each) => isSame(each, issue)) ?? issue,
        ),
      )
    }
    reword()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale])

  // The messages have to be on the page before one of them can take focus.
  const show = (all) => {
    const found = orderIssues(all, form)
    flushSync(() => {
      setIssues(found)
      // An issue of no field is worded in the summary, and is not one to fix.
      setToFix(found.filter((issue) => issue.path.length > 0).length)
    })
    if (found.length > 0)
      focusIssue(ref.current, Object.keys(flattenIssues(found).fieldErrors)[0])
  }

  const submit = async (event) => {
    event.preventDefault()
    // Pressed again while the first is on its way.
    if (sending) return
    setSending(true)
    edited.current = []

    try {
      const { issues, value } = await schema.validate(values)
      // What onSubmit answers, if anything, is the server's issues.
      const found = issues ?? (await onSubmit(value)) ?? []
      // One about a value that was changed meanwhile is out of date.
      show(clearIssues(found, edited.current))
      if (found.length > 0) return

      setSaved(values)
      // The page may have moved on by now. What was typed meanwhile stays a draft.
      if (edited.current.length === 0) onDraft?.(undefined)
    } finally {
      setSending(false)
    }
  }

  return (
    <form noValidate ref={ref} onSubmit={submit}>
      <h1>{t(form.annotations.title)}</h1>
      <Fields
        fields={form.fields}
        renderField={renderField}
        renderList={renderList}
        errorOf={(object) => fieldErrors[object.path]?.[0]}
      />
      <div role="alert" data-summary tabIndex={-1}>
        {formErrors.map((message) => (
          <p key={message}>{message}</p>
        ))}
        {toFix > 0 && Object.keys(fieldErrors).length > 0 && (
          <p>{t('form.toFix', { count: toFix })}</p>
        )}
      </div>
      {onDraft && form.hash && (
        <Draft view={form} saved={schema.withInput(saved)} keep={onDraft} />
      )}
      <p role="status">{sending ? t('form.sending') : ''}</p>
      <button type="submit">
        {t(form.annotations.submitLabel ?? 'form.continue')}
      </button>
    </form>
  )
}
