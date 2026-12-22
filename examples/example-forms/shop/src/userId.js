// One ID per browser, stored so a gradual rollout answers the same on every visit.
export function userId() {
  let id = localStorage.getItem('userId')
  if (!id) {
    id = Math.random().toString(36).slice(2)
    localStorage.setItem('userId', id)
  }

  return id
}
