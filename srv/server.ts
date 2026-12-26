/** Starts with the application: takes up what an earlier process left behind, and looks again every few seconds. */
import cds from '@sap/cds'
import { agent } from './agent/index.js'
import { checkIncoming } from './agent/intake.js'
import { AGENT_USER } from './lib/transaction.js'

const LOG = cds.log('agent')

cds.on('served', async () => {
  const parts = await agent()
  const { runner, modelName } = parts
  LOG.info(`Language model: ${modelName}`)
  const found = await runner.sweep()
  if (found) LOG.info(`Took up ${found} open ${found === 1 ? 'exception' : 'exceptions'}`)

  if ((cds.env as unknown as { ap?: { checkOnStart?: boolean } }).ap?.checkOnStart) {
    const { checked, exceptions } = await checkIncoming(parts, AGENT_USER)
    LOG.info(`Checked ${checked} incoming invoices, ${exceptions} do not agree with their orders`)
  }

  const seconds = Number(process.env.IEC_SWEEP_SECONDS || 15)
  let busy = false
  const timer = setInterval(async () => {
    if (busy) return
    busy = true
    try {
      await runner.sweep()
    } catch (error) {
      LOG.error('Sweep failed:', error)
    } finally {
      busy = false
    }
  }, seconds * 1000)
  timer.unref()
  cds.on('shutdown', () => clearInterval(timer))
})

export default cds.server
