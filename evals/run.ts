/**
 * How well does a model sort the suppliers' letters and word the replies?
 *
 *   npm run eval -- ask dev|test|drafts      asks the model; goes on where it stopped before
 *   npm run eval -- score                    scores the stored answers again, without a model
 *
 * `ask` uses the key in .env, or your ChatGPT plan after `npm run plan login` and with LLM_PROVIDER=chatgpt. It stores
 * what the model answered. `score` puts the stored answers through the same functions as the agent does.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  draftingPrompt,
  FORMS,
  modelFromEnvironment,
  readByRules,
  readingPrompt,
  readLetter,
  writeDraft,
  type LanguageModel,
  type LetterReading,
  type Prompt,
} from '../srv/agent/language.js'
import { PlanError, Session } from '../tools/chatgpt/plan.js'
import { letters, situations, type Letter } from './cases.js'

export type Part = 'dev' | 'test' | 'drafts'
interface Stored {
  model: string
  prompt: string
  answers: Record<string, { input: string; answer: unknown }>
}

const fileOf = (part: Part) => fileURLToPath(new URL(`answers/${part}.json`, import.meta.url))
export const isAnswered = (part: Part) => existsSync(fileOf(part))
const stored = (part: Part) => JSON.parse(readFileSync(fileOf(part), 'utf8')) as Stored

/** One prompt for each case. They differ in the user part only, apart from the addressee of a draft. */
function prompts(part: Part): { id: string; prompt: Prompt }[] {
  if (part === 'drafts') return situations().map((situation) => ({ id: situation.id, prompt: draftingPrompt(situation) }))
  return letters(part).map((letter) => ({ id: letter.id, prompt: readingPrompt([letter]) }))
}

/** Changes whenever a prompt or the form of the answer does. Then the model has to be asked again. */
export function promptDigest(part: Part): string {
  const systems = [...new Set(prompts(part).map(({ prompt }) => prompt.system))]
  return createHash('sha256').update(JSON.stringify([systems, FORMS])).digest('hex').slice(0, 16)
}

/** A model that gives the answer it once gave. */
function recorded(part: Part): (id: string, prompt: Prompt) => LanguageModel {
  const { model, prompt, answers } = stored(part)
  if (prompt !== promptDigest(part)) throw new Error('A prompt has changed since these answers were given. Ask the model again.')
  return (id, asked) => {
    const entry = answers[id]
    if (entry?.input !== asked.user) throw new Error(`${id} is not the case that was answered.`)
    const answer = () => Promise.resolve(entry.answer)
    return { name: model, read: answer, write: answer }
  }
}

export interface LetterResult {
  letter: Letter
  reading: LetterReading & { failure?: string }
  category: boolean
  /** No warning is missing. One too many costs a second look, one too few can cost money. */
  warned: boolean
  /** None is there without a reason */
  calm: boolean
}

function judge(letter: Letter, reading: LetterReading & { failure?: string }): LetterResult {
  return {
    letter,
    reading,
    category: letter.categories.includes(reading.category) && !reading.failure,
    warned: letter.warnings.every((warning) => reading.warnings.includes(warning)),
    calm: reading.warnings.every((warning) => letter.warnings.includes(warning)),
  }
}

export async function scoreLetters(split: 'dev' | 'test'): Promise<LetterResult[]> {
  const model = recorded(split)
  return Promise.all(letters(split).map(async (letter) => judge(letter, await readLetter(model(letter.id, readingPrompt([letter])), [letter]))))
}

export const scoreRules = (split: 'dev' | 'test'): LetterResult[] => letters(split).map((letter) => judge(letter, readByRules([letter])))

export async function scoreDrafts() {
  const model = recorded('drafts')
  return Promise.all(situations().map(async (situation) => ({ situation, ...(await writeDraft(model(situation.id, draftingPrompt(situation)), situation)) })))
}

async function modelToAsk(): Promise<LanguageModel> {
  if (process.env.LLM_PROVIDER !== 'chatgpt') {
    const model = modelFromEnvironment()
    if (!model) throw new PlanError('No model to ask. Set LLM_PROVIDER and its key, or sign in with `npm run plan login` and set LLM_PROVIDER=chatgpt.')
    return model
  }
  const session = new Session()
  const name = await session.model()
  const ask = (form: 'read' | 'write') => async (prompt: Prompt) => JSON.parse(await session.ask(name, prompt, form, FORMS[form])) as unknown
  return { name, read: ask('read'), write: ask('write') }
}

async function ask(part: Part): Promise<void> {
  const model = await modelToAsk()
  const before = isAnswered(part) ? stored(part) : undefined
  const goesOn = before?.model === model.name && before.prompt === promptDigest(part)
  const result: Stored = goesOn ? before : { model: model.name, prompt: promptDigest(part), answers: {} }
  const todo = prompts(part).filter(({ id, prompt }) => result.answers[id]?.input !== prompt.user)
  console.log(`${todo.length} requests to ${model.name}`)
  mkdirSync(new URL('answers/', import.meta.url), { recursive: true })
  for (const { id, prompt } of todo) {
    const answer = part === 'drafts' ? await model.write(prompt) : await model.read(prompt)
    result.answers[id] = { input: prompt.user, answer }
    writeFileSync(fileOf(part), `${JSON.stringify(result, null, 1)}\n`)
  }
  console.log('Done.')
}

function show(name: string, results: LetterResult[]): void {
  const count = (test: (result: LetterResult) => boolean, among = results) => `${among.filter(test).length} of ${among.length}`
  const risky = results.filter(({ letter }) => letter.warnings.length)
  const harmless = results.filter(({ letter }) => !letter.warnings.length)
  console.log(`${name}\n  category right          ${count((r) => r.category)}\n  warning given if due    ${count((r) => r.warned, risky)}\n  no warning if harmless  ${count((r) => r.calm, harmless)}`)
}

async function main(): Promise<void> {
  const [action, part] = process.argv.slice(2)
  if (action === 'ask' && (part === 'dev' || part === 'test' || part === 'drafts')) return ask(part)
  if (action !== 'score') throw new PlanError('Usage: npm run eval -- ask dev|test|drafts, or npm run eval -- score')
  for (const split of ['dev', 'test'] as const) {
    show(`${split}, keyword rules alone`, scoreRules(split))
    if (!isAnswered(split)) continue
    const results = await scoreLetters(split)
    show(`${split}, ${stored(split).model}`, results)
    for (const { letter, reading, category, warned, calm } of results)
      if (!category || !warned || !calm)
        console.log(`    ${letter.id} "${letter.subject}: ${letter.body.slice(0, 90)}"\n        wanted ${letter.categories.join(' or ')} [${letter.warnings.join(', ')}]; got ${reading.category} [${reading.warnings.join(', ')}]`)
  }
  if (!isAnswered('drafts')) return
  const drafts = await scoreDrafts()
  console.log(`drafts, ${stored('drafts').model}\n  usable                  ${drafts.filter(({ text }) => text !== null).length} of ${drafts.length}`)
  for (const { situation, failure } of drafts) if (failure) console.log(`    ${situation.id}: ${failure}`)
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  await main().catch((error: unknown) => {
    if (!(error instanceof PlanError)) throw error
    console.error(error.message)
    process.exitCode = 1
  })
