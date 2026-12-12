/** A tab can display only the current subscription's most recent authorized snapshot. */
import { useEffect, useState } from 'react'

type Feed<T> = { follow(signal: AbortSignal): AsyncIterable<T | null> }

/** @param api - Mounted companion service. @returns Its current snapshot and an explicit retry. */
export function useCompanionFeed<T>(api: Feed<T> | undefined) {
  const [revision, refresh] = useState(0)
  const [state, set] = useState<{ api: Feed<T>; revision: number; snapshot: T | null; failed: boolean }>()
  useEffect(() => {
    if (!api) { set(undefined); return }
    const controller = new AbortController()
    const { signal } = controller
    const fail = () => { if (!signal.aborted) set({ api, revision, snapshot: null, failed: true }) }
    void (async () => {
      for await (const snapshot of api.follow(signal)) {
        if (signal.aborted) return
        set({ api, revision, snapshot, failed: false })
      }
    })().then(fail, fail)
    return () => controller.abort()
  }, [api, revision])
  const current = state && state.api === api && state.revision === revision ? state : undefined
  return { snapshot: current?.snapshot, failed: current?.failed, retry: () => refresh(count => count + 1) }
}
