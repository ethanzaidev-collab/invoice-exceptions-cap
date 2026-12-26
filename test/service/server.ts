/** Starts the real server on demo data in memory, and speaks to it over HTTP as one of the demo users. */
import cds from '@sap/cds'
import { fileURLToPath } from 'node:url'

export const ROOT = fileURLToPath(new URL('../..', import.meta.url))

const test = (cds as unknown as { test: (root: string) => { url: string; data: { reset(): Promise<void> } } }).test(ROOT)

export type User = 'clara' | 'adam' | 'bruno' | 'carla' | 'sven' | 'otto' | 'iris' | 'nina' | 'stranger' | null

export interface Answer {
  status: number
  body: any
  message: string
}

export async function call(user: User, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const response = await fetch(`${test.url}/odata/v4${path}`, {
    method,
    headers: {
      ...(user && { authorization: `Basic ${Buffer.from(`${user}:`).toString('base64')}` }),
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  const text = await response.text()
  let parsed: any = text
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    // $metadata and the like
  }
  return { status: response.status, body: parsed, message: parsed?.error?.message ?? '' }
}

export interface ExceptionView {
  ID: string
  Invoice: string
  status_code: string
  version: number
  proposedAction_code: string
  AmountToPost: string
  AmountToClaim: string
  ReleaseRole: string
  Rationale: string
  Warning: string | null
  ProposedBy: string
  ErpDocument: string | null
  ErpCreditMemo: string | null
  LetterReadBy: string
  DraftMessage: string | null
  FailedAttempts: number | null
  canApprove: boolean
  options: { ID: string; action_code: string; version: number; AmountToPost: string }[]
  decisions: { sequence: number; kind: string; decidedBy: string; DecidedAs: string; processedAt: string | null }[]
  findings: { type_code: string; Explanation: string }[]
}

export async function read(invoice: string, user: User = 'iris'): Promise<ExceptionView> {
  const { body } = await call(user, 'GET', `/exceptions/Exceptions?$filter=Invoice eq '${invoice}'&$expand=options,decisions($orderby=sequence),findings($orderby=position)`)
  return body.value[0]
}

const etag = (version: number) => ({ 'if-match': `W/"${version}"` })

/** An action on the version that is there now, or on another one. */
export async function act(user: User, invoice: string, action: 'approve' | 'sendBack' | 'analyse', body: object = {}, version?: number): Promise<Answer> {
  const now = await read(invoice)
  return call(user, 'POST', `/exceptions/Exceptions(${now.ID})/${action}`, body, etag(version ?? now.version))
}

export async function choose(user: User, invoice: string, action: string): Promise<Answer> {
  const option = (await read(invoice)).options.find((candidate) => candidate.action_code === action)
  if (!option) throw new Error(`${action} is not an option for ${invoice}`)
  return call(user, 'POST', `/exceptions/ResolutionOptions(${option.ID})/choose`, {}, etag(option.version))
}

export const resetData = (): Promise<void> => test.data.reset()

/** Fresh demo data, matched and with a proposal for every exception, all in the name of the clerk. */
export async function startOver(): Promise<void> {
  await resetData()
  const { status, message } = await call('clara', 'POST', '/exceptions/checkIncomingInvoices', {})
  if (status !== 200) throw new Error(`Could not set up: ${message}`)
}

type Row = Record<string, any>

export const db = {
  all: (entity: string, where: object = {}): Promise<Row[]> =>
    cds.tx({ user: cds.User.privileged } as never, (async () => {
      const query = cds.ql.SELECT.from(entity)
      return Object.keys(where).length ? await query.where(where) : await query
    }) as never) as unknown as Promise<Row[]>,
  insert: (entity: string, row: object): Promise<unknown> =>
    cds.tx({ user: cds.User.privileged } as never, (async () => cds.ql.INSERT.into(entity).entries(row)) as never),
  update: (entity: string, where: object, values: object): Promise<unknown> =>
    cds.tx({ user: cds.User.privileged } as never, (async () => cds.ql.UPDATE.entity(entity).set(values).where(where)) as never),
}
