const failed = [{ path: [], message: 'Something went wrong. Try again.' }]

export async function send(path, value) {
  try {
    const response = await fetch(`/api/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(value),
    })
    if (response.ok) return undefined

    if (response.status === 422) {
      const { issues } = await response.json()
      if (issues?.length > 0) return issues
    }
  } catch {
    // The network is down, or the answer is not one this form can read.
  }

  return failed
}
