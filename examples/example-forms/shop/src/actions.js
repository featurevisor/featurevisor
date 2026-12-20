'use server'

import { formAction } from '@featurevisor/schemas'
import { eighteenYearsAgo } from './dates.js'
import { createAccount, signUp } from './server.js'

const submit = formAction(signUp, createAccount, {
  omit: ['password', 'confirmPassword'],
  context: () => ({ eighteenYearsAgo: eighteenYearsAgo() }),
})

export async function signUpAction(previous, formData) {
  return submit(previous, formData)
}
