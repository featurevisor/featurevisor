import { userId } from './userId'

const failed = [{ path: [], message: 'Something went wrong. Try again.' }]

// An issue a form can show: where it is, and what to say.
const isIssue = (issue) =>
  typeof issue?.message === 'string' &&
  Array.isArray(issue.path) &&
  issue.path.every((part) => ['string', 'number'].includes(typeof part))

export async function send(path, value) {
  try {
    const response = await fetch(`/api/${path}`, {
      method: 'POST',
      // `x-user` stands in for your session.
      headers: { 'content-type': 'application/json', 'x-user': userId() },
      body: JSON.stringify(value),
    })
    if (response.ok) return undefined

    if (response.status === 422) {
      const { issues } = await response.json()
      if (Array.isArray(issues) && issues.length > 0 && issues.every(isIssue))
        return issues
    }
  } catch {
    // The network is down, or the answer is not one this form can read.
  }

  return failed
}
