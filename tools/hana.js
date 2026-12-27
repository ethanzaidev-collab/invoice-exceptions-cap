/**
 * The database part on a real SAP HANA, express edition, in Docker on this machine:
 *
 *   ACCEPT_SAP_LICENSE=yes node tools/hana.js start     first read the license: https://hub.docker.com/r/saplabs/hanaexpress
 *   npm run build && node tools/hana.js prepare         HDI containers, and in each the tables and views of gen/db
 *   node tools/hana.js test                             the service, checkpointer and crash tests, on HANA this time;
 *                                                       with "crash" behind it, only those
 *   node tools/hana.js stop                             removes the container and its data
 *
 * Needs 8 GB of free memory. This is not SAP BTP: there, HANA Cloud and the deployer of mta.yaml take these places.
 * The tables get there by the same @sap/hdi-deploy that mta.yaml would start.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { join } from 'node:path'
import { setTimeout } from 'node:timers'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const FOLDER = join(ROOT, 'var/hana')
const PASSWORD = join(FOLDER, 'password.json')
const NAME = 'invoice-exceptions-cap-hana'
const [PORT, SYSTEM_PORT] = [8306, 8307]
const CONTAINERS = Math.max(2, Math.min(8, availableParallelism() / 2))
const require = createRequire(import.meta.url)
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim()
const pause = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))
const password = () => JSON.parse(readFileSync(PASSWORD, 'utf8')).master_password
const fileOf = (tenant) => join(FOLDER, `${tenant}.json`)

function sql(port, statement) {
  const client = require('hdb').createClient({ host: '127.0.0.1', port, user: 'SYSTEM', password: password() })
  return new Promise((resolve, reject) => {
    client.on('error', reject)
    client.connect((error) => (error ? reject(error) : client.exec(statement, (failure, rows) => (client.end(), failure ? reject(failure) : resolve(rows)))))
  })
}

async function start() {
  if (process.env.ACCEPT_SAP_LICENSE !== 'yes') throw new Error('Read the license on https://hub.docker.com/r/saplabs/hanaexpress, then set ACCEPT_SAP_LICENSE=yes')
  mkdirSync(FOLDER, { recursive: true, mode: 0o700 })
  if (!existsSync(PASSWORD)) writeFileSync(PASSWORD, JSON.stringify({ master_password: `Aa1${randomBytes(12).toString('hex')}` }))
  chmodSync(PASSWORD, 0o644) // read by the user inside the container; the folder is closed to others
  docker('run', '-d', '--name', NAME, '--hostname', 'hxehost', '--memory', '24g', '-p', `127.0.0.1:${PORT}:39041`, '-p', `127.0.0.1:${SYSTEM_PORT}:39017`,
    '-v', `${NAME}:/hana/mounts`, '-v', `${PASSWORD}:/run/password.json:ro`, '--ulimit', 'nofile=1048576:1048576', '--sysctl', 'kernel.shmmax=1073741824',
    '--sysctl', 'kernel.shmmni=4096', '--sysctl', 'kernel.shmall=8388608', '--sysctl', 'net.ipv4.ip_local_port_range=60000 65535',
    'saplabs/hanaexpress:latest', '--passwords-url', 'file:///run/password.json', '--agree-to-sap-license')
  console.log('Starting. The first time takes a few minutes.')
  for (let left = 180; left; left -= 1) {
    if (docker('inspect', '-f', '{{.State.Health.Status}}', NAME) === 'healthy') break
    if (docker('inspect', '-f', '{{.State.Running}}', NAME) !== 'true') throw new Error(docker('logs', '--tail', '20', NAME))
    await pause(5)
  }
  await sql(SYSTEM_PORT, "ALTER DATABASE HXE ADD 'diserver'") // the deployment service is off in this edition
  for (let left = 60; left && !(await sql(PORT, "SELECT 1 FROM SCHEMAS WHERE SCHEMA_NAME = '_SYS_DI'")).length; left -= 1) await pause(2)
  const [{ VERSION }] = await sql(PORT, 'SELECT VERSION FROM M_DATABASE')
  console.log(`SAP HANA ${VERSION} is up`)
}

/** An HDI container made with the helper that @cap-js/hana uses for its own tests, and the tables put in by @sap/hdi-deploy. */
async function prepare() {
  const db = join(ROOT, 'gen/db')
  if (!existsSync(join(db, 'src/gen'))) throw new Error('Nothing to deploy yet: npm run build')
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--no-save', '--loglevel=error'], { cwd: db, stdio: 'inherit' })
  const cds = require('@sap/cds')
  const HANAService = require('@cap-js/hana')
  for (let number = 1; number <= CONTAINERS; number += 1) {
    const tenant = `T${number}`
    const service = new HANAService('db', cds.compile.for.nodejs(cds.linked('entity nothing { key ID : Integer }')), {
      kind: 'hana',
      credentials: { host: '127.0.0.1', port: PORT, user: 'SYSTEM', password: password(), useTLS: false },
    })
    await service.init()
    await service.database({ database: 'IEC' })
    await service.tenant({ database: 'IEC', tenant })
    const { host, port, user, schema, password: secret } = service.options.credentials
    const credentials = { host, port: String(port), schema, user, password: secret, hdi_user: user, hdi_password: secret, useTLS: false }
    writeFileSync(fileOf(tenant), JSON.stringify(credentials), { mode: 0o600 })
    const VCAP_SERVICES = JSON.stringify({ hana: [{ name: 'invoice-exceptions-cap-db', label: 'hana', tags: ['hana'], plan: 'hdi-shared', credentials }] })
    const { status, stdout, stderr } = spawnSync('node', ['node_modules/@sap/hdi-deploy/deploy.js', '--use-hdb', '--exit'], { cwd: db, encoding: 'utf8', env: { ...process.env, VCAP_SERVICES } })
    if (status !== 0) throw new Error((stdout + stderr).slice(-3000))
    console.log(`${schema}: ${/Make succeeded.*/.exec(stdout)?.[0] ?? 'nothing had changed'}`)
  }
  process.exit(0)
}

/** The settings that point the app at one of the containers. */
function configFor(tenant) {
  if (!existsSync(fileOf(tenant))) throw new Error('No container yet: node tools/hana.js prepare')
  const credentials = JSON.parse(readFileSync(fileOf(tenant), 'utf8'))
  return JSON.stringify({ requires: { db: { kind: 'hana', impl: '@cap-js/hana', credentials: { ...credentials, port: Number(credentials.port), url: null }, pool: { max: 10 } } } })
}

function test() {
  const all = Array.from({ length: CONTAINERS }, (_, index) => configFor(`T${index + 1}`))
  const run = (command, args, env = {}) => {
    const { status } = spawnSync(command, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, CDS_CONFIG: all[0], ...env } })
    if (status !== 0) process.exitCode = 1
  }
  const node = (...args) => ['--import', 'tsx', '--import', './test/setup.js', '--test', '--test-concurrency=1', ...args]
  if (process.argv[3] !== 'crash') {
    run('node', node('test/service/*.test.ts'))
    run('npm', ['run', 'test:checkpointer'])
  }
  run('node', node('test/crash/crash.test.ts'), { IEC_HANA: JSON.stringify(all) })
}

const commands = {
  start,
  prepare,
  test,
  stop: () => (docker('rm', '-f', '-v', NAME), docker('volume', 'rm', NAME)),
}
const command = commands[process.argv[2]]
if (!command) throw new Error(`Use one of: ${Object.keys(commands).join(', ')}`)
await command()
