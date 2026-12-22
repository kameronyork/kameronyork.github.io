$ErrorActionPreference = 'Stop'
$runtimeDir = Join-Path $PSScriptRoot '.cache/runtime'
$runtimeArchive = Join-Path $PSScriptRoot 'runtime-win-x64.zip'
$runtimeHashes = @{
    'node.exe' = '1C331340FA6CAC5E4294725959070A143FA0507195A78AD77EED7943F719AAC9'
    'cloudflared.exe' = '6957105ACAF646BD45A85F651057BDE93738A7124DC41D6324F8ABFE530A7264'
}
if (-not (Test-Path -LiteralPath (Join-Path $runtimeDir 'node.exe')) -or -not (Test-Path -LiteralPath (Join-Path $runtimeDir 'cloudflared.exe'))) {
    if ((Get-FileHash -LiteralPath $runtimeArchive -Algorithm SHA256).Hash -ne '58EE1F4FD32C2F512BB3561073533F88BEFB5FCA1EB802E8CCE3911027A5739C') { throw 'The bundled runtime archive is damaged. Download a fresh copy.' }
    Write-Host 'Preparing the bundled Windows tools (first run only)...'
    Expand-Archive -LiteralPath $runtimeArchive -DestinationPath $runtimeDir -Force
}
foreach ($runtimeName in $runtimeHashes.Keys) {
    if ((Get-FileHash -LiteralPath (Join-Path $runtimeDir $runtimeName) -Algorithm SHA256).Hash -ne $runtimeHashes[$runtimeName]) { throw "The cached $runtimeName is damaged. Remove scripts/.cache/runtime and run again." }
}
Write-Output (Join-Path $runtimeDir 'node.exe')
