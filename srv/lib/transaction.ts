import cds from '@sap/cds'
import { moment } from './faults.js'

/** The technical user in whose name the agent writes. */
export const AGENT_USER = 'ap-agent'

/**
 * Runs `work` in a database transaction of its own, whatever the caller is doing. The agent never holds one open
 * while it waits for a model or for the ERP.
 */
export async function transaction<T>(name: string, work: () => Promise<T>): Promise<T> {
  moment(`before: ${name}`)
  const result = await reading(work)
  moment(`after: ${name}`)
  return result
}

/** The same for work that only reads. Dying in one of these is no different from dying before the next write. */
export async function reading<T>(work: () => Promise<T>): Promise<T> {
  const user = Object.assign(new cds.User.Privileged(), { id: AGENT_USER })
  return (await cds.tx({ user } as never, work as never))
}
