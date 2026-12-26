/** npm run plan login | status | models | logout. See plan.ts for what this is and is not for. */
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline/promises'
import { PlanError, Session, USAGE_PAGE } from './plan.js'

const session = new Session()

/** Quietly does nothing where there is no desktop: the address is printed as well. */
function open(url: string): void {
  const [command, ...before] = process.platform === 'darwin' ? ['open'] : process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler'] : ['xdg-open']
  spawn(command, [...before, url], { stdio: 'ignore', detached: true }).on('error', () => undefined).unref()
}

const commands: Record<string, () => Promise<void>> = {
  async login() {
    const terminal = createInterface({ input: process.stdin, output: process.stdout })
    const agree = async (text: string) => (await terminal.question(`${text}\n\nType yes to allow this: `)).trim().toLowerCase() === 'yes'
    try {
      await session.login({ open, say: (text) => console.log(text), agree })
    } finally {
      terminal.close()
    }
    console.log(`Signed in. What the evaluation uses shows up at ${USAGE_PAGE}`)
  },
  async status() {
    console.log((await session.read())?.tokens ? 'Signed in.' : 'Not signed in.')
  },
  async models() {
    console.log((await session.models()).join('\n'))
  },
  async logout() {
    console.log((await session.logout()) ? 'Signed out.' : 'Signed out here, but OpenAI did not confirm it. You can also disconnect the app in the settings of ChatGPT.')
  },
}

const command = commands[process.argv[2] ?? '']
if (!command) {
  console.error(`Usage: npm run plan ${Object.keys(commands).join(' | ')}`)
  process.exitCode = 1
} else {
  await command().catch((error: unknown) => {
    if (!(error instanceof PlanError)) throw error
    console.error(error.message)
    process.exitCode = 1
  })
}
