/**
 * Every user x every entity x every operation, taken from the compiled model. What is not in the lists below has to be
 * refused, so an entity or an action that is added later without a restriction turns this red.
 */
import assert from 'node:assert/strict'
import cds from '@sap/cds'
import { before, describe, it } from 'node:test'
import { act, call, choose, db, read, resetData, startOver, type User } from './server.js'

const USERS: User[] = ['clara', 'adam', 'carla', 'sven', 'iris', 'nina', 'stranger', null]
const WORKBENCH = new Set<User>(['clara', 'adam', 'carla', 'sven', 'iris'])

const MAY_READ: Record<string, ReadonlySet<User>> = {
  'ExceptionService.Exceptions': WORKBENCH,
  'ExceptionService.Findings': WORKBENCH,
  'ExceptionService.MatchLines': WORKBENCH,
  'ExceptionService.ResolutionOptions': WORKBENCH,
  'ExceptionService.Decisions': WORKBENCH,
  'ExceptionService.SupplierMessages': WORKBENCH,
  // Names of codes: no business data
  'ExceptionService.Statuses': WORKBENCH,
  'ExceptionService.ResolutionActions': WORKBENCH,
  'ExceptionService.FindingTypes': WORKBENCH,
  'ExceptionService.UnitsOfMeasure': WORKBENCH,
  'ExceptionService.Codes': WORKBENCH,
  'AuditService.AuditLog': new Set<User>(['iris']),
}
const MAY_CALL: Record<string, ReadonlySet<User>> = {
  'ExceptionService.checkIncomingInvoices': new Set<User>(['clara', 'carla']),
  'ExceptionService.Exceptions.analyse': new Set<User>(['clara', 'carla']),
  'ExceptionService.Exceptions.approve': new Set<User>(['clara', 'adam', 'carla']),
  'ExceptionService.Exceptions.sendBack': new Set<User>(['adam', 'carla']),
  'ExceptionService.ResolutionOptions.choose': new Set<User>(['clara', 'carla']),
}
const REFUSED = [401, 403, 404, 405]

interface Exposed {
  name: string
  path: string
  keys: string[]
  actions: string[]
}
const exposed: Exposed[] = []
const unbound: { name: string; path: string }[] = []

async function setUp() {
  await startOver()
  const definitions = Object.values<any>((cds.model as any).definitions)
  for (const definition of definitions) {
    const service = ['ExceptionService', 'AuditService'].find((name) => String(definition.name).startsWith(`${name}.`))
    if (!service) continue
    const local = String(definition.name).slice(service.length + 1).replaceAll('.', '_')
    const path = `/${service === 'AuditService' ? 'audit' : 'exceptions'}/${local}`
    if (definition.kind === 'entity')
      exposed.push({
        name: definition.name,
        path,
        keys: Object.values(definition.keys as Record<string, any>).filter((key) => !key.isAssociation).map((key) => key.name),
        actions: Object.keys(definition.actions ?? {}),
      })
    if (definition.kind === 'action') unbound.push({ name: definition.name, path })
  }
}

const keyOf = (entity: Exposed, row: Record<string, string>) =>
  `(${entity.keys.map((key) => `${key}=${/^[0-9a-f-]{36}$/.test(row[key]!) ? row[key] : `'${row[key]}'`}`).join()})`

describe('Access', () => {
  before(setUp)

  it('is defined for everything the services expose', () => {
    const names = exposed.map((entity) => entity.name).filter((name) => !name.endsWith('.texts'))
    assert.deepEqual(names.sort(), Object.keys(MAY_READ).sort())
    const actions = [...unbound.map((action) => action.name), ...exposed.flatMap((entity) => entity.actions.map((action) => `${entity.name}.${action}`))]
    assert.deepEqual(actions.sort(), Object.keys(MAY_CALL).sort())
  })

  it('to the metadata needs a role', async () => {
    for (const user of USERS) {
      assert.equal((await call(user, 'GET', '/exceptions/$metadata')).status === 200, WORKBENCH.has(user), `${user}`)
      assert.equal((await call(user, 'GET', '/audit/$metadata')).status === 200, user === 'iris', `${user}`)
    }
  })

  it('for reading is as listed, and nothing can be created, changed or deleted by anybody', async (t) => {
    let requests = 0
    for (const entity of exposed) {
      const [row] = await db.all(entity.name)
      assert.ok(row || entity.name.endsWith('.texts'), `${entity.name} has no rows, so nothing would be tested`)
      const single = `${entity.path}${row ? keyOf(entity, row) : `(${entity.keys.map((key) => `${key}='x'`).join()})`}`
      for (const user of USERS) {
        const name = `${user} ${entity.name}`
        const list = await call(user, 'GET', `${entity.path}?$top=1`)
        // Translations are served through the entity they belong to, never by themselves
        const may = MAY_READ[entity.name]?.has(user) ?? false
        assert.equal(list.status === 200, may, `${name} GET ${list.status}`)
        const one = await call(user, 'GET', single)
        if (!may) assert.ok(REFUSED.includes(one.status), `${name} GET one ${one.status}`)
        const ifMatch = { 'if-match': '*' }
        for (const [method, path, body] of [
          ['POST', entity.path, row ?? {}],
          ['PATCH', single, {}],
          ['PUT', single, row ?? {}],
          ['DELETE', single, undefined],
        ] as const) {
          const answer = await call(user, method, path, body, ifMatch)
          assert.ok(REFUSED.includes(answer.status), `${name} ${method} ${answer.status} ${answer.message}`)
          requests += 1
        }
        requests += 2
      }
    }
    t.diagnostic(`${requests} requests: ${USERS.length} users x ${exposed.length} entities x 6 operations`)
    assert.equal(requests, USERS.length * exposed.length * 6)
  })

  it('to actions is as listed', async () => {
    const e = await read('R-26-0003')
    const option = e.options[0]!
    const paths: Record<string, string> = {
      'ExceptionService.checkIncomingInvoices': '/exceptions/checkIncomingInvoices',
      'ExceptionService.ResolutionOptions.choose': `/exceptions/ResolutionOptions(${option.ID})/choose`,
    }
    for (const action of ['analyse', 'approve', 'sendBack']) paths[`ExceptionService.Exceptions.${action}`] = `/exceptions/Exceptions(${e.ID})/${action}`
    for (const [name, allowed] of Object.entries(MAY_CALL))
      for (const user of USERS) {
        // An old version, so that nobody gets further than the door: 412 says that the user was let in
        const answer = await call(user, 'POST', paths[name]!, {}, { 'if-match': 'W/"0"' })
        const isIn = [200, 204, 400, 412].includes(answer.status)
        assert.equal(isIn, allowed.has(user), `${user} ${name}: ${answer.status} ${answer.message}`)
        if (!isIn) assert.ok([401, 403].includes(answer.status), `${user} ${name}: ${answer.status}`)
      }
  })

  it('ends at the company codes of the user, on every path', async () => {
    const german = await read('R-26-0003')
    for (const entity of ['Exceptions', 'Findings', 'MatchLines', 'ResolutionOptions', 'Decisions', 'SupplierMessages']) {
      const { body } = await call('sven', 'GET', `/exceptions/${entity}?$top=1000`)
      const { body: everything } = await call('iris', 'GET', `/exceptions/${entity}?$top=1000`)
      assert.ok(body.value.length > 0 && body.value.length < everything.value.length, entity)
      if (entity === 'Exceptions') assert.ok(body.value.every((row: any) => row.CompanyCode === 'SG10'))
      const own = new Set((await call('sven', 'GET', '/exceptions/Exceptions')).body.value.map((row: any) => row.ID))
      if (body.value[0].exception_ID) assert.ok(body.value.every((row: any) => own.has(row.exception_ID)), entity)
    }
    for (const path of ['', '/findings', '/lines', '/options', '/decisions', '/messages', '/SupplierName'])
      assert.ok([403, 404].includes((await call('sven', 'GET', `/exceptions/Exceptions(${german.ID})${path}`)).status) ||
        (await call('sven', 'GET', `/exceptions/Exceptions(${german.ID})${path}`)).body.value?.length === 0, path)
    assert.equal((await act('sven', 'R-26-0003', 'sendBack', { Note: 'x' })).status, 403)
    assert.equal((await choose('carla', 'R-26-0005', 'ASK_PURCHASING')).status, 403)
  })

  it('to incoming invoices ends there too: a clerk takes in those of the own company codes', async () => {
    await resetData()
    const { body } = await call('carla', 'POST', '/exceptions/checkIncomingInvoices', {})
    assert.equal(body.checked, 10)
    const left = await db.all('ap.IncomingInvoices', { MatchStatus: 'RECEIVED' })
    assert.deepEqual(left.map((row) => row.CompanyCode), ['SG10', 'SG10', 'SG10'])
    await startOver()
  })

  it('does not reach beyond the services through an association', () => {
    // Restrictions of expanded entities are not checked by CAP on Node.js, so every association has to end at an
    // entity that is open to the same people
    for (const entity of exposed) {
      const definition = (cds.model as any).definitions[entity.name]
      for (const element of Object.values<any>(definition.elements)) {
        if (!element.isAssociation || element.name === 'texts' || element.name === 'localized') continue
        const target = String(element.target)
        const readers = MAY_READ[target]
        assert.ok(readers, `${entity.name}.${element.name} leads to ${target}`)
        assert.deepEqual([...readers], [...MAY_READ[entity.name.replace(/\.texts$/, '')]!], `${entity.name}.${element.name}`)
      }
    }
  })

  it('to anything else ends in nothing', async () => {
    for (const path of ['/exceptions/AuditLog', '/exceptions/AgentCheckpoints', '/exceptions/IncomingInvoices', '/exceptions/PostingRequests', '/exceptions/UserAssignments', '/erp', '/erp/PurchaseOrders'])
      assert.equal((await call('carla', 'GET', path)).status, 404, path)
    // CAP leaves an association to an unexposed entity out of the metadata, but still answers a filter across it
    for (const filter of ['invoice/InvoiceGrossAmount gt 0', 'invoice/TaxAmount gt 0'])
      for (const entity of ['SupplierMessages', 'Exceptions'])
        assert.equal((await call('carla', 'GET', `/exceptions/${entity}?$filter=${filter}`)).status, 400, `${entity} ${filter}`)
    const { ProposalDigest, lastDecision } = (await read('R-26-0003')) as any
    assert.deepEqual([ProposalDigest, lastDecision], [undefined, undefined])
  })
})
