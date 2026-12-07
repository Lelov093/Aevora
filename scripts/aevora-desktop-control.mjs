/** Focus or gracefully quit the owned workspace Desktop through its local Electron inspector. */
import { on, once } from 'node:events'
import { normalize } from 'node:path'

const actions = new Map([
  ['focus', "app.emit('second-instance')"],
  ['stop', 'app.quit()'],
])
const electronApp = "process.getBuiltinModule('module').createRequire(process.execPath)('electron').app"

async function evaluate(socket, id, expression) {
  const messages = on(socket, 'message', { signal: AbortSignal.timeout(4000) })
  try {
    socket.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
    for await (const [message] of messages) {
      const reply = JSON.parse(message.data)
      if (reply.id !== id) continue
      if (reply.error || reply.result?.exceptionDetails || !reply.result?.result) {
        throw new Error('The Desktop did not accept the control request.')
      }
      return reply.result.result.value
    }
    throw new Error('The control connection closed.')
  } finally {
    await messages.return()
  }
}

function sameWindowsPath(actual, expected) {
  return typeof actual === 'string' && normalize(actual).toLowerCase() === normalize(expected).toLowerCase()
}

async function controlDesktop(operation, processId, portNumber, desktop, harnessHome, userData) {
  if (operation !== 'check' && !actions.has(operation)) throw new Error('Unknown Desktop operation.')
  const port = Number(portNumber)
  const ownerPid = Number(processId)
  if (!Number.isInteger(port) || port < 1 || port > 65_535 || !Number.isInteger(ownerPid) || ownerPid < 1) {
    throw new Error('Invalid local Desktop address or process.')
  }

  const address = `127.0.0.1:${port}`
  const response = await fetch(`http://${address}/json/list`, { redirect: 'error', signal: AbortSignal.timeout(4000) })
  if (!response.ok) throw new Error('The local Desktop control connection is unavailable.')
  const targets = await response.json()
  const target = targets.find(item => item.type === 'node' && typeof item.webSocketDebuggerUrl === 'string')
  if (!target || !target.webSocketDebuggerUrl.startsWith(`ws://${address}/`)) {
    throw new Error('A local Desktop control target was not found.')
  }

  const socket = new WebSocket(target.webSocketDebuggerUrl)
  try {
    await once(socket, 'open', { signal: AbortSignal.timeout(4000) })
    const identity = await evaluate(socket, 1, `(() => {
      const app = ${electronApp}
      return { pid: process.pid, directory: app.getAppPath(),
        harnessHome: process.env.DSH_HOME, userData: app.getPath('userData') }
    })()`)
    if (identity?.pid !== ownerPid || !sameWindowsPath(identity.directory, desktop) ||
        !sameWindowsPath(identity.harnessHome, harnessHome) || !sameWindowsPath(identity.userData, userData)) {
      throw new Error('The running Desktop does not match the configured Aevora acceptance profile.')
    }

    const action = actions.get(operation)
    if (action === undefined) {
      console.log(`Verified the running full Aevora Desktop (PID ${ownerPid}).`)
      return
    }
    await evaluate(socket, 2, `(() => {
      const app = ${electronApp}
      setImmediate(() => { ${action} })
      return true
    })()`)
    if (operation === 'focus') console.log('Opened the existing Aevora Desktop window.')
  } finally {
    socket.close()
  }
}

try {
  await controlDesktop(...process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Aevora Desktop control failed.')
  process.exitCode = 1
}
