import { readFileSync } from 'node:fs'
import { createFeaturevisor } from '@featurevisor/sdk'
import { createSchemas } from '@featurevisor/schemas'
import { eighteenYearsAgo } from './dates.js'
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

const refuse = (issues) => Response.json({ issues }, { status: 422 })

const taken = {
  email: 'That email address already has an account',
  username: 'That username is taken',
}

export async function createAccount(value) {
  const account = await db.addAccount(value)
  if (account.id) return { accountId: account.id }

  const name = account.taken

  return {
    issues: [{ path: [name], message: taken[name], code: `${name}Taken` }],
  }
}

export async function handle(request) {
  const { pathname } = new URL(request.url)
  if (request.method !== 'POST') return new Response(null, { status: 405 })

  // A body that is not JSON is the client's mistake.
  const body = await request.json().catch(() => undefined)
  if (body === undefined) return new Response(null, { status: 400 })

  if (pathname === '/api/sign-up') {
    const { userId } = sessionOf(request)
    const context = { userId, eighteenYearsAgo: eighteenYearsAgo() }
    const result = await signUp.validate(body, { context })
    if (result.issues) return refuse(result.issues)

    const account = await createAccount(result.value)
    if (account.issues) return refuse(account.issues)

    return Response.json(account, { status: 201 })
  }

  if (pathname === '/api/invites') {
    const { userId, plan } = sessionOf(request)
    const context = { userId, plan }
    const result = invites.validate(body, { context })
    if (result.issues) return refuse(result.issues)

    return Response.json({ sent: result.value.invites.length })
  }

  return new Response(null, { status: 404 })
}
