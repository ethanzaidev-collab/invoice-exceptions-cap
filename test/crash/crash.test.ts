/**
 * The process is killed (SIGKILL) before and after every transaction in which the agent or the ERP stand-in writes
 * something, one moment for each run. Another process then does what the application does when it starts, and carries on with the story. In the end,
 * everything anybody can see has to be the same as in a run that nobody disturbed.
 *
 * On SQLite each run gets a copy of a prepared database file. tools/hana.js sets IEC_HANA to the settings of a few
 * empty containers in SAP HANA; there each run prepares one of them anew.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Step } from './worker.js'

const WORKER = fileURLToPath(new URL('./worker.ts', import.meta.url))
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
/** Settings of the containers that are not in use */
const containers: string[] = JSON.parse(process.env.IEC_HANA ?? '[]')
const isHana = containers.length > 0
const folder = mkdtempSync(join(tmpdir(), 'invoice-exceptions-'))
after(() => rmSync(folder, { recursive: true, force: true }))

interface Result {
  signal: NodeJS.Signals | null
  code: number | null
  report: Record<string, unknown> | null
  output: string
}

function run(file: string, args: string[], env: Record<string, string> = {}): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', '--import', join(ROOT, 'test/setup.js'), WORKER, ...args], {
      cwd: ROOT,
      env: { ...process.env, NODE_TEST_CONTEXT: '', CDS_CONFIG: isHana ? file : JSON.stringify({ requires: { db: { credentials: { url: file } } } }), ...env },
    })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
    child.on('close', (code, signal) => {
      const line = output.split('\n').find((text) => text.startsWith('REPORT '))
      resolve({ code, signal, output, report: line ? (JSON.parse(line.slice(7)) as Result['report']) : null })
    })
  })
}

/** A SQLite database is the file and its write-ahead log. */
function copyDatabase(from: string, to: string): void {
  for (const suffix of ['', '-wal']) if (existsSync(from + suffix)) copyFileSync(from + suffix, to + suffix)
}

const orderOf = (invoice: string) => ({ PurchaseOrder: invoice === 'R-26-0003' ? '4500001003' : '4500001002' })

const STORIES: { name: string; only: string; takeIn?: false; step: Step; then: Step[] }[] = [
  { name: 'an invoice is taken in', only: 'R-26-0003', takeIn: false, step: { takeIn: true }, then: [{ takeIn: true }, { user: 'adam', invoice: 'R-26-0003', action: 'approve' }] },
  { name: 'an approval posts an invoice and a credit memo', only: 'R-26-0003', step: { user: 'adam', invoice: 'R-26-0003', action: 'approve', Note: 'ok' }, then: [] },
  { name: 'an approval parks an invoice, and it is checked again', only: 'R-26-0002', step: { user: 'clara', invoice: 'R-26-0002', action: 'approve' }, then: [{ user: 'clara', invoice: 'R-26-0002', action: 'analyse' }] },
  { name: 'another action is picked, then approved', only: 'R-26-0002', step: { user: 'clara', invoice: 'R-26-0002', choose: 'POST_WITH_REDUCTION' }, then: [{ user: 'adam', invoice: 'R-26-0002', action: 'approve' }] },
  { name: 'a proposal is sent back, and another one made', only: 'R-26-0003', step: { user: 'adam', invoice: 'R-26-0003', action: 'sendBack', Note: 'Why?' }, then: [{ user: 'clara', invoice: 'R-26-0003', choose: 'POST_AS_INVOICED' }, { user: 'adam', invoice: 'R-26-0003', action: 'approve' }] },
]
/** The order changes behind the back of the approval, so that it is void and a new proposal has to be made. */
const CHANGED = { update: 'ap.erp.PurchaseOrderItems', where: { ...orderOf('R-26-0003'), PurchaseOrderItem: '00020' }, set: { NetPriceAmount: '20.000' } }

async function inParallel<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items]
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item)
  }
  await Promise.all(Array.from({ length: isHana ? containers.length : Math.max(2, Math.min(16, availableParallelism())) }, worker))
}

describe('Killed at every moment', () => {
  let story = 0
  for (const { name, only, takeIn, step, then } of [
    ...STORIES,
    { name: 'an approval turns out to be void', only: 'R-26-0003', step: { user: 'adam', invoice: 'R-26-0003', action: 'approve' }, then: [{ user: 'adam', invoice: 'R-26-0003', action: 'approve' }], before: CHANGED },
  ] as ((typeof STORIES)[number] & { before?: Step })[])
    it(name, async (t) => {
      const id = ++story
      const prepare = async (file: string) => {
        const prepared = await run(file, ['setup'], { ONLY: only, ...(takeIn === false && { TAKE_IN: 'no' }) })
        assert.equal(prepared.code, 0, prepared.output)
        if (name === 'an approval turns out to be void') assert.equal((await run(file, ['act', JSON.stringify(CHANGED)])).code, 0)
        return file
      }
      const template = isHana ? '' : await prepare(join(folder, `${id}.db`))
      /** A database as it was before the step */
      const fresh = async (suffix: string) => {
        if (isHana) return prepare(containers.pop()!)
        const file = join(folder, `${id}-${suffix}.db`)
        copyDatabase(template, file)
        return file
      }
      const done = (file: string) => {
        if (isHana) containers.push(file)
        else for (const suffix of ['', '-wal', '-shm']) rmSync(file + suffix, { force: true })
      }

      const steps = then.map((next) => JSON.stringify(next))
      const calm = await fresh('calm')
      const trace = join(folder, `${id}.trace`)
      const first = await run(calm, ['act', JSON.stringify(step)], { IEC_FAULT_TRACE: trace })
      assert.equal(first.code, 0, first.output)
      const moments = readFileSync(trace, 'utf8').trim().split('\n')
      const undisturbed = await run(calm, ['act', ...steps])
      assert.ok(undisturbed.report, undisturbed.output)
      done(calm)

      await inParallel(moments, async (line) => {
        const moment = line.split(' ')[0]!
        const file = await fresh(moment)
        const killed = await run(file, ['act', JSON.stringify(step)], { IEC_KILL_AT: moment })
        assert.equal(killed.signal, 'SIGKILL', `${line}: ${killed.output}`)
        const end = await run(file, ['recover', ...steps])
        assert.ok(end.report, `${line}: ${end.output}`)
        assert.deepEqual(end.report, undisturbed.report, `killed at ${line}`)
        done(file)
      })
      t.diagnostic(`${moments.length} moments`)
      assert.ok(moments.length > 10)
    })
})
