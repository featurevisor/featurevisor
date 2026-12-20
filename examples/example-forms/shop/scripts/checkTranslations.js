import { execFileSync } from 'node:child_process'
import { translations } from '../src/i18n.js'

const listed = JSON.parse(
  execFileSync(
    'npx',
    ['featurevisor', 'list', '--schemas', '--messages', '--json'],
    { cwd: '../featurevisor', encoding: 'utf8' },
  ),
)
const isKey = (text) => /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/.test(text)

const keys = new Set([
  ...listed.map(({ message }) => message).filter(isKey),
  ...Object.values(translations).flatMap(Object.keys),
])

let missing = 0
for (const [locale, words] of Object.entries(translations)) {
  for (const key of keys) {
    if (key in words) continue
    console.log(`${locale} lacks ${key}`)
    missing++
  }
}

process.exitCode = missing > 0 ? 1 : 0
