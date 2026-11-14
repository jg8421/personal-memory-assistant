param(
    [string]$InstallRoot = "$env:LOCALAPPDATA\PersonalMemory"
)

$ErrorActionPreference = 'Stop'
$InstallRoot = [System.IO.Path]::GetFullPath($InstallRoot)
$statePath = Join-Path $InstallRoot 'state'
New-Item -ItemType Directory -Path $statePath -Force | Out-Null
Set-Content -LiteralPath (Join-Path $statePath 'service.paused') -Value (Get-Date -Format o) -Encoding ascii
Remove-Item -LiteralPath (Join-Path $statePath 'service.manual-session') -ErrorAction SilentlyContinue
$servicePath = [System.IO.Path]::GetFullPath((Join-Path $InstallRoot 'src\service.mjs'))
$capturePath = Join-Path $InstallRoot 'scripts\capture-desktop.ps1'
$keeperPath = Join-Path $InstallRoot 'scripts\keep-android-sync.ps1'
$targets = Get-CimInstance Win32_Process |
    Where-Object { $_.CommandLine -and (
        ($_.Name -eq 'node.exe' -and $_.CommandLine.IndexOf($servicePath, [System.StringComparison]::OrdinalIgnoreCase) -ge 0) -or
        ($_.Name -in @('powershell.exe','pwsh.exe') -and ($_.CommandLine.IndexOf($capturePath, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 -or $_.CommandLine.IndexOf($keeperPath, [System.StringComparison]::OrdinalIgnoreCase) -ge 0))
    ) }
foreach ($target in $targets) {
    Stop-Process -Id $target.ProcessId -Force -ErrorAction SilentlyContinue
}
