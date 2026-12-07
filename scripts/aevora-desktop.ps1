param(
    [Parameter(Mandatory)]
    [ValidateSet('Start', 'Stop', 'Initialize')]
    [string] $Action,
    [switch] $Check
)

$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $repository 'apps\desktop'
$harnessHome = Join-Path $repository '.desktop-build\final-acceptance-home'
$userData = Join-Path $repository '.desktop-build\final-acceptance-user-data'
$profile = Join-Path $harnessHome 'profiles\desktop'
$pnpm = Join-Path $desktop 'node_modules\pnpm\bin\pnpm.mjs'
$controller = Join-Path $PSScriptRoot 'aevora-desktop-control.mjs'

function Get-AevoraDesktop {
    $userDataOption = [regex]::Escape("--user-data-dir=$userData")
    $appOption = [regex]::Escape($desktop)
    $owners = @(Get-CimInstance Win32_Process -Filter "Name = 'electron.exe'" | Where-Object {
        $_.CommandLine -match ('(?:^|\s)"?' + $userDataOption + '"?(?=\s|$)') -and
        $_.CommandLine -notmatch '(?:^|\s)--type='
    })
    if ($owners.Count -gt 1) { throw 'More than one process matches the Aevora acceptance instance.' }
    if ($owners.Count -eq 1) {
        $owner = $owners[0]
        if ($owner.ExecutablePath -ine $electron -or $owner.CommandLine -notmatch ('(?:^|\s)"?' + $appOption + '"?(?=\s|$)')) {
            throw 'Another Electron application is using the Aevora acceptance data.'
        }
        return $owner
    }
}

function Invoke-AevoraDesktopControl($owner, [string] $operation) {
    $portOption = [regex]::Match($owner.CommandLine, '(?:^|\s)"?--inspect=127\.0\.0\.1:(\d+)"?(?=\s|$)')
    if (-not $portOption.Success) { throw 'The running Aevora has no local control connection. Use its window or tray menu.' }
    $port = [int]$portOption.Groups[1].Value
    $listener = Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen -ErrorAction SilentlyContinue |
        Where-Object { $_.OwningProcess -eq $owner.ProcessId }
    if (-not $listener) { throw 'The local control connection does not belong to this Aevora instance.' }

    & $node $controller $operation $owner.ProcessId $port $desktop $harnessHome $userData
    if ($LASTEXITCODE -ne 0) { throw 'Aevora could not confirm the operation. Use its window or tray menu.' }
}

Push-Location -LiteralPath $repository
try {
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    if ($Action -eq 'Initialize') {
        $initializer = Join-Path $PSScriptRoot 'aevora-initialize-profile.mjs'
        & $node $initializer
        if ($LASTEXITCODE -ne 0) { throw 'Aevora could not initialize the local Desktop profile.' }
        return
    }
    if (-not (Test-Path -LiteralPath $controller -PathType Leaf)) { throw "Required file is missing: $controller" }
    if ($Action -eq 'Start') {
        foreach ($file in @($pnpm, (Join-Path $profile 'package.json'),
            (Join-Path $profile 'cordis.patch.yml'), (Join-Path $desktop 'lib\main.js'),
            (Join-Path $repository 'apps\desktop-host\lib\index.js'))) {
            if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required file is missing: $file" }
        }
        if (-not (Test-Path -LiteralPath $userData -PathType Container)) { throw "Aevora user data is missing: $userData" }
    }

    $electron = & $node -p "require('./apps/desktop/node_modules/electron')"
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $electron -PathType Leaf)) {
        throw 'The workspace Electron executable is unavailable.'
    }
    $running = Get-AevoraDesktop

    if ($Check) {
        if ($running) { Invoke-AevoraDesktopControl $running 'check' }
        else { Write-Host 'The Aevora Desktop process is not running.' }
        return
    }

    if ($Action -eq 'Stop') {
        if (-not $running) {
            Write-Host 'The Aevora Desktop process is not running. If Start.cmd is preparing it, wait for its window before exiting.'
            return
        }
        $process = Get-Process -Id $running.ProcessId
        Invoke-AevoraDesktopControl $running 'stop'
        if ($process.WaitForExit(5000)) { Write-Host 'Aevora Desktop has closed.' }
        else { Write-Host 'Exit requested. If Aevora asks about active work, confirm or cancel in its dialog.' }
        return
    }

    if ($running) { Invoke-AevoraDesktopControl $running 'focus'; return }

    $mutexKey = [Text.Encoding]::UTF8.GetBytes($userData.ToUpperInvariant())
    $sha256 = [Security.Cryptography.SHA256]::Create()
    try { $mutexId = [BitConverter]::ToString($sha256.ComputeHash($mutexKey)).Replace('-', '') }
    finally { $sha256.Dispose() }
    $mutex = [Threading.Mutex]::new($false, "Local\Aevora.FullDesktop.Start.$mutexId")
    $ownsStart = $false
    try {
        try { $ownsStart = $mutex.WaitOne(0) }
        catch [Threading.AbandonedMutexException] { $ownsStart = $true }
        if (-not $ownsStart) { Write-Host 'Aevora is already starting.'; return }
        $running = Get-AevoraDesktop
        if ($running) { Invoke-AevoraDesktopControl $running 'focus'; return }

        $observationEntry = Join-Path $repository 'packages\experimental\aevora-control\lib\observation.js'
        if (-not (Test-Path -LiteralPath $observationEntry -PathType Leaf)) { throw 'The Aevora observation build is missing. Prepare the current Desktop artifacts first.' }
        $observationModule = Join-Path $PSScriptRoot 'aevora-observation-entry.mjs'
        & $node (Join-Path $PSScriptRoot 'aevora-observation-profile.mjs') $profile ([Uri]::new($observationModule).AbsoluteUri)
        if ($LASTEXITCODE -ne 0) { throw 'Aevora could not prepare the observation entry in the existing profile.' }

        $env:DSH_HOME = $harnessHome
        $env:DSH_DESKTOP_USER_DATA_DIR = $userData
        # Stage the unpacked Desktop runtime on the project's drive during startup.
        $runtimeTemp = Join-Path $repository '.desktop-build\launch-temp'
        [IO.Directory]::CreateDirectory($runtimeTemp) | Out-Null
        $env:TEMP = $runtimeTemp
        $env:TMP = $runtimeTemp
        $env:DSH_DESKTOP_OPEN_DEVTOOLS = '0'
        $env:DSH_TELEMETRY_DISABLED = '1'
        $env:DSH_PRODUCT_ANALYTICS_OTLP_URL = 'http://127.0.0.1:9/v1/logs'
        $env:NO_PROXY = '127.0.0.1,localhost'
        $qqDecoder = Join-Path $repository '.desktop-build\qq-receive-tools\ffmpeg.exe'
        if (-not $env:AEVORA_QQ_FFMPEG -and (Test-Path -LiteralPath $qqDecoder -PathType Leaf)) {
            $env:AEVORA_QQ_FFMPEG = $qqDecoder
        }
        $env:pnpm_config_verify_deps_before_run = 'false'
        # Playwright's guarded Douyin search reads have response headers larger than Node's 16 KiB default.
        if ($env:NODE_OPTIONS -notmatch '(?:^|\s)--max-http-header-size(?:=|\s|$)') {
            $env:NODE_OPTIONS = ("$env:NODE_OPTIONS --max-http-header-size=32768").Trim()
        }
        foreach ($override in @('DSH_DESKTOP_DSH_DIR', 'DSH_DESKTOP_PNPM_ENTRY', 'DSH_DESKTOP_PRIMARY_RUNTIME_DIR')) {
            [Environment]::SetEnvironmentVariable($override, $null, 'Process')
        }

        Write-Host 'Starting the full Aevora Desktop with its existing profile.'
        & $node $pnpm --filter '@deepseek-ai/dsh-desktop' run start | ForEach-Object {
            ([string]$_) -replace '(?i)([?&]token=)[^\s&"]+', '$1[redacted]'
        }
        if ($LASTEXITCODE -ne 0) { throw "The desktop launcher exited with code $LASTEXITCODE." }
    } finally {
        if ($ownsStart) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
} catch {
    [Console]::Error.WriteLine("Aevora: $($_.Exception.Message)")
    exit 1
} finally {
    Pop-Location
}
