export async function isUsernameFree(username, signal) {
  const name = encodeURIComponent(username)
  const response = await fetch(`/api/usernames/${name}`, { signal })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)

  const { free } = await response.json()

  return free
}

export const signUpChecks = {
  refine: [
    {
      key: 'usernameAvailable',
      path: 'username',
      check: (username, { signal }) => isUsernameFree(username, signal),
      message: 'That username is taken',
    },
  ],
}
