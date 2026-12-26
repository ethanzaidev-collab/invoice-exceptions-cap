/**
 * The app for the demo film, with a real model on your own ChatGPT plan:
 *
 *     npm run plan login
 *     npx tsx tools/demo/serve.ts        the app on port 8304, empty: nothing is checked before somebody asks
 *
 * The app itself knows nothing of a plan. It speaks to an OpenAI address, and here that is a small bridge on this
 * machine, which passes each request on through the sign-in of tools/chatgpt. It is for you alone, while you record.
 */
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { Session } from '../chatgpt/plan.js'

const PORT = 8304
const BRIDGE = 8302
const root = fileURLToPath(new URL('../..', import.meta.url))
const session = new Session()
const model = await session.model()
const key = randomBytes(24).toString('hex')
let requests = 0

interface Request {
  messages: { role: string; content: string }[]
  response_format: { json_schema: { name: string; schema: object } }
}

const bridge = createServer((request, response) => {
  let text = ''
  request.on('data', (chunk: Buffer) => (text += chunk.toString()))
  request.on('end', () => {
    const reply = (status: number, body: object) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify(body))
    }
    if (request.headers.authorization !== `Bearer ${key}` || request.url !== '/v1/chat/completions') return reply(404, {})
    const { messages, response_format } = JSON.parse(text) as Request
    // The instructions come as "system" or, for newer models, as "developer". Without them the answers still look fine.
    const part = (...roles: string[]) => messages.filter(({ role }) => roles.includes(role)).map(({ content }) => content).join('\n\n')
    const prompt = { system: part('system', 'developer'), user: part('user') }
    if (!prompt.system || !prompt.user) return reply(400, { error: { message: 'The instructions or the input are missing.' } })
    const { name, schema } = response_format.json_schema
    session.ask(model, prompt, name, schema).then(
      (content) => {
        requests += 1
        console.log(`request ${requests}: ${name} ${content.replace(/\s+/g, ' ')}`)
        reply(200, { id: `plan-${requests}`, object: 'chat.completion', created: 0, model, choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content, refusal: null } }] })
      },
      (error: unknown) => {
        console.log(`failed: ${(error as Error).message}`)
        reply(503, { error: { message: 'The plan did not answer.' } })
      }
    )
  })
})
await new Promise<void>((resolve) => bridge.listen(BRIDGE, '127.0.0.1', resolve))

const cds = fileURLToPath(new URL('../../node_modules/@sap/cds-dk/bin/cds.js', import.meta.url))
const env = { ...process.env, LLM_PROVIDER: 'openai', LLM_MODEL: model, OPENAI_API_KEY: key, OPENAI_BASE_URL: `http://127.0.0.1:${BRIDGE}/v1` }
const app = spawn(process.execPath, ['--import', 'tsx', cds, 'serve', '--port', String(PORT)], { cwd: root, env, stdio: 'inherit' })
app.on('exit', (code) => process.exit(code ?? 0))
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => app.kill())
