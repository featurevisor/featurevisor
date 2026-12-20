import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { flattenIssues, orderIssues } from '@featurevisor/schemas'
import { useSchema } from '@featurevisor/schemas-react'
import { changeChoice } from '../choices'
import { forDraft } from '../drafts'
import { useLocale, useT } from '../i18n'
import { focusIssue } from '../focusIssue'
import { report } from '../monitoring'
import { clearIssues, moveIssues } from '../rows'
import { useDraft } from '../useDraft'
import { valueAt, withValueAt } from '../values'
import { Field } from './Field'
import { Fields } from './Fields'
import { Rows } from './Rows'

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

  return hash ? (
    <Form schemaKey={schemaKey} {...props} />
  ) : (
    <Waiting schemaKey={schemaKey} />
  )
}

// Says so when the schema does not arrive, instead of waiting for ever.
function Waiting({ schemaKey }) {
  const t = useT()
  const [late, setLate] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => {
      setLate(true)
      report({
        level: 'error',
        code: 'form_unavailable',
        message: `The schema ${schemaKey} did not arrive`,
        details: { schemaKey },
      })
    }, 8000)
    return () => clearTimeout(timer)
  }, [schemaKey])

  return late ? (
    <p role="alert">{t('errors.unavailable')}</p>
  ) : (
    <p>{t('form.loading')}</p>
  )
}

// Saves the form's draft while someone types.
function Draft({ view, save }) {
  useDraft(forDraft(view), save)
  return null
}

function Form({ schemaKey, record, components = {}, onSubmit, onDraft }) {
  const t = useT()
  const locale = useLocale()
  const schema = useSchema(schemaKey)
  const [values, setValues] = useState(() => schema.startingValues(record))
  const [issues, setIssues] = useState([])
  const ref = useRef(null)
  const form = schema.withInput(values)
  const { formErrors, fieldErrors } = flattenIssues(issues)

  const change = useCallback(
    (path, value) => setValues((values) => withValueAt(values, path, value)),
    [],
  )

  // A corrected field loses its message, and so do the fields its value decides.
  const edit = useCallback(
    (path, value) => {
      setValues((values) => changeChoice(schema, values, path, value))
      setIssues((issues) =>
        clearIssues(issues, [path, ...schema.dependents(path)]),
      )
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
    const shown = issues.map(({ path }) => path.join('.'))
    const reword = async () => {
      const result = await schema.validate(values)
      const found = orderIssues(result.issues ?? [], form)
      setIssues(found.filter(({ path }) => shown.includes(path.join('.'))))
    }
    reword()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale])

  // The messages have to be on the page before one of them can take focus.
  const show = (all) => {
    const found = orderIssues(all, form)
    flushSync(() => setIssues(found))
    if (found.length > 0)
      focusIssue(ref.current, Object.keys(flattenIssues(found).fieldErrors)[0])

    return found.length > 0
  }

  const submit = async (event) => {
    event.preventDefault()
    const result = await schema.validate(values)
    if (show(result.issues ?? [])) return

    // What onSubmit answers, if anything, is the server's issues.
    show((await onSubmit(result.value)) ?? [])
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
        {issues.length > 0 && (
          <p>{t('form.toFix', { count: issues.length })}</p>
        )}
      </div>
      {onDraft && <Draft view={form} save={onDraft} />}
      <button type="submit">
        {t(form.annotations.submitLabel ?? 'form.continue')}
      </button>
    </form>
  )
}
