# install-admin.ps1 - run ONCE, ELEVATED (Windows asks you to confirm: UAC).
# Installs the "administrator helper" of toolbox-mcp:
#   1) copies admin-helper.ps1 (+ language catalogs) to Program Files (only administrators can write there);
#   2) creates C:\ProgramData\ToolboxAdmin from scratch with locked permissions
#      (the agent's user can only CREATE request files in 'pending' and READ 'results'; only administrators write results/audit);
#   3) registers the scheduled task "ToolboxAdmin" (elevated, no extra UAC prompt, but the helper shows every command
#      and only runs it after a human click).
#
# Threat model in one paragraph (read SECURITY.md): this protects against mistakes and over-eager or prompt-injected agents.
# It does NOT protect against a malicious program running as the same administrator account. For stronger isolation run the
# agents in a separate standard user and use -RunAsUser <you> -AgentUser <agent account>.
#
# Parameters:
#   -RunAsUser  account the task runs as (default: the account running this installer)
#   -AgentUser  account the agents run as; gets create-only access to 'pending' and read access to 'results' (default: same as RunAsUser)
#   -Language   en | pt-BR (dialog language; default: from the system culture)
#   -Yes        skip the typed confirmation (for automation)
param([string]$RunAsUser = '', [string]$AgentUser = '', [string]$Language = '', [switch]$Yes)
$ErrorActionPreference = 'Stop'

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($me)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Run this as administrator.' -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1
}
if (-not $RunAsUser) { $RunAsUser = $me.Name }
if (-not $AgentUser) { $AgentUser = $RunAsUser }
if (-not $Language) { $Language = $(if ((Get-Culture).Name -like 'pt*') { 'pt-BR' } else { 'en' }) }
if ($Language -notin @('en', 'pt-BR')) { $Language = 'en' }

$src = Split-Path -Parent $PSCommandPath
$i18nSrc = Join-Path (Split-Path -Parent $src) 'i18n'
$msg = [IO.File]::ReadAllText((Join-Path $i18nSrc "$Language.json"), [Text.Encoding]::UTF8) | ConvertFrom-Json

# literal, trusted locations (never from the environment)
$Win = [Environment]::GetFolderPath('Windows'); $Sys32 = [Environment]::GetFolderPath('System')
$PF = [Environment]::GetFolderPath('ProgramFiles'); $PD = [Environment]::GetFolderPath('CommonApplicationData')
$codeDir = Join-Path $PF 'ToolboxAdmin'
$base = Join-Path $PD 'ToolboxAdmin'
$pending = Join-Path $base 'pending'; $results = Join-Path $base 'results'
$SYS = '*S-1-5-18'; $ADM = '*S-1-5-32-544'; $USR = '*S-1-5-32-545'

function Ica([string[]]$a) {
  & (Join-Path $Sys32 'icacls.exe') @a | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "icacls failed ($LASTEXITCODE): $($a -join ' ')" }
}
function Assert-RealFolder([string]$p) {
  if (Test-Path -LiteralPath $p) {
    $item = Get-Item -LiteralPath $p -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "$p is a link/junction: refusing to touch it" }
  }
}

try {
  $helperSrc = Join-Path $src 'admin-helper.ps1'
  $hash = (Get-FileHash -LiteralPath $helperSrc -Algorithm SHA256).Hash
  Write-Host ''
  Write-Host $msg.inst_title -ForegroundColor Cyan
  Write-Host $msg.inst_plan
  Write-Host ("  {0}" -f $msg.inst_hash)
  Write-Host "  $hash"
  Write-Host ('  installer SHA-256: {0}' -f (Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash)
  Write-Host "  source: $helperSrc"
  Write-Host "  task runs as: $RunAsUser   |   agent account: $AgentUser   |   language: $Language"
  if ($RunAsUser -eq $AgentUser) { Write-Host '  NOTE: same account for task and agent = weaker isolation (see SECURITY.md).' -ForegroundColor Yellow }
  if (-not $Yes) {
    $ans = Read-Host $msg.inst_confirm
    if ($ans.Trim().ToUpper() -notin @('YES', 'SIM')) { Write-Host $msg.inst_cancelled; Read-Host $msg.inst_close; exit 2 }
  }

  # stop a running helper before replacing it
  try { Stop-ScheduledTask -TaskName 'ToolboxAdmin' -ErrorAction SilentlyContinue } catch {}

  # 1) code folder: rebuilt from scratch so no stale or planted file survives
  Assert-RealFolder $codeDir
  if (Test-Path -LiteralPath $codeDir) { Remove-Item -LiteralPath $codeDir -Recurse -Force }
  New-Item -ItemType Directory -Path $codeDir | Out-Null
  Copy-Item -LiteralPath $helperSrc -Destination (Join-Path $codeDir 'admin-helper.ps1')
  Copy-Item -LiteralPath (Join-Path $src 'helper-launch.vbs') -Destination (Join-Path $codeDir 'helper-launch.vbs')
  Copy-Item -LiteralPath $i18nSrc -Destination (Join-Path $codeDir 'i18n') -Recurse
  [IO.File]::WriteAllText((Join-Path $codeDir 'lang.txt'), $Language, (New-Object Text.UTF8Encoding($false)))
  Ica @($codeDir, '/setowner', $ADM, '/T', '/C')
  Ica @($codeDir, '/inheritance:r', '/grant:r', "${SYS}:(OI)(CI)F", "${ADM}:(OI)(CI)F", "${USR}:(OI)(CI)RX")

  # 2) data folder: also rebuilt from scratch (an existing folder may have been pre-created by the agent's user)
  Assert-RealFolder $base
  if (Test-Path -LiteralPath $base) {
    $oldAudit = Join-Path $results 'audit.log'
    if (Test-Path -LiteralPath $oldAudit) { Copy-Item -LiteralPath $oldAudit -Destination (Join-Path $PD ("ToolboxAdmin-audit-{0:yyyyMMdd-HHmmss}.log" -f (Get-Date))) -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $base -Recurse -Force
  }
  New-Item -ItemType Directory -Path $base, $pending, $results | Out-Null
  Ica @($base, '/setowner', $ADM)
  Ica @($base, '/inheritance:r', '/grant:r', "${SYS}:(OI)(CI)F", "${ADM}:(OI)(CI)F", "${AgentUser}:(OI)(CI)RX")
  Ica @($pending, '/grant', "${AgentUser}:(RD,WD,X)", "${AgentUser}:(OI)(CI)(IO)M")   # create requests, but cannot delete or swap the folder itself
  # Between creating the folders and locking them (a few milliseconds) another process could have planted files here, owned by the wrong
  # account. A fresh install has nothing legitimate inside, so remove everything that is not one of our two folders, and verify the owner.
  Get-ChildItem -LiteralPath $base -Force | Where-Object { $_.Name -notin @('pending', 'results') } | Remove-Item -Recurse -Force
  foreach ($d in @($pending, $results)) { Get-ChildItem -LiteralPath $d -Force | Remove-Item -Recurse -Force }
  foreach ($d in @($base, $pending, $results, $codeDir)) {
    $owner = (Get-Acl -LiteralPath $d).Owner
    if ($owner -notmatch 'Administrators|Administradores') { throw "unexpected owner of $d : $owner" }
  }

  # 3) scheduled task. It runs helper-launch.vbs (in Program Files): a native host that removes the variables which could inject
  #    code into PowerShell (the task would otherwise inherit the user's environment), pins the system paths and starts the helper
  #    with no console window.
  $launcher = Join-Path $codeDir 'helper-launch.vbs'
  $action = New-ScheduledTaskAction -Execute (Join-Path $Sys32 'wscript.exe') -Argument ('//E:vbscript //B //Nologo "{0}"' -f $launcher)
  $principal = New-ScheduledTaskPrincipal -UserId $RunAsUser -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName 'ToolboxAdmin' -Action $action -Principal $principal -Settings $settings `
    -Description 'toolbox-mcp administrator helper: shows each command and only runs it after a human click.' -Force | Out-Null

  # self-test: really start the task and wait for the helper to say it is running (nothing is pending, so it exits by itself)
  $audit = Join-Path $results 'audit.log'
  Start-ScheduledTask -TaskName 'ToolboxAdmin'
  $alive = $false
  for ($i = 0; $i -lt 40 -and -not $alive; $i++) {
    Start-Sleep -Milliseconds 500
    if ((Test-Path -LiteralPath $audit) -and ((Get-Content -LiteralPath $audit -Raw) -match 'helper_started')) { $alive = $true }
  }
  if (-not $alive) { throw 'self-test failed: the scheduled task did not start the helper (no "helper_started" line in results\audit.log)' }

  Write-Host ''
  Write-Host $msg.inst_done -ForegroundColor Green
  Write-Host "  code : $codeDir"
  Write-Host "  data : $base   (results\audit.log is the audit trail)"
  Write-Host "  task : ToolboxAdmin (runs as $RunAsUser)"
} catch {
  Write-Host ("{0}: {1}" -f $msg.inst_failed, $_.Exception.Message) -ForegroundColor Red
}
Read-Host $msg.inst_close
