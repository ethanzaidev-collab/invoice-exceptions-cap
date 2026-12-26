import cds from '@sap/cds'
import type { ErpPort } from '../erp/port.js'
import { CdsCheckpointSaver } from './checkpointer.js'
import { buildGraph } from './graph.js'
import { modelFromEnvironment, type LanguageModel } from './language.js'
import { Runner } from './runner.js'

export interface Agent {
  erp: ErpPort
  runner: Runner
  modelName: string
}

let current: Promise<Agent> | undefined

/** The agent of this process, put together on first use. */
export function agent(): Promise<Agent> {
  return (current ??= createAgent())
}

/** For tests: another model, or another ERP, from now on. */
export function replaceAgent(parts: { model?: LanguageModel | null; erp?: ErpPort }): Promise<Agent> {
  return (current = createAgent(parts))
}

async function createAgent(parts: { model?: LanguageModel | null; erp?: ErpPort } = {}): Promise<Agent> {
  if (!parts.erp && !cds.requires.erp)
    throw new Error('No ERP is connected. Name an adapter in cds.requires.erp.impl; docs/erp-adapter.md says what it has to do.')
  const erp = parts.erp ?? ((await cds.connect.to('erp')) as unknown as ErpPort)
  const model = parts.model === undefined ? modelFromEnvironment() : parts.model
  const runner = new Runner(buildGraph({ erp, model, checkpointer: new CdsCheckpointSaver() }))
  return { erp, runner, modelName: model?.name ?? 'offline' }
}
