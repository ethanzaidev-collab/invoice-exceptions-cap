import { call, db, resetData } from './server.js'

/** The demo data once more, with every supplier writing `body`, matched and proposed by the agent as it is now. */
export async function startWith(body: string): Promise<void> {
  await resetData()
  for (const { ID } of await db.all('ap.IncomingInvoices')) {
    const [message] = await db.all('ap.SupplierMessages', { Invoice: ID })
    if (message) await db.update('ap.SupplierMessages', { ID: message.ID }, { Subject: body, Body: body })
    else await db.insert('ap.SupplierMessages', { Invoice: ID, ReceivedAt: new Date().toISOString(), Subject: body, Body: body })
  }
  await call('clara', 'POST', '/exceptions/checkIncomingInvoices', {})
}
