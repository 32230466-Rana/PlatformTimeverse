$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
function Invoke-TimeVerseStep {
    param([string]$Program,[string[]]$Parameters)
    & $Program @Parameters
    if ($LASTEXITCODE -ne 0) { throw "$Program failed. No reset attempted." }
}
if (!(Test-Path .env)) { Invoke-TimeVerseStep node @('backend/init-env.mjs') }
Invoke-TimeVerseStep node @('backend/init-worker-env.mjs')
Invoke-TimeVerseStep docker @('compose','config','--quiet')
Invoke-TimeVerseStep docker @('info','--format','{{.ServerVersion}}')
$existing = docker volume ls --format '{{.Name}}'
if ($LASTEXITCODE) { throw 'Cannot inspect volumes' }
if ($existing -contains 'timeverse_pgdata') {
    $owner = docker volume inspect timeverse_pgdata --format '{{.Labels}}'
    if ($LASTEXITCODE -or $owner -notmatch 'com.docker.compose.project:timeverse( |\])') {throw 'Volume name collision. Inspect before continuing.'}
}
$running = docker compose ps --status running -q postgres
if ($LASTEXITCODE) {throw 'Cannot inspect project'}
if (!$running -and ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains 5433)) {throw 'Port 5433 is occupied'}
Invoke-TimeVerseStep docker @('compose','up','-d','--no-recreate','--wait','--wait-timeout','100','postgres')
Invoke-TimeVerseStep npm.cmd @('--prefix','backend','run','db')
Invoke-TimeVerseStep npm.cmd @('--prefix','backend','test')
# The worker is its own process with its own restricted login (TV-67).
$worker = Start-Process node -ArgumentList @('--env-file=../.env','worker.ts') -WorkingDirectory (Join-Path $PSScriptRoot 'backend') -NoNewWindow -PassThru
try { Invoke-TimeVerseStep npm.cmd @('--prefix','backend','run','dev') } finally { if ($worker -and !$worker.HasExited) { Stop-Process -Id $worker.Id } }
