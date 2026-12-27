export const cities = {
  key: 'cities',
  path: 'deliveryAddress.city',
  reads: ['deliveryAddress.country'],
  search: async (query, { input, signal }) => {
    const country = input?.deliveryAddress?.country
    if (!country) return []

    const q = encodeURIComponent(query)
    const response = await fetch(`/api/cities/${country}?q=${q}`, { signal })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)

    return response.json()
  },
}
