/** Track the window-observation Loader entry for the desktop companion settings. */
import type { Context } from '@deepseek-ai/cordis'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'

/**
 * @param ctx - Plugin Manager Remote for the active profile.
 * @param active - Whether observation controls can be used.
 * @returns Disposer that withdraws observation controls and pending reads.
 */
export function observeWindowPlugin(ctx: Context, active: SnapshotStore<boolean>): () => void {
  let revision = 0
  const read = async () => {
    const current = ++revision
    try {
      const result = await ctx.remote.pluginManager.listPlugins()
      if (current === revision) active.set(result.ok && result.value.some(row =>
        row.patchId === 'aevora-observation' && row.enabled && row.fiberPhase === 'active'))
    } catch {
      if (current === revision) active.set(false)
    }
  }
  const off = ctx.remote.$on('plugin-manager/changed', () => { void read() })
  void read()
  return () => { revision++; off(); active.set(false) }
}
