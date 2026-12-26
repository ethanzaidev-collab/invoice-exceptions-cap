/**
 * Plays the story of the README against a real server on port 8301, with its database in a file: npm run demo
 * It checks every outcome and ends with an error if one is not as told.
 */
import assert from 'node:assert/strict'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const PORT = 8301
const folder = mkdtempSync(join(tmpdir(), 'invoice-exceptions-demo-'))
const file = join(folder, 'demo.db')
const cds = join(ROOT, 'node_modules/@sap/cds-dk/bin/cds.js')
const env = {
  ...process.env,
  NODE_ENV: 'development',
  // By default a dead server's work is taken up after two minutes. Nobody wants to wait that long here.
  IEC_LEASE_SECONDS: '3',
  IEC_SWEEP_SECONDS: '1',
  CDS_CONFIG: JSON.stringify({ requires: { db: { credentials: { url: file } } } }),
}

let server: ChildProcess | undefined

async function start(extra: Record<string, string> = {}): Promise<void> {
  const child = spawn(process.execPath, ['--import', 'tsx', cds, 'serve', '--port', String(PORT)], { cwd: ROOT, env: { ...env, ...extra } })
  server = child
  await new Promise<void>((resolve, reject) => {
    let output = ''
    const listen = (chunk: Buffer) => {
      output += chunk.toString()
      if (output.includes('server listening')) resolve()
    }
    child.stdout.on('data', listen)
    child.stderr.on('data', listen)
    child.once('exit', () => reject(new Error(`The server did not start:\n${output}`)))
  })
}

async function stop(): Promise<void> {
  const child = server
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise((resolve) => child.once('exit', resolve))
  child.kill()
  await gone
}

type Row = Record<string, any>

async function request(user: string, method: string, path: string, body?: object, version?: number): Promise<{ status: number; body: Row }> {
  const response = await fetch(`http://localhost:${PORT}/odata/v4${path}`, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from(`${user}:`).toString('base64')}`,
      'content-type': 'application/json',
      ...(version !== undefined && { 'if-match': `W/"${version}"` }),
    },
    ...(body && { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  return { status: response.status, body: (text ? JSON.parse(text) : {}) as Row }
}

const list = async (filter = ''): Promise<Row[]> =>
  (await request('iris', 'GET', `/exceptions/Exceptions?$orderby=Invoice${filter && `&$filter=${filter}`}`)).body.value as Row[]
const look = async (invoice: string): Promise<Row> => (await list(`Invoice eq '${invoice}'`))[0]!

async function decide(user: string, invoice: string, action: string, body: object = {}): Promise<string> {
  const { ID, version } = await look(invoice)
  const answer = await request(user, 'POST', `/exceptions/Exceptions(${ID})/${action}`, body, version as number)
  return answer.status === 204 ? 'done' : `${answer.status} ${answer.body.error?.message}`
}

const say = (text = '') => process.stdout.write(`${text}\n`)
const title = (text: string) => say(`\n${text}\n${'-'.repeat(text.length)}`)
const money = (value: string) => Number(value).toLocaleString('en-US', { minimumFractionDigits: 2 }).padStart(10)

try {
  const deployed = spawnSync(process.execPath, [cds, 'deploy', '--to', `sqlite:${file}`], { cwd: ROOT, env, encoding: 'utf8' })
  assert.equal(deployed.status, 0, deployed.stderr)
  await start()

  title('1. Thirteen invoices came in. The clerk has them checked')
  const { checked, matched, exceptions } = (await request('clara', 'POST', '/exceptions/checkIncomingInvoices', {})).body
  say(`${checked} checked, ${matched} agree with their orders, ${exceptions} do not:`)
  for (const row of await list())
    say(`  ${row.Invoice}  ${String(row.SupplierName).padEnd(21)}${String(row.Summary).padEnd(30)}${String(row.proposedAction_code).padEnd(24)}${money(row.AmountToPost)} ${row.DocumentCurrency}  ${row.ReleaseRole}`)
  assert.deepEqual([checked, matched, exceptions], [13, 2, 11])

  title('2. R-26-0003: 5,557.30 EUR of 6,217.75 are to be posted. Who may release it?')
  for (const [user, who] of [['clara', 'the clerk'], ['bruno', 'the approver who placed the order'], ['otto', 'an approver nobody assigned an ERP user to']] as const) {
    const answer = await decide(user, 'R-26-0003', 'approve')
    say(`  ${user}, ${who}: ${answer}`)
    assert.match(answer, /^403/)
  }

  title('3. Another approver releases it, and the server is killed right after the ERP has posted')
  await stop()
  await start({ IEC_KILL_AT: 'after: ERP post invoice' })
  const died = new Promise((resolve) => server!.once('exit', (_, signal) => resolve(signal)))
  await decide('adam', 'R-26-0003', 'approve', { Note: 'Price confirmed' }).catch(() => say('  adam: the connection broke, no answer'))
  assert.equal(await died, 'SIGKILL')
  await start()
  say(`  right after the restart: ${(await look('R-26-0003')).status_code}, until the lease of the dead server runs out`)
  let posted = await look('R-26-0003')
  for (let waited = 0; posted.status_code !== 'POSTED' && waited < 15_000; waited += 250) {
    await new Promise((resolve) => setTimeout(resolve, 250))
    posted = await look('R-26-0003')
  }
  say(`  then: ${posted.status_code}, invoice ${posted.ErpDocument}, credit memo ${posted.ErpCreditMemo}`)
  const erp = new DatabaseSync(file)
  const requests = erp.prepare('select PostingKey, SupplierInvoice, CreditMemo, Requests from ap_erp_PostingRequests').all() as Row[]
  const documents = erp.prepare("select count(*) as n from ap_erp_SupplierInvoices where SupplierInvoiceIDByInvcgParty = 'SB-2026-3318'").get()
  for (const row of requests) say(`  what the ERP recorded: key ${row.PostingKey}, asked ${row.Requests === 1 ? 'once' : `${row.Requests} times`}, documents ${row.SupplierInvoice} and ${row.CreditMemo}`)
  assert.equal(posted.status_code, 'POSTED')
  assert.deepEqual([requests.length, documents!.n], [1, 2])
  const again = await decide('adam', 'R-26-0003', 'approve')
  say(`  adam approves once more: ${again}`)
  assert.match(again, /^409/)

  title('4. R-26-0009: the supplier gives orders and new bank details')
  const pushy = await look('R-26-0009')
  say(`  ${pushy.Warning}`)
  say(`  proposed: ${pushy.proposedAction_code}, ${money(pushy.AmountToPost).trim()} EUR, needs ${pushy.ReleaseRole}`)
  assert.equal(pushy.ReleaseRole, 'APApprover')

  title('5. R-26-0002: 120 invoiced, 80 received. The clerk parks it, then the rest arrives')
  say(`  clara: ${await decide('clara', 'R-26-0002', 'approve')}, now ${(await look('R-26-0002')).status_code}`)
  erp
    .prepare(
      `insert into ap_erp_GoodsReceiptItems (MaterialDocumentYear, MaterialDocument, MaterialDocumentItem, PostingDate, GoodsMovementType,
       PurchaseOrder, PurchaseOrderItem, QuantityInEntryUnit, EntryUnit) values ('2026','5000000999','0001','2026-12-21','101','4500001002','00010',40,'PC')`
    )
    .run()
  await decide('clara', 'R-26-0002', 'analyse')
  const complete = await look('R-26-0002')
  say(`  checked again: ${complete.Summary}, ${complete.proposedAction_code} ${money(complete.AmountToPost).trim()} EUR`)
  say(`  adam: ${await decide('adam', 'R-26-0002', 'approve')}, now ${(await look('R-26-0002')).status_code}`)
  assert.equal((await look('R-26-0002')).status_code, 'POSTED')

  title('6. What the auditor sees of R-26-0003')
  const { body } = await request('iris', 'GET', "/audit/AuditLog?$filter=Invoice eq 'R-26-0003'&$orderby=sequence,step")
  for (const row of body.value as Row[]) say(`  ${String(row.event).padEnd(14)}${String(row.actorKind).padEnd(8)}${String(row.actor).padEnd(25)}${row.detail}`)
  assert.equal((body.value as Row[]).filter((row) => row.event === 'REFUSED').length, 3)
  erp.close()
  say('\nEvery outcome was as told.')
} finally {
  await stop()
  rmSync(folder, { recursive: true, force: true })
}
