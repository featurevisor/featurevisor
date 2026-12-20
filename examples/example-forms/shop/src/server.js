import { readFileSync } from 'node:fs'
import { createFeaturevisor } from '@featurevisor/sdk'
import { createSchemas } from '@featurevisor/schemas'
import { db } from './db.js'

const datafile = JSON.parse(
  readFileSync(
    new URL('../public/featurevisor-web.json', import.meta.url),
    'utf8',
  ),
)

const f = createFeaturevisor({ datafile, logLevel: 'warn' })
const s = createSchemas(f)

export const signUp = s.get('signUp', {
  refine: [
    {
      key: 'usernameAvailable',
      path: 'username',
      check: async (username) => !(await db.hasUsername(username)),
      message: 'That username is taken',
    },
  ],
})

const invites = s.get('teamInvites')

// Stands in for your session.
const sessionOf = (request) => ({
  userId: request.headers.get('x-user') ?? 'user-1',
  plan: request.headers.get('x-plan') ?? 'free',
})

// The server decides the date, since a browser could send any.
export function eighteenYearsAgo() {
  const date = new Date()
  date.setFullYear(date.getFullYear() - 18)

  return date.toISOString().slice(0, 10)
}

const refuse = (issues) => Response.json({ issues }, { status: 422 })

export async function createAccount(value) {
  const accountId = await db.addAccount(value)
  if (accountId) return { accountId }

  const message = 'That email address already has an account'

  return { issues: [{ path: ['email'], message, code: 'emailTaken' }] }
}

export async function handle(request) {
  const { pathname } = new URL(request.url)
  if (request.method !== 'POST') return new Response(null, { status: 405 })

  if (pathname === '/api/sign-up') {
    const context = { eighteenYearsAgo: eighteenYearsAgo() }
    const result = await signUp.validate(await request.json(), { context })
    if (result.issues) return refuse(result.issues)

    const account = await createAccount(result.value)
    if (account.issues) return refuse(account.issues)

    return Response.json(account, { status: 201 })
  }

  if (pathname === '/api/invites') {
    const { userId, plan } = sessionOf(request)
    const context = { userId, plan }
    const result = invites.validate(await request.json(), { context })
    if (result.issues) return refuse(result.issues)

    return Response.json({ sent: result.value.invites.length })
  }

  return new Response(null, { status: 404 })
}
