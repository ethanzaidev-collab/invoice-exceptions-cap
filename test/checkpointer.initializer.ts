/** Hands the CDS checkpointer to LangGraph's conformance suite, each time on empty tables. */
import cds from '@sap/cds'
import type { CheckpointSaverTestInitializer } from '@langchain/langgraph-checkpoint-validation'
import { CdsCheckpointSaver } from '../srv/agent/checkpointer.js'

const cdsAny = cds as any
const { DELETE } = cds.ql

const initializer: CheckpointSaverTestInitializer<CdsCheckpointSaver> = {
  checkpointerName: 'CdsCheckpointSaver',
  async beforeAll() {
    const csn = await cds.load('*')
    cds.model = cdsAny.compile.for.nodejs(csn)
    await cdsAny.deploy(csn).to(await cds.connect.to('db'))
  },
  async createCheckpointer() {
    await cds.tx({ user: cds.User.privileged } as never, (async () => {
      await DELETE.from('ap.AgentCheckpointWrites')
      await DELETE.from('ap.AgentCheckpoints')
    }) as never)
    return new CdsCheckpointSaver()
  },
}

export default initializer
