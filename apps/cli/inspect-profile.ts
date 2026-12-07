import { join } from 'node:path'
import { loadLayeredEnv, loadProfileDirectory, reportSkippedBundles } from '@deepseek-ai/dsh-app-boot'
import { runProfile } from './src/profile-boot.ts'

const runtimeDir = join(process.cwd(), 'apps/desktop/.desktop-build/development/project')
const profileDir = join(process.env.DSH_HOME!, 'profiles/desktop')
const installAnchor = join(runtimeDir, 'node_modules/@deepseek-ai/dsh/package.json')
const profile = loadProfileDirectory('inspect', profileDir, installAnchor)
reportSkippedBundles('inspect', profile)
const application = runProfile({
  environment: loadLayeredEnv('dsh'), profile: 'desktop', resolvedProfile: { profile, installAnchor },
  patchFiles: [], args: ['--no-open', '--host', '127.0.0.1', '--port', '0'],
})
const { ctx } = await application
console.log(JSON.stringify({
  entries: ctx.loader.entries().map(entry => ({ id: entry.options.id, name: entry.options.name, state: entry.fiber?.state })),
  conscious: ctx.loader.entries().find(entry => entry.options.id === 'conscious-ocean'),
  packages: ctx.get('pluginPackages')?.resolution?.localPackageNames,
}, null, 2))
await ctx.fiber.dispose()
