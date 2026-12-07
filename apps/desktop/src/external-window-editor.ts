/** Read visible editor text rooted at a Win32 handle through UI Automation. */
import { execFile } from 'node:child_process'
import { isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type { ExternalWindowIdentity } from './external-window-provider.ts'

/** Maximum editor text length in UTF-16 code units. */
export const MAX_WINDOW_TEXT_LENGTH = 4096
const exec = promisify(execFile)

const READ_EDITOR = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$root = [Windows.Automation.AutomationElement]::FromHandle([IntPtr]::new($selectedHandle))
$identity = $root.Current
$result = @{
  hwnd = [long]$identity.NativeWindowHandle -band 4294967295L
  pid = $identity.ProcessId
  text = $null
}
if ($result.hwnd -eq $selectedHandle -and $result.pid -eq $selectedPid) {
  $element = [Windows.Automation.AutomationElement]
  $condition = [Windows.Automation.PropertyCondition]
  $control = [Windows.Automation.ControlType]
  $document = $condition::new($element::ControlTypeProperty, $control::Document)
  $edit = $condition::new($element::ControlTypeProperty, $control::Edit)
  $visible = $condition::new($element::IsOffscreenProperty, $false)
  $editor = [Windows.Automation.OrCondition]::new($document, $edit)
  $editable = [Windows.Automation.AndCondition]::new($visible, $editor)
  $controls = $root.FindAll([Windows.Automation.TreeScope]::Subtree, $editable)
  if ($controls.Count -eq 1 -and !$controls[0].Current.IsPassword) {
    $pattern = $null
    if ($controls[0].TryGetCurrentPattern([Windows.Automation.TextPattern]::Pattern, [ref]$pattern)) {
      $result.text = $pattern.DocumentRange.GetText($textLimit + 1)
    } elseif ($controls[0].TryGetCurrentPattern([Windows.Automation.ValuePattern]::Pattern, [ref]$pattern)) {
      $value = $pattern.Current.Value
      if ($value.Length -le $textLimit) { $result.text = $value }
    }
  }
}
ConvertTo-Json -InputObject $result -Compress
`

/**
 * Read one UI Automation subtree using Windows PowerShell's system UI Automation assemblies.
 * @param window - Native handle and process previously approved by the Desktop.
 * @param signal - Cancels the one-shot reader process.
 * @returns JSON with the root element's native identity and a bounded editor value or null.
 */
export async function readExternalWindowEditor(window: ExternalWindowIdentity, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const systemRoot = process.env.SystemRoot
  if (systemRoot === undefined || !isAbsolute(systemRoot)) throw new Error('Windows system directory is unavailable')
  if (window.hwnd <= 0n || window.hwnd > 0xffff_ffffn || !Number.isSafeInteger(window.pid) || window.pid <= 0) {
    throw new Error('Invalid native window identity')
  }
  const script = [
    `$selectedHandle = ${window.hwnd}L`, `$selectedPid = ${window.pid}`, `$textLimit = ${MAX_WINDOW_TEXT_LENGTH}`, READ_EDITOR,
  ].join('\n')
  const exe = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await exec(exe, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
  ], { signal, windowsHide: true, maxBuffer: 32 * 1024, encoding: 'utf8' })
  return stdout
}
