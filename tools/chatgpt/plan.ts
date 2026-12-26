/**
 * Sign in with ChatGPT: lets the evaluation and the recording of the demo run on your own ChatGPT plan instead of an API key.
 *
 *     npm run plan login | status | models | logout
 *
 * This is OpenAI's sign-in for open-source apps. The first one registers this copy of the app as an agent that you name
 * and approve in the browser. OpenAI's terms (https://openai.com/policies/sign-in-with-chatgpt-terms/) say that a plan
 * serves the person who signed in, in the app they connected, and that automated requests need their express consent.
 * So this is a tool beside the app and not one of its settings: the workbench itself, which serves a whole department,
 * cannot run on a plan and needs an API key.
 *
 * What is kept is in ~/.config/invoice-exceptions-cap/chatgpt.json, for its owner only; treat it like a password.
 * A refresh token works once, so run one command at a time. No token appears in a message or an error.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { createRemoteJWKSet, jwtVerify } from 'jose'

export const OPENAI = {
  issuer: 'https://auth.openai.com',
  authorize: 'https://auth.openai.com/api/accounts/authorize',
  token: 'https://auth.openai.com/api/accounts/oauth/token',
  /** Where requests go, and what the token is for */
  api: 'https://api.openai.com/v1',
}
export type Services = typeof OPENAI

export const APP_NAME = 'Invoice Exceptions Workbench'
export const USAGE_PAGE = 'https://chatgpt.com/settings/usage'
export const CONSENT =
  `${APP_NAME}: with this sign-in, "npm run eval" sends up to 140 requests on its own that count against your ChatGPT plan,\n` +
  'one for each invented supplier message or draft, and recording the demo film (tools/demo) about 20 for each take.\n' +
  'Nothing else uses it, and only you can use it, on this computer.'
const PLAN_SCOPE = 'chatgpt.tokens.use.direct'
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`
const NOT_REGISTERED = 'dynamic_agent_client'
const CALLBACK = '/auth/callback'
const PORTS = [1455, 1456, 1457, 1458, 1459, 1460]
const RENEW_BEFORE = 5 * 60_000
const SIGN_IN = 'Run: npm run plan login'
/** These say that the refresh token is of no use any more. After anything else it is kept. */
const LOST = new Set(['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired', 'refresh_token_invalidated', 'refresh_token_reused'])
const REASONS: Record<string, string> = {
  subscription_sharing_usage_limit_exceeded: `The usage limit of the ChatGPT plan is reached. See ${USAGE_PAGE}`,
  subscription_sharing_user_not_eligible: 'ChatGPT plan usage is not available for this account.',
  subscription_sharing_unsupported_capability: 'ChatGPT plan usage does not support this request or model.',
}

/** The message can be shown as it is. */
export class PlanError extends Error {}

interface Saved {
  hostId: string
  clientId?: string
  subject?: string
  model?: string
  tokens?: { access: string; refresh: string; expiresAt: number }
}
interface TokenAnswer {
  access_token?: string
  refresh_token?: string
  id_token?: string
  expires_in?: number
  scope?: string
  error?: string | { code?: string }
}

const secret = () => randomBytes(32).toString('base64url')
const codeOf = (body: unknown): string => {
  const error = (body as TokenAnswer | null)?.error
  return typeof error === 'string' ? error : (error?.code ?? '')
}

async function send(url: string, init: RequestInit = {}): Promise<{ status: number; body: unknown }> {
  let response: Response
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })
  } catch {
    throw new PlanError('OpenAI could not be reached.')
  }
  return { status: response.status, body: await response.json().catch(() => ({})) }
}
const post = (url: string, fields: Record<string, string>) => send(url, { method: 'POST', body: new URLSearchParams(fields) })

async function listen(server: Server, ports: readonly number[]): Promise<number> {
  for (const port of ports) {
    const free = await new Promise<boolean>((resolve) => {
      server.once('error', () => resolve(false))
      server.listen(port, '127.0.0.1', () => resolve(true))
    })
    const address = server.address()
    if (free && address && typeof address === 'object') return address.port
  }
  throw new PlanError(`None of the ports ${ports[0]} to ${ports.at(-1)} is free for the answer of the browser.`)
}

export interface LoginOptions {
  open: (url: string) => void
  say: (text: string) => void
  /** Shown what the plan will be used for. Without a yes nothing is opened and nothing is saved. */
  agree: (text: string) => Promise<boolean>
  patience?: number
}

export class Session {
  constructor(
    readonly file = join(process.env.IEC_CHATGPT_HOME ?? join(homedir(), '.config', 'invoice-exceptions-cap'), 'chatgpt.json'),
    readonly services: Services = OPENAI,
    readonly ports: readonly number[] = PORTS
  ) {}

  async read(): Promise<Saved | undefined> {
    try {
      return JSON.parse(await readFile(this.file, 'utf8')) as Saved
    } catch {
      return undefined
    }
  }

  async #write(saved: Saved): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 })
    const draft = `${this.file}.${randomUUID()}`
    await writeFile(draft, JSON.stringify(saved, null, 1), { mode: 0o600, flag: 'wx' })
    await rename(draft, this.file)
  }

  async login({ open, say, agree, patience = 10 * 60_000 }: LoginOptions): Promise<void> {
    if (!(await agree(CONSENT))) throw new PlanError('Not agreed, so nothing was changed.')
    const { services } = this
    const saved: Saved = (await this.read()) ?? { hostId: `urn:uuid:${randomUUID()}` }
    const [state, nonce, verifier] = [secret(), secret(), secret()]

    let accept!: (answer: URLSearchParams) => void
    const answered = new Promise<URLSearchParams>((resolve) => (accept = resolve))
    // Only an answer that carries this attempt's state counts; anything else that knocks is turned away
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const ours = url.pathname === CALLBACK && url.searchParams.get('state') === state
      if (ours) accept(url.searchParams)
      response.writeHead(ours ? 200 : 404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', connection: 'close' })
      response.end(ours ? `${APP_NAME}: you can close this page and go back to the terminal.` : 'Nothing here.')
    })
    const redirect = `http://127.0.0.1:${await listen(server, this.ports)}${CALLBACK}`
    const query = new URLSearchParams({
      client_id: saved.clientId ?? NOT_REGISTERED,
      ...(saved.clientId ? {} : { agent_name_hint: APP_NAME }),
      ext_agent_host_id: saved.hostId,
      response_type: 'code',
      redirect_uri: redirect,
      scope: SCOPES,
      resource: OPENAI.api,
      state,
      nonce,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })
    let timer: NodeJS.Timeout | undefined
    let answer: URLSearchParams | undefined
    try {
      const address = `${services.authorize}?${query.toString()}`
      say(`Continue with ChatGPT in your browser. If it does not open, go to:\n\n${address}\n`)
      open(address)
      const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), patience)))
      answer = await Promise.race([answered, late])
    } finally {
      clearTimeout(timer)
      server.close()
    }
    if (!answer) throw new PlanError('No answer came from the browser in time. Run the login again.')
    if (answer.get('error')) throw new PlanError(answer.get('error') === 'access_denied' ? 'The sign-in was declined in the browser.' : 'The sign-in failed in the browser.')
    const issued = answer.get('client_id')
    const clientId = saved.clientId ?? issued
    if (!clientId || clientId === NOT_REGISTERED || (issued && issued !== clientId)) throw new PlanError('The sign-in came back for another registration. Nothing was saved.')

    const { status, body } = await post(services.token, {
      grant_type: 'authorization_code',
      client_id: clientId,
      code: answer.get('code') ?? '',
      code_verifier: verifier,
      redirect_uri: redirect,
      resource: OPENAI.api,
    })
    const tokens = body as TokenAnswer
    if (status !== 200 || !tokens.access_token || !tokens.id_token) throw new PlanError(`The sign-in could not be completed (HTTP ${status}). Run the login again.`)
    const subject = await this.#whoSignedIn(tokens.id_token, clientId, nonce)
    if (saved.subject && saved.subject !== subject) throw new PlanError(`This is another ChatGPT account than before. To change accounts, delete ${this.file} first.`)
    const allowed = (tokens.scope ?? '').split(' ').includes(PLAN_SCOPE) && tokens.refresh_token
    await this.#write({
      hostId: saved.hostId,
      clientId,
      subject,
      ...(allowed && { tokens: { access: tokens.access_token, refresh: tokens.refresh_token!, expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000 } }),
    })
    if (!allowed) throw new PlanError('You are signed in, but the use of your plan was not allowed. Run the login again and allow it.')
  }

  async #whoSignedIn(idToken: string, audience: string, nonce: string): Promise<string> {
    const { issuer } = this.services
    const { body } = await send(`${issuer}/.well-known/openid-configuration`)
    const { jwks_uri, issuer: named } = body as { jwks_uri?: string; issuer?: string }
    try {
      if (named !== issuer || !jwks_uri) throw new Error('not the configuration of this issuer')
      const { payload } = await jwtVerify(idToken, createRemoteJWKSet(new URL(jwks_uri)), {
        issuer,
        audience,
        algorithms: ['RS256', 'PS256', 'ES256'],
        requiredClaims: ['sub', 'exp', 'iat'],
      })
      if (payload.nonce === nonce) return payload.sub!
    } catch {
      // Which check failed is of no use to whoever reads the message
    }
    throw new PlanError('The identity that came back could not be verified. Nothing was saved.')
  }

  /** A token that is good now. `refused` is one the API has just turned down although its time was not up. */
  async token(refused?: string): Promise<string> {
    const saved = await this.read()
    if (!saved?.tokens || !saved.clientId) throw new PlanError(`Not signed in with ChatGPT. ${SIGN_IN}`)
    const { access, refresh, expiresAt } = saved.tokens
    if (access !== refused && expiresAt - Date.now() > RENEW_BEFORE) return access
    const { status, body } = await post(this.services.token, { grant_type: 'refresh_token', client_id: saved.clientId, refresh_token: refresh, resource: OPENAI.api })
    const answer = body as TokenAnswer
    if (status === 200 && answer.access_token) {
      // The old refresh token is used up: the new one is saved before anything else happens
      await this.#write({ ...saved, tokens: { access: answer.access_token, refresh: answer.refresh_token ?? refresh, expiresAt: Date.now() + (answer.expires_in ?? 3600) * 1000 } })
      return answer.access_token
    }
    if (!LOST.has(codeOf(answer))) throw new PlanError(`The sign-in could not be renewed just now (HTTP ${status}).`)
    const { tokens: _, ...rest } = saved
    await this.#write(rest)
    throw new PlanError(`The sign-in with ChatGPT is no longer valid. ${SIGN_IN}`)
  }

  async models(): Promise<string[]> {
    const { status, body } = await send(`${this.services.api}/models`, { headers: { authorization: `Bearer ${await this.token()}` } })
    const { models } = body as { models?: { slug?: string; visibility?: string }[] }
    if (status !== 200 || !Array.isArray(models)) throw new PlanError(`The list of models could not be read (HTTP ${status}).`)
    return models.flatMap(({ slug, visibility }) => (slug && (visibility ?? 'list') === 'list' ? [slug] : []))
  }

  /** LLM_MODEL, or a middle tier: the flagship is listed first and uses up a plan several times faster. */
  async model(): Promise<string> {
    if (process.env.LLM_MODEL) return process.env.LLM_MODEL
    const available = await this.models()
    const model = available.find((name) => name.endsWith('-sol')) ?? available.find((name) => name.endsWith('-terra')) ?? available[0]
    if (!model) throw new PlanError('This account lists no model that can be used on its plan.')
    return model
  }

  /** Whether OpenAI confirmed it. The registration is kept for the next sign-in. */
  async logout(): Promise<boolean> {
    const saved = await this.read()
    if (!saved?.tokens) return true
    let ended = false
    try {
      const { body } = await send(`${this.services.issuer}/.well-known/openid-configuration`)
      const { revocation_endpoint: url } = body as { revocation_endpoint?: string }
      if (url) ended = (await post(url, { token: saved.tokens.refresh, token_type_hint: 'refresh_token', client_id: saved.clientId! })).status === 200
    } catch {
      // Forgotten here either way; the caller says that it was not confirmed
    }
    const { tokens: _, ...rest } = saved
    await this.#write(rest)
    return ended
  }

  /** One request. This route takes a narrow one: streamed, nothing stored, no cap on the length. */
  async ask(model: string, prompt: { system: string; user: string }, name: string, schema: object): Promise<string> {
    const body = JSON.stringify({
      model,
      instructions: prompt.system,
      input: [{ role: 'user', content: prompt.user }],
      text: { format: { type: 'json_schema', name, schema, strict: true } },
      store: false,
      stream: true,
    })
    let token = await this.token()
    for (let renewed = false; ; renewed = true) {
      let response: Response
      try {
        response = await fetch(`${this.services.api}/responses`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'text/event-stream' },
          body,
          signal: AbortSignal.timeout(120_000),
        })
      } catch {
        throw new PlanError('OpenAI could not be reached.')
      }
      if (response.status === 401 && !renewed) {
        token = await this.token(token)
        continue
      }
      if (!response.ok) {
        const code = codeOf(await response.json().catch(() => ({})))
        throw new PlanError(REASONS[code] ?? `ChatGPT plan usage refused the request (HTTP ${response.status}).`)
      }
      return finished(await response.text())
    }
  }
}

/** The text of a stream that ran to its end. Half an answer is an error. */
export function finished(stream: string): string {
  let text = ''
  for (const line of stream.split('\n')) {
    if (!line.startsWith('data:') || line.slice(5).trim() === '[DONE]') continue
    const event = JSON.parse(line.slice(5)) as { type?: string; delta?: string; response?: { error?: { code?: string } }; code?: string }
    if (event.type === 'response.output_text.delta') text += event.delta ?? ''
    if (event.type === 'response.completed') return text
    if (event.type === 'response.failed' || event.type === 'response.incomplete' || event.type === 'error')
      throw new PlanError(REASONS[event.response?.error?.code ?? event.code ?? ''] ?? 'The model did not finish its answer.')
  }
  throw new PlanError('The answer broke off.')
}
