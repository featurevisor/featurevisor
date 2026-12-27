// Stands in for your database.
export const db = {
  usernames: new Set(['ada_l', 'grace']),
  emails: new Set(['user-1@example.com']),
  async hasUsername(username) {
    return this.usernames.has(username)
  },
  // Two unique keys, each of which can refuse the account.
  async addAccount({ email, username }) {
    if (this.emails.has(email)) return { taken: 'email' }
    if (this.usernames.has(username)) return { taken: 'username' }

    this.emails.add(email)
    this.usernames.add(username)

    return { id: this.emails.size }
  },
}
