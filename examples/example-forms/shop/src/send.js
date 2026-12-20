export async function send(path, value) {
  const response = await fetch(`/api/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  })

  if (response.status === 422) return (await response.json()).issues
  if (!response.ok) {
    return [{ path: [], message: 'Something went wrong. Try again.' }]
  }
}
