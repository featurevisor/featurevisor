import { createFeaturevisor } from '@featurevisor/sdk'
import { createSchemas } from '@featurevisor/schemas'
import bundled from './datafiles/featurevisor-web-forms.json'
import { eighteenYearsAgo, today } from './dates'
import { t } from './i18n'
import { report } from './monitoring'
import { userId } from './userId'

// A CDN address in production.
const DATAFILE_URL = '/featurevisor-web.json'

const context = {
  userId: userId(),
  country: 'nl',
  plan: 'free',
  today: today(),
  eighteenYearsAgo: eighteenYearsAgo(),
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

createSchemas(f, {
  messages: {
    required: 'errors.required',
    maxLength: 'errors.maxLength',
    refineError: 'errors.couldNotCheck',
    schemaNotFound: 'errors.unavailable',
  },
  translate: (issue, { context: { locale } }) =>
    t(locale, issue.message, {
      ...issue.params,
      title: issue.params.title && t(locale, issue.params.title),
    }),
})

export async function refresh() {
  try {
    // A tab left open overnight is in another day.
    f.setContext({ today: today(), eighteenYearsAgo: eighteenYearsAgo() })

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
