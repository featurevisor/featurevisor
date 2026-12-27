export function report({ level, code, message, details }) {
  navigator.sendBeacon(
    '/api/monitoring',
    JSON.stringify({ level, code, message, schema: details?.schemaKey }),
  )
}
