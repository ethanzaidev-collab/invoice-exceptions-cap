/**
 * Named moments at which a process can die: before and after everything it writes. Inert unless IEC_KILL_AT is set to
 * the number or the name of a moment, which only the crash test and the demo do, and always inert in production.
 */
import { appendFileSync } from 'node:fs'

const killAt = process.env.IEC_KILL_AT
const trace = process.env.IEC_FAULT_TRACE
const armed = process.env.NODE_ENV !== 'production' && !!(killAt || trace)
let moments = 0

export function moment(name: string): void {
  if (!armed) return
  moments += 1
  if (trace) appendFileSync(trace, `${moments} ${name}\n`)
  if (killAt === String(moments) || killAt === name) process.kill(process.pid, 'SIGKILL')
}
