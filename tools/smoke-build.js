/**
 * Looks at what `npm run build` made, and starts the compiled server from gen/srv, without TypeScript tooling.
 * It runs with NODE_ENV=production, but on SQLite, with demo users and the ERP stand-in: there is no SAP BTP here.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const srv = join(ROOT, 'gen/srv')
const cds = join(ROOT, 'node_modules/@sap/cds/bin/serve.js')
const PORT = 8302

for (const file of ['package.json', 'package-lock.json', 'srv/csn.json', 'srv/server.js', 'srv/exception-service.js', 'srv/agent/graph.js', 'srv/erp/stand-in.js', '_i18n/messages.properties'])
  assert.ok(existsSync(join(srv, file)), `gen/srv/${file} is missing`)
const artifacts = readdirSync(join(ROOT, 'gen/db/src/gen'), { recursive: true }).map(String)
const tables = artifacts.filter((name) => name.endsWith('.hdbtable'))
const views = artifacts.filter((name) => name.endsWith('.hdbview'))
assert.ok(tables.some((name) => name.includes('InvoiceExceptions')) && views.length > 0)
assert.ok(!artifacts.some((name) => /IncomingInvoices.*\.csv|PurchaseOrders.*\.csv/.test(name)), 'demo data must not be deployed')
console.log(`gen/db: ${tables.length} HANA tables, ${views.length} views, no demo data`)

function start(config) {
  const child = spawn(process.execPath, [cds, 'all', '--port', String(PORT)], {
    cwd: srv,
    env: { ...process.env, NODE_ENV: 'production', CDS_CONFIG: JSON.stringify(config) },
  })
  let output = ''
  child.stdout.on('data', (chunk) => (output += chunk))
  child.stderr.on('data', (chunk) => (output += chunk))
  const listening = new Promise((resolve) => {
    child.stdout.on('data', () => output.includes('server listening') && resolve(true))
    child.on('exit', () => resolve(false))
  })
  return { child, listening, output: () => output }
}

const users = { clara: { roles: ['APClerk'], attr: { CompanyCode: ['DE10'] } }, '*': false }
const base = { db: { kind: 'sqlite', impl: '@cap-js/sqlite', credentials: { url: ':memory:' } }, auth: { kind: 'mocked', users } }

const complete = start({ requires: { ...base, erp: { impl: 'srv/erp/stand-in' } } })
assert.ok(await complete.listening, complete.output())
const status = async (user) =>
  (await fetch(`http://localhost:${PORT}/odata/v4/exceptions/$metadata`, user ? { headers: { authorization: `Basic ${btoa(`${user}:`)}` } } : {})).status
assert.deepEqual([await status(), await status('clara')], [401, 200])
complete.child.kill()
console.log('gen/srv: the compiled server starts and answers')

const withoutErp = start({ requires: base })
assert.equal(await withoutErp.listening, false, 'a production server must not start without an ERP adapter')
assert.match(withoutErp.output(), /No ERP is connected/)
console.log('gen/srv: without an ERP adapter it refuses to start')
