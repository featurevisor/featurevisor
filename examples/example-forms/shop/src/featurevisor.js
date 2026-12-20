import { createFeaturevisor } from '@featurevisor/sdk'
import bundled from './datafiles/featurevisor-web-forms.json'
import { report } from './monitoring'

// A CDN address in production.
const DATAFILE_URL = '/featurevisor-web.json'

// A day as the rules read it, such as 2026-12-20.
const day = (date) => date.toISOString().slice(0, 10)
const eighteenYearsAgo = new Date()
eighteenYearsAgo.setFullYear(eighteenYearsAgo.getFullYear() - 18)

const context = {
  country: 'nl',
  plan: 'free',
  today: day(new Date()),
  eighteenYearsAgo: day(eighteenYearsAgo),
}

export const f = createFeaturevisor({
  datafile: bundled,
  onDiagnostic: (diagnostic) => {
    const { level, code } = diagnostic

    if (level === 'error' || level === 'fatal' || code === 'schema_not_found')
      report(diagnostic)
  },
  context,
})

export async function refresh() {
  try {
    const response = await fetch(DATAFILE_URL, {
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)

    f.setDatafile(await response.json(), true)
  } catch (error) {
    report({
      level: 'warn',
      code: 'datafile_refresh_failed',
      message: error.message,
    })
  }
}

refresh()
setInterval(refresh, 5 * 60 * 1000)
