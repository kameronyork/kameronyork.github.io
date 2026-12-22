param([switch]$Local, [switch]$Direct, [switch]$Website, [switch]$Setup)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$runtimeNode = & (Join-Path $projectRoot '../../../scripts/windows-runtime.ps1')
if ($Setup) { Write-Host 'Windows runtime is ready.'; exit 0 }
Set-Location -LiteralPath $projectRoot
$entry = if ($Local) { 'host/index.js' } else { 'host/internet.js' }
$entryArgs = if ($Direct) { @('--direct') } else { @() }
& $runtimeNode $entry @entryArgs
exit $LASTEXITCODE
