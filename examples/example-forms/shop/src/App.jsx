import { useEffect, useState } from 'react'
import { SchemasProvider } from '@featurevisor/schemas-react'
import { Checkout } from './Checkout'
import { SignUp } from './SignUp'
import { EditProfile } from './components/EditProfile'
import { ProfileSettings } from './components/ProfileSettings'
import { SchemaForm } from './components/SchemaForm'
import { SignUpWizard } from './components/SignUpWizard'
import { f } from './featurevisor'
import { LocaleContext, t } from './i18n'

const messages = {
  required: 'errors.required',
  maxLength: 'errors.maxLength',
  refineError: 'errors.couldNotCheck',
  schemaNotFound: 'errors.unavailable',
}

const profile = { id: 7, displayName: 'Frodo', interests: ['books'] }

const company = {
  name: 'Acme',
  supportEmail: 'help@example.com',
  billing: { taxId: 'NL123456789B01', invoiceEmail: 'books@example.com' },
  apiRequests: 600,
}

function CompanySettings({ onSubmit }) {
  const [role, setRole] = useState('viewer')

  useEffect(() => f.setContext({ role }), [role])

  return (
    <>
      <label>
        Role{' '}
        <select value={role} onChange={({ target }) => setRole(target.value)}>
          <option>viewer</option>
          <option>member</option>
          <option>admin</option>
        </select>
      </label>
      <SchemaForm
        schemaKey="companySettings"
        record={company}
        onSubmit={onSubmit}
      />
    </>
  )
}

// Takes the focus, so the result is read out.
const focus = (element) => element?.focus()

// A page for each form, with what its chapter passes to it.
const pages = {
  // The value holds the password, which no page should show.
  'Sign up': (show) => (
    <SignUpWizard onSubmit={({ displayName }) => show({ displayName })} />
  ),
  'Sign up on one page': () => <SignUp />,
  'Team invite': (show) => (
    <SchemaForm schemaKey="teamInvites" onSubmit={show} />
  ),
  Checkout: (show) => <Checkout onSubmit={show} />,
  Profile: (show) => (
    <EditProfile record={profile} onSave={(id, value) => show(value)} />
  ),
  'Profile, saved as you go': () => (
    <ProfileSettings record={profile} save={async () => {}} />
  ),
  'Company settings': (show) => <CompanySettings onSubmit={show} />,
}

export function App() {
  const [language, setLanguage] = useState('en-GB')
  const [page, setPage] = useState('Sign up')
  const [sent, setSent] = useState()
  // Only the team invite is translated, so every other page stays in English.
  const translated = page === 'Team invite'
  const locale = translated ? language : 'en-GB'

  // A screen reader picks its voice from this.
  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  return (
    <LocaleContext.Provider value={locale}>
      <SchemasProvider
        messages={messages}
        translate={(issue) =>
          t(locale, issue.message, {
            ...issue.params,
            title: issue.params.title && t(locale, issue.params.title),
          })
        }
      >
        <nav>
          {Object.keys(pages).map((name) => (
            <button
              key={name}
              type="button"
              aria-current={name === page ? 'page' : undefined}
              onClick={() => {
                setPage(name)
                setSent(undefined)
              }}
            >
              {name}
            </button>
          ))}
          {translated && (
            <select
              aria-label="Language"
              value={locale}
              onChange={(event) => setLanguage(event.target.value)}
            >
              <option value="en-GB">English</option>
              <option value="nl-NL">Nederlands</option>
            </select>
          )}
        </nav>
        {sent ? (
          <pre ref={focus} tabIndex={-1}>
            {JSON.stringify(sent, null, 2)}
          </pre>
        ) : (
          <main key={page}>{pages[page](setSent)}</main>
        )}
      </SchemasProvider>
    </LocaleContext.Provider>
  )
}
