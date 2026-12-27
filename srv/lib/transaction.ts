import cds from '@sap/cds'
import { moment } from './faults.js'

/** The technical user in whose name the agent writes. */
export const AGENT_USER = 'ap-agent'

/**
 * Runs `work` in a database transaction of its own, whatever the caller is doing. The agent never holds one open
 * while it waits for a model or for the ERP.
 *
 * SQLite lets one writer in at a time. SAP HANA locks rows, so two transactions can both find that a row is missing
 * and both insert it. The unique key then stops the second, which starts over and finds what the first one wrote.
 * That is safe because nothing of the failed attempt is left, and because `work` does nothing outside the database.
 */
export async function transaction<T>(name: string, work: () => Promise<T>): Promise<T> {
  moment(`before: ${name}`)
  const result = await repeated(work)
  moment(`after: ${name}`)
  return result
}

/** Enough for that many others with other keys, one of which gets through in every round */
const ATTEMPTS = 20

async function repeated<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await reading(work)
    } catch (error) {
      const wasSecond = /unique constraint/i.test(String((error as Error)?.message))
      if (!wasSecond || attempt === ATTEMPTS) throw error
      await new Promise((resolve) => setTimeout(resolve, Math.random() * 10 * attempt))
    }
  }
}

/** The same for work that only reads. Dying in one of these is no different from dying before the next write. */
export async function reading<T>(work: () => Promise<T>): Promise<T> {
  const user = Object.assign(new cds.User.Privileged(), { id: AGENT_USER })
  return (await cds.tx({ user } as never, work as never))
}
