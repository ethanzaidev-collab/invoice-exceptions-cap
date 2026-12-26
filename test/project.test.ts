/** Files that are only looked at by tools this project does not have: do they fit the model, and each other? */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import cds from '@sap/cds'
import { parse } from 'yaml'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const file = (path: string) => readFileSync(join(ROOT, path), 'utf8')
const json = (path: string) => JSON.parse(file(path)) as Record<string, any>
const cdsAny = cds as any
const loadModel = () => cds.load(['db', 'srv', 'app'].map((folder) => join(ROOT, folder)))

describe('xs-security.json', () => {
  it('has a scope and a role template for each role of the model, and no other', () => {
    const cli = join(ROOT, 'node_modules/@sap/cds-dk/bin/cds.js')
    const output = execFileSync(process.execPath, [cli, 'compile', 'srv', '--to', 'xsuaa'], { cwd: ROOT, encoding: 'utf8' })
    const fromModel = JSON.parse(output) as Record<string, any>
    const security = json('xs-security.json')
    const names = (list: { name: string }[]) => list.map((entry) => entry.name).sort()
    assert.deepEqual(names(security.scopes), names(fromModel.scopes))
    assert.deepEqual(names(security.attributes), names(fromModel.attributes))
    const templates = security['role-templates'] as any[]
    assert.deepEqual(names(templates), ['APApprover', 'APAuditor', 'APClerk'])
    // Without the company code a role would open nothing, because the services filter by it
    for (const template of templates) assert.deepEqual([template['scope-references'], template['attribute-references']], [[`$XSAPPNAME.${template.name}`], ['CompanyCode']])
    assert.equal(security.attributes[0].valueRequired, true)
  })
})

describe('mta.yaml', () => {
  const mta = parse(file('mta.yaml')) as { modules: any[]; resources: any[]; [key: string]: any }
  it('requires only what it provides', () => {
    const provided = new Set([...mta.resources.map((r) => r.name), ...mta.modules.flatMap((m) => (m.provides ?? []).map((p: any) => p.name))])
    for (const part of [...mta.modules, ...mta.resources]) for (const { name } of part.requires ?? []) assert.ok(provided.has(name), name)
  })
  it('points to files that are there', () => {
    assert.ok(existsSync(join(ROOT, mta.resources.find((r) => r.parameters.service === 'xsuaa').parameters.path)))
    for (const module of mta.modules) if (!String(module.path).startsWith('gen/')) assert.ok(existsSync(join(ROOT, module.path, 'package.json')), module.path)
  })
  it('sends the app router\'s requests to the service it is connected to', () => {
    const destination = mta.modules.find((m) => m.type === 'approuter.nodejs').requires.find((r: any) => r.group === 'destinations').properties.name
    const routes = json('.deploy/app-router/xs-app.json').routes as any[]
    assert.deepEqual(routes.filter((route) => route.destination).map((route) => route.destination), [destination])
    assert.ok(routes.every((route) => route.authenticationType === 'xsuaa'))
  })
})

describe('Settings for production', () => {
  it('have no demo users, no local database and no ERP stand-in', () => {
    const production = json('package.json').cds.requires['[production]']
    assert.deepEqual(production, { db: { kind: 'hana' }, auth: 'xsuaa', erp: false })
  })
})

describe('The user interface', () => {
  it('has a label for every key it uses, and uses every label it has', () => {
    const labels = new Set([...file('_i18n/i18n.properties').matchAll(/^(\w+)=/gm)].map((match) => match[1]!))
    const used = new Set([...`${file('app/exceptions/annotations.cds')}${file('srv/exception-service.cds')}`.matchAll(/\{i18n>(\w+)\}/g)].map((match) => match[1]!))
    assert.deepEqual([...used].filter((key) => !labels.has(key)), [])
    assert.deepEqual([...labels].filter((key) => !used.has(key)), [])
  })
  it('is described by annotations that all find their target', async () => {
    const messages: any[] = []
    cdsAny.compile.to.edmx(await loadModel(), { service: 'ExceptionService', messages, odataVersion: 'v4' })
    assert.deepEqual(messages.filter((message) => message.severity !== 'Info').map(String), [])
  })
  it('holds no code of its own, and loads nothing but SAPUI5 from elsewhere', () => {
    const files = readdirSync(join(ROOT, 'app/exceptions/webapp'), { recursive: true }).map(String)
    assert.deepEqual(files.filter((name) => /\.(js|ts|html)$/.test(name)).sort(), ['Component.js', 'index.html'])
    const addresses = [...file('app/exceptions/webapp/index.html').matchAll(/https?:\/\/[^"']+/g)].map((match) => match[0])
    assert.deepEqual(addresses, ['https://ui5.sap.com/1.148.15/resources/sap-ui-core.js'])
  })
})

describe('Codes the program writes', () => {
  it('all have a name in the lists', async () => {
    const codes = (path: string) => file(path).trim().split('\n').slice(1).map((line) => line.split(',')[0]!)
    const source = readdirSync(join(ROOT, 'srv'), { recursive: true }).map(String).filter((name) => name.endsWith('.ts')).map((name) => file(join('srv', name))).join('\n')
    const { ACTIONS, LETTER_CATEGORIES } = await import('../srv/domain/resolution.js')
    assert.deepEqual(codes('db/data/ap-ResolutionActions.csv').sort(), [...ACTIONS].sort())
    for (const category of LETTER_CATEGORIES) assert.ok(codes('db/data/ap-Codes.csv').includes(category), category)
    for (const status of codes('db/data/ap-Statuses.csv')) assert.ok(source.includes(`'${status}'`), `${status} is never used`)
    for (const type of codes('db/data/ap-FindingTypes.csv')) assert.ok(source.includes(`'${type}'`), `${type} is never found`)
  })
})
