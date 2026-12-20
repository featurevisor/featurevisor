// Stands in for your database.
export const db = {
  usernames: new Set(['ada_l', 'grace']),
  emails: new Set(['user-1@example.com']),
  async hasUsername(username) {
    return this.usernames.has(username)
  },
  // Answers nothing when a unique key refuses the email.
  async addAccount({ email, username }) {
    if (this.emails.has(email)) return undefined

    this.emails.add(email)
    this.usernames.add(username)

    return this.emails.size
  },
}
