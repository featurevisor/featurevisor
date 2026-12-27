import { useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { flattenIssues, orderIssues } from '@featurevisor/schemas'
import { useSchema } from '@featurevisor/schemas-react'
import { signUpChecks } from '../checks'
import { focusIssue } from '../focusIssue'
import { Field } from './Field'
import { UsernameField } from './UsernameField'

const STEPS = [
  { key: 'account', title: 'Your account' },
  { key: 'profile', title: 'About you' },
  { key: 'business', title: 'Your business' },
  { key: 'confirm', title: 'Confirm' },
]

// Waits for the datafile, as the form does.
export function SignUpWizard({ onSubmit }) {
  const { hash } = useSchema('signUp')

  return hash ? <Wizard onSubmit={onSubmit} /> : <p>Loading…</p>
}

function Wizard({ onSubmit }) {
  const schema = useSchema('signUp', signUpChecks)
  const [values, setValues] = useState(() => schema.startingValues())
  const [at, setAt] = useState(0)
  const [issues, setIssues] = useState([])
  const ref = useRef(null)
  const heading = useRef(null)
  // Counts presses, changes and steps back, so only the newest answer counts.
  const turn = useRef(0)

  const form = schema.withInput(values)
  const steps = STEPS.map((step) => ({
    ...step,
    fields: form.fields.filter(
      (field) => field.annotations.step === step.key && !field.excluded,
    ),
  })).filter((step) => step.fields.length > 0)
  const index = Math.min(at, steps.length - 1)
  const step = steps[index]
  const isLast = index === steps.length - 1

  const { required, missing } = form.progress
  const paths = step.fields.map((field) => field.path)
  const toFill = paths.filter((path) => required.includes(path))
  const left = toFill.filter((path) => missing.includes(path))

  const { fieldErrors } = flattenIssues(issues)

  // A new step starts at its heading, so a screen reader says where it is.
  const go = (to) => {
    turn.current++
    flushSync(() => setAt(to))
    heading.current.focus()
  }

  const next = async () => {
    const mine = ++turn.current
    const result = await schema.validate(values)
    // Pressed again, changed or left behind while the answer was on its way.
    if (mine !== turn.current) return

    const all = orderIssues(result.issues ?? [], form)
    const here = isLast
      ? all
      : all.filter((issue) => paths.includes(String(issue.path[0])))
    // On the last step, the first problem can be on a step someone has passed.
    const failed = steps.findIndex(({ fields }) =>
      fields.some((field) => field.path === String(here[0]?.path[0])),
    )
    flushSync(() => {
      setIssues(here)
      if (failed >= 0) setAt(failed)
    })
    if (here.length > 0)
      focusIssue(ref.current, Object.keys(flattenIssues(here).fieldErrors)[0])
    else if (isLast) onSubmit(result.value)
    else go(index + 1)
  }

  const change = (name, value) => {
    turn.current++
    setValues((values) => ({ ...values, [name]: value }))
    setIssues((issues) =>
      issues.filter(
        (issue) =>
          issue.path[0] !== name &&
          !schema.dependents(name).includes(String(issue.path[0])),
      ),
    )
  }

  return (
    <form
      noValidate
      ref={ref}
      onSubmit={(event) => {
        event.preventDefault()
        next()
      }}
    >
      <h1>{form.annotations.title}</h1>
      <h2 ref={heading} tabIndex={-1}>
        Step {index + 1} of {steps.length}: {step.title}
      </h2>
      <p>
        {toFill.length - left.length} of {toFill.length} required fields filled
      </p>

      {step.fields.map((field) => {
        const Control = field.name === 'username' ? UsernameField : Field

        return (
          <Control
            key={field.path}
            field={field}
            value={values[field.name] ?? ''}
            onChange={(value) => change(field.name, value)}
            error={fieldErrors[field.path]?.[0]}
          />
        )
      })}

      {index > 0 && (
        <button type="button" onClick={() => go(index - 1)}>
          Back
        </button>
      )}
      <button type="submit">
        {isLast ? form.annotations.submitLabel : 'Next'}
      </button>
    </form>
  )
}
