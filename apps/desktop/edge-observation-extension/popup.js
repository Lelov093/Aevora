import { approvedUrl, parsePairing } from './tab-source.js'

const zh = navigator.language.startsWith('zh')
const code = document.querySelector('#code')
const status = document.querySelector('[role=status]')
const start = document.querySelector('#start')
document.querySelector('#label').textContent = zh ? 'Aevora 配对码' : 'Aevora pairing code'
start.textContent = zh ? '连接此标签' : 'Connect this tab'
document.querySelector('#stop').textContent = zh ? '停止' : 'Stop'
const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true })
if (activeTab?.id !== undefined && await chrome.action.getBadgeText({ tabId: activeTab.id }) === '!') {
  status.textContent = zh
    ? '上次未能连接。请在 Aevora 重新取得配对码，然后留在目标标签。'
    : 'The connection failed. Get a new code from Aevora, then stay on the target tab.'
}
document.querySelector('form').addEventListener('submit', async event => {
  event.preventDefault()
  start.disabled = true
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    const pairing = code.value.trim()
    if (parsePairing(pairing) === undefined) {
      status.textContent = zh ? '请完整输入 Aevora 显示的新配对码，包括开头的前缀。'
        : 'Enter the full new pairing code shown in Aevora, including its prefix.'
      return
    }
    if (!approvedUrl(tab?.url) || tab?.id === undefined) {
      status.textContent = zh ? '请在指定窗口的公开抖音标签里打开扩展。' : 'Open the extension in the selected public Douyin tab.'
      return
    }
    const result = await chrome.runtime.sendMessage({ command: 'pair-tab', code: pairing, id: tab.id })
    if (result?.accepted !== true) throw new Error('The extension did not accept the pairing')
    window.close()
  } catch {
    status.textContent = zh ? '扩展未能开始配对。请重新打开扩展，并核对 Aevora 仍在等待连接。'
      : 'Pairing did not start. Reopen the extension and check that Aevora is still waiting.'
  } finally {
    start.disabled = false
  }
})
document.querySelector('#stop').addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ command: 'end-aevora-audio' })
  status.textContent = zh ? '已停止' : 'Stopped'
})
