import { useState } from 'react'
import { SchemaForm } from './components/SchemaForm'
import { send } from './send'

// Takes the focus, so the result is read out.
const focus = (element) => element?.focus()

export function SignUp() {
  const [value, setValue] = useState()

  // What the server answers with, if anything, is its issues.
  const save = async (value) => {
    const issues = await send('sign-up', value)
    if (!issues) setValue(value)

    return issues
  }

  if (value) {
    return (
      <h1 ref={focus} tabIndex={-1}>
        Welcome, {value.displayName}
      </h1>
    )
  }

  return <SchemaForm schemaKey="signUp" onSubmit={save} />
}
