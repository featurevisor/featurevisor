import { createContext, useContext } from 'react'

export const translations = {
  'en-GB': {
    'errors.required': '{title} is required',
    'errors.maxLength': '{title} can have up to {maxLength} characters',
    'errors.email.pattern': 'Enter an email such as user-1@example.com',
    'errors.couldNotCheck':
      '{title} could not be checked. Try again in a moment',
    'errors.unavailable':
      'This form is not available right now. Try again later',
    'teamInvites.title': 'Invite your team',
    'teamInvites.submit': 'Send invites',
    'teamInvites.invites.title': 'Invites',
    'teamInvites.invites.minItems': 'Invite at least one person',
    'teamInvites.invites.maxItems':
      'Your plan invites up to {maxItems} people at a time',
    'teamInvites.invite.row': 'Invite {n}',
    'teamInvites.email.title': 'Email address',
    'teamInvites.name.title': 'Name',
    'teamInvites.name.required': 'An admin needs a name',
    'teamInvites.role.title': 'Role',
    'teamInvites.role.member': 'Member',
    'teamInvites.role.admin': 'Admin',
    'teamInvites.note.title': 'A note for them',
    'teamInvites.note.help': 'They read this in the invitation',
    'form.continue': 'Continue',
    'form.loading': 'Loading…',
    'form.choose': 'Choose',
    'form.add': 'Add',
    'form.remove': 'Remove',
    'form.moveUp': 'Move up',
    'form.moveDown': 'Move down',
    'form.count': '{count} of {maxItems}',
    'form.toFix': '{count} to fix before you go on',
    'form.sending': 'Sending…',
  },
  'nl-NL': {
    'errors.required': '{title} is verplicht',
    'errors.maxLength': '{title} mag maximaal {maxLength} tekens hebben',
    'errors.email.pattern': 'Vul een e-mailadres in, zoals user-1@example.com',
    'errors.couldNotCheck':
      '{title} kon niet worden gecontroleerd. Probeer het zo opnieuw',
    'errors.unavailable':
      'Dit formulier is nu niet beschikbaar. Probeer het later opnieuw',
    'teamInvites.title': 'Nodig je team uit',
    'teamInvites.submit': 'Uitnodigingen versturen',
    'teamInvites.invites.title': 'Uitnodigingen',
    'teamInvites.invites.minItems': 'Nodig minstens één persoon uit',
    'teamInvites.invites.maxItems':
      'Met je abonnement nodig je maximaal {maxItems} mensen tegelijk uit',
    'teamInvites.invite.row': 'Uitnodiging {n}',
    'teamInvites.email.title': 'E-mailadres',
    'teamInvites.name.title': 'Naam',
    'teamInvites.name.required': 'Een beheerder heeft een naam nodig',
    'teamInvites.role.title': 'Rol',
    'teamInvites.role.member': 'Lid',
    'teamInvites.role.admin': 'Beheerder',
    'teamInvites.note.title': 'Een bericht voor hen',
    'teamInvites.note.help': 'Ze lezen dit in de uitnodiging',
    'form.continue': 'Verder',
    'form.loading': 'Laden…',
    'form.choose': 'Kies',
    'form.add': 'Toevoegen',
    'form.remove': 'Verwijderen',
    'form.moveUp': 'Omhoog',
    'form.moveDown': 'Omlaag',
    'form.count': '{count} van {maxItems}',
    'form.toFix': '{count} te herstellen voordat je verdergaat',
    'form.sending': 'Versturen…',
  },
}

// A key nobody translated comes back as it is, and so does text.
export function t(locale, key = '', params = {}) {
  const text = String(translations[locale]?.[key] ?? key)

  return text.replace(/\{(\w+)\}/g, (found, name) =>
    String(params[name] ?? found),
  )
}

export const LocaleContext = createContext('en-GB')

export const useLocale = () => useContext(LocaleContext)

export function useT() {
  const locale = useLocale()

  return (key, params) => t(locale, key, params)
}
