/** Sign in with ChatGPT, against a stand-in for OpenAI's services on this machine. The real service was not called. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { FORMS, readingPrompt } from '../srv/agent/language.js'
import { PlanError, Session } from '../tools/chatgpt/plan.js'

const PLAN_SCOPE = 'chatgpt.tokens.use.direct'
const PROMPT = readingPrompt([{ subject: 'S', body: 'B' }])
const keys = await generateKeyPair('RS256')
const others = await generateKeyPair('RS256')

let server: Server
let url = ''
/** What the stand-in saw, and how it is told to behave */
let seen: { path: string; fields: Record<string, any>; token?: string }[]
let state: { number: number; access: string; refresh: string; scope: string; claims: object; foreignKey: boolean; status: number; code: string; events: object[] }
let asked: URLSearchParams

async function tokens(clientId: string) {
  state.number += 1
  state.access = `access-secret-${state.number}`
  state.refresh = `refresh-secret-${state.number}`
  const claims = { nonce: asked.get('nonce'), ...state.claims }
  const id = new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(url).setAudience(clientId).setSubject('user-1').setIssuedAt().setExpirationTime('10m')
  const id_token = await id.sign((state.foreignKey ? others : keys).privateKey)
  return { access_token: state.access, refresh_token: state.refresh, id_token, expires_in: 3600, scope: state.scope }
}

async function answer(path: string, fields: Record<string, any>, token: string | undefined): Promise<[number, unknown]> {
  if (path === '/.well-known/openid-configuration') return [200, { issuer: url, jwks_uri: `${url}/jwks`, revocation_endpoint: `${url}/revoke` }]
  if (path === '/jwks') return [200, { keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'k1', alg: 'RS256' }] }]
  if (path === '/revoke') return [200, {}]
  if (path === '/token') {
    if (fields.grant_type === 'refresh_token') return fields.refresh_token === state.refresh ? [200, await tokens(fields.client_id)] : [400, { error: 'refresh_token_reused' }]
    const proof = createHash('sha256').update(fields.code_verifier).digest('base64url')
    return proof === asked.get('code_challenge') && fields.redirect_uri === asked.get('redirect_uri') ? [200, await tokens(fields.client_id)] : [400, { error: 'invalid_grant' }]
  }
  if (token !== `Bearer ${state.access}`) return [401, { error: { code: 'invalid_api_key' } }]
  if (path === '/v1/models') return [200, { models: [{ slug: 'gpt-9-max' }, { slug: 'gpt-9-lab-sol', visibility: 'hide' }, { slug: 'gpt-9-sol', visibility: 'list' }] }]
  if (state.status !== 200) return [state.status, { error: { code: state.code } }]
  return [200, state.events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')]
}

before(async () => {
  server = createServer((request, response) => {
    let text = ''
    request.on('data', (chunk: Buffer) => (text += chunk.toString()))
    request.on('end', () => {
      const fields = (text.startsWith('{') ? JSON.parse(text) : Object.fromEntries(new URLSearchParams(text))) as Record<string, any>
      const token = request.headers.authorization
      seen.push({ path: request.url!, fields, ...(token && { token }) })
      void answer(request.url!, fields, token).then(([status, body]) => {
        response.writeHead(status)
        response.end(typeof body === 'string' ? body : JSON.stringify(body))
      })
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
after(() => server.close())
beforeEach(() => {
  seen = []
  state = {
    number: 0, access: '', refresh: '', scope: `openid ${PLAN_SCOPE}`, claims: {}, foreignKey: false, status: 200, code: '',
    events: [{ type: 'response.output_text.delta', delta: '{"a":' }, { type: 'response.output_text.delta', delta: '1}' }, { type: 'response.completed' }],
  }
})

const session = () =>
  new Session(join(mkdtempSync(join(tmpdir(), 'iec-plan-')), 'home', 'chatgpt.json'), { issuer: url, authorize: `${url}/authorize`, token: `${url}/token`, api: `${url}/v1` }, [0])

/** What the browser of the person does: it comes back to the listener with a code */
const browser = (change: Record<string, string> = {}) => (address: string) => {
  asked = new URL(address).searchParams
  const back = new URLSearchParams({ code: 'code-1', state: asked.get('state')!, client_id: 'issued-1', ...change })
  void fetch(`${asked.get('redirect_uri')}?${back.toString()}`)
}
const login = (at: Session, open = browser(), agree = true) => at.login({ open, say: () => undefined, agree: () => Promise.resolve(agree), patience: 1500 })
const paths = () => seen.map(({ path }) => path)

describe('Signing in with ChatGPT', () => {
  it('registers this app and keeps the result for its owner only', async () => {
    const at = session()
    await login(at)
    assert.equal(asked.get('client_id'), 'dynamic_agent_client')
    assert.equal(asked.get('agent_name_hint'), 'Invoice Exceptions Workbench')
    assert.ok(asked.get('redirect_uri')!.startsWith('http://127.0.0.1:'))
    assert.equal(seen.find(({ path }) => path === '/token')!.fields.client_id, 'issued-1')
    assert.equal(statSync(at.file).mode & 0o777, 0o600)
    await login(at)
    assert.equal(asked.get('client_id'), 'issued-1', 'the registration is used again')
  })

  it('does nothing without a yes', async () => {
    const at = session()
    await assert.rejects(login(at, () => assert.fail('opened'), false), /Not agreed/)
    assert.equal(await at.read(), undefined)
  })

  const refused: [string, () => void, Record<string, string>, RegExp][] = [
    ['another nonce', () => (state.claims = { nonce: 'other' }), {}, /could not be verified/],
    ['a foreign signature', () => (state.foreignKey = true), {}, /could not be verified/],
    ['a declined sign-in', () => undefined, { error: 'access_denied' }, /declined/],
    ['no registration', () => undefined, { client_id: 'dynamic_agent_client' }, /another registration/],
    ['an answer to another attempt', () => undefined, { state: 'other' }, /No answer came/],
  ]
  for (const [what, prepare, change, message] of refused)
    it(`is not taken in by ${what}`, async () => {
      prepare()
      const at = session()
      await assert.rejects(login(at, browser(change)), message)
      assert.equal(await at.read(), undefined)
    })

  it('says so if the use of the plan was not allowed', async () => {
    state.scope = 'openid'
    const at = session()
    await assert.rejects(login(at), /not allowed/)
    await assert.rejects(at.token(), /Not signed in/)
  })

  it('ends at both sides', async () => {
    const at = session()
    await login(at)
    assert.equal(await at.logout(), true)
    assert.equal(seen.at(-1)!.fields.token, 'refresh-secret-1')
    assert.ok(!readFileSync(at.file, 'utf8').includes('secret'))
  })
})

describe('A request on the plan', () => {
  const ask = (at: Session) => at.ask('gpt-9-sol', PROMPT, 'read', FORMS.read)

  it('has the prompt, the form of the answer, and nothing this route refuses', async () => {
    const at = session()
    await login(at)
    assert.equal(await at.model(), 'gpt-9-sol')
    assert.equal(await ask(at), '{"a":1}')
    const { fields } = seen.at(-1)!
    assert.deepEqual(Object.keys(fields).sort(), ['input', 'instructions', 'model', 'store', 'stream', 'text'])
    assert.equal(fields.instructions, PROMPT.system)
    assert.equal(fields.store, false)
    assert.equal(fields.text.format.schema.additionalProperties, false)
  })

  it('renews a token before its time is up, and one that is refused once', async () => {
    const at = session()
    await login(at)
    const saved = (await at.read())!
    writeFileSync(at.file, JSON.stringify({ ...saved, tokens: { ...saved.tokens, expiresAt: Date.now() + 1000 } }))
    seen = []
    await ask(at)
    assert.deepEqual(paths(), ['/token', '/v1/responses'])
    seen = []
    state.access = 'taken back'
    await ask(at)
    assert.deepEqual(paths(), ['/v1/responses', '/token', '/v1/responses'])
    seen = []
    state.status = 401
    await assert.rejects(ask(at), PlanError)
    assert.deepEqual(paths(), ['/v1/responses', '/token', '/v1/responses'])
  })

  it('forgets a refresh token that is used up', async () => {
    const at = session()
    await login(at)
    state.refresh = state.access = 'another'
    await assert.rejects(ask(at), /no longer valid/)
    assert.equal((await at.read())!.tokens, undefined)
    assert.equal((await at.read())!.clientId, 'issued-1')
  })

  it('counts only if it was answered to the end', async () => {
    const at = session()
    await login(at)
    state.events = [{ type: 'response.output_text.delta', delta: 'half' }]
    await assert.rejects(ask(at), /broke off/)
    state.events = [{ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } }]
    await assert.rejects(ask(at), /usage limit/)
    state.status = 429
    state.code = 'subscription_sharing_usage_limit_exceeded'
    await assert.rejects(ask(at), /usage limit/)
  })
})
