/** Create the local Aevora Desktop profile from the current source build. */
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repository = fileURLToPath(new URL('../', import.meta.url))
const state = join(repository, '.desktop-build')
const home = join(state, 'final-acceptance-home')
const userData = join(state, 'final-acceptance-user-data')
const profilePath = join('profiles', 'desktop')

const modules = [
  ['aevora-memory', 'packages/experimental/memory/lib/index.js'],
  ['aevora-identity', 'packages/experimental/aevora-identity/lib/index.js'],
  ['aevora-conscious-ocean', 'packages/experimental/conscious-ocean/lib/index.js'],
  ['aevora-conscious-ocean-trace-producer', 'packages/experimental/conscious-ocean/lib/trace-producer-plugin.js', {
    budgetTokens: 1800,
    minimumRecallability: 0.1,
    policyVersion: 'memory-v1',
    compilerVersion: 'context-manifest-v1',
    attachPreparedManifest: true,
  }],
  ['aevora-control', 'packages/experimental/aevora-control/lib/index.js'],
  ['aevora-observation', 'scripts/aevora-observation-entry.mjs'],
  ['voice-turns', 'packages/experimental/voice-turns/lib/index.js'],
  ['speech-to-text', 'packages/experimental/speech-to-text/lib/index.js', { defaultProvider: 'sensevoice-local' }],
  ['speech-to-text-sensevoice', 'packages/experimental/speech-to-text-sensevoice/lib/index.js', {
    dataRoot: join(home, 'speech-models'),
  }],
  ['speech-to-text-qwen', 'packages/experimental/speech-to-text-qwen/lib/index.js'],
  ['api-speech-to-text', 'packages/experimental/api-speech-to-text/lib/index.js'],
  ['ui-voice-input', 'packages/experimental/client-ui-voice-input/lib/index.js'],
]

function requiredFile(path) {
  const file = join(repository, path)
  if (!existsSync(file) || !lstatSync(file).isFile()) {
    throw new Error(`Missing build artifact ${path}. Run pnpm run build:artifacts first.`)
  }
  return file
}

async function initialize() {
  if (existsSync(home) || existsSync(userData)) {
    const files = ['package.json', 'cordis.patch.yml']
    if (existsSync(userData) && lstatSync(userData).isDirectory()
      && files.every(file => existsSync(join(home, profilePath, file)))) {
      console.log('The local Aevora Desktop profile is already initialized.')
      return
    }
    throw new Error('The local Aevora Desktop state is incomplete. Recover its profile and user data in place before starting.')
  }

  requiredFile('apps/desktop/lib/main.js')
  requiredFile('apps/desktop-host/lib/index.js')
  requiredFile('apps/web/dist/index.html')
  requiredFile('packages/experimental/aevora-control/lib/observation.js')
  const entries = modules.map(([id, path, config]) => ({
    id,
    name: pathToFileURL(requiredFile(path)).href,
    ...(config && { config }),
  }))
  const { initProfile } = await import(pathToFileURL(requiredFile('packages/boot/app-boot/lib/index.js')).href)
  const { PROFILE_TEMPLATES } = await import(pathToFileURL(requiredFile('packages/util/official-bundles/lib/index.js')).href)

  mkdirSync(state, { recursive: true })
  const stateRoot = realpathSync(state)
  if (relative(realpathSync(repository), stateRoot) !== '.desktop-build') {
    throw new Error('The local state directory must be inside this checkout.')
  }
  const staging = mkdtempSync(join(state, 'source-home-'))
  let madeUserData = false
  try {
    const profile = join(staging, profilePath)
    initProfile(profile, PROFILE_TEMPLATES.web.bundles)
    writeFileSync(join(profile, 'cordis.patch.yml'), JSON.stringify([{ insert: entries }], null, 2) + '\n', 'utf8')
    mkdirSync(userData)
    madeUserData = true
    renameSync(staging, home)
  } catch (error) {
    if (madeUserData) rmdirSync(userData)
    if (dirname(realpathSync(staging)) === stateRoot) rmSync(staging, { recursive: true })
    throw error
  }
  console.log('Initialized a new local Aevora Desktop profile. Run Start.cmd to open it.')
}

try {
  await initialize()
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
