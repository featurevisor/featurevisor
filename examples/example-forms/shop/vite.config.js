import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const taken = ['ada_l', 'grace']

const cities = {
  nl: ['Amersfoort', 'Amsterdam', 'Rotterdam', 'Utrecht'],
  de: ['Berlin', 'Bonn', 'Hamburg', 'Munich'],
  be: ['Antwerp', 'Bruges', 'Brussels', 'Ghent'],
  ch: ['Basel', 'Bern', 'Geneva', 'Zurich'],
}

// Answers in place of your API while you develop.
const api = {
  name: 'api',
  configureServer(server) {
    server.middlewares.use('/api/usernames', (request, response) => {
      const free = !taken.includes(request.url.slice(1))

      setTimeout(() => response.end(JSON.stringify({ free })), 300)
    })

    server.middlewares.use('/api/cities', (request, response) => {
      const url = new URL(request.url, 'http://localhost')
      const query = url.searchParams.get('q').toLowerCase()
      const found = cities[url.pathname.slice(1)].filter((city) =>
        city.toLowerCase().startsWith(query),
      )

      setTimeout(() => response.end(JSON.stringify(found)), 300)
    })

    // Everything else under /api goes to the handler of src/server.js.
    server.middlewares.use('/api', async (request, response, next) => {
      try {
        const { handle } = await server.ssrLoadModule('/src/server.js')
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)

        const answer = await handle(
          new Request(`http://localhost${request.originalUrl}`, {
            method: request.method,
            headers: request.headers,
            body: chunks.length > 0 ? Buffer.concat(chunks) : undefined,
          }),
        )

        response.statusCode = answer.status
        response.end(await answer.text())
      } catch (error) {
        // Answers 500, where a request would otherwise wait for ever.
        next(error)
      }
    })
  },
}

export default defineConfig({ plugins: [react(), api] })
