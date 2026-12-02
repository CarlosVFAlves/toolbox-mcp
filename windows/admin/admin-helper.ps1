# admin-helper.ps1 - runs ELEVATED, started by the scheduled task "ToolboxAdmin".
# Every request from an AI agent becomes a dialog showing the EXACT command; it only runs if a PERSON clicks Allow.
#
# Hardening rules for this file (keep them when editing):
#   * It lives in Program Files (only administrators can write it). Never run a copy from a user-writable folder.
#   * It NEVER reads $env: variables: a user-level environment can be changed by the agent without any approval
#     (HKCU\Environment) and the task inherits it. Paths come from Windows known folders and $PSScriptRoot.
#   * The request file is UNTRUSTED data written by the agent's user: size-capped, validated, sanitized, shown as data.
#   * Nothing is written as administrator inside a folder the agent's user can write, except deleting the request itself.
#     Markers, results, rate-limit state and the audit log live in 'results', which only administrators can write.
#   * The approved command is executed from memory (-EncodedCommand), never from a file that could change meanwhile.
param([switch]$SelfTest, [string]$TestCommand = '')
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'   # assignment only; do not load modules from the user's folders
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type -Namespace Toolbox -Name Win32 -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int c); [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetForegroundWindow(System.IntPtr h);'

# ---------- fixed locations (no environment variables) ----------
$WinDir = [Environment]::GetFolderPath('Windows')
$Sys32 = [Environment]::GetFolderPath('System')
$SysLetter = $WinDir.Substring(0, 1).ToUpper()
$Base = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'ToolboxAdmin'
$Pending = Join-Path $Base 'pending'     # the agent's user may CREATE files here (requests)
$Results = Join-Path $Base 'results'     # only administrators write here
$AuditFile = Join-Path $Results 'audit.log'
$StateFile = Join-Path $Results 'ratelimit.json'
$PowerShellExe = Join-Path $Sys32 'WindowsPowerShell\v1.0\powershell.exe'
$CmdExe = Join-Path $Sys32 'cmd.exe'
$TaskKill = Join-Path $Sys32 'taskkill.exe'

$MaxRequestBytes = 65536
$MaxCommandChars = 8000
$MaxOutputChars = 20000
$ResultRetentionHours = 24
$DefaultWriteLimitGb = 2.0
$ExpireWaitingSeconds = 300
$RateWindowSeconds = 60
$RateMaxRequests = 5
$DenyStreakLimit = 3
$CooldownSeconds = 300
$AllowedClients = @('Claude', 'Codex')

# ---------- language (catalog next to this script; lang.txt is written by the installer) ----------
$Lang = 'en'
try { $l = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'lang.txt') -TotalCount 1 -ErrorAction Stop).Trim(); if ($l -in @('en', 'pt-BR')) { $Lang = $l } } catch {}
$Catalog = $null
$catalogDir = $(if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'i18n')) { Join-Path $PSScriptRoot 'i18n' } else { Join-Path $PSScriptRoot '..\i18n' })   # fallback: running from the repo
try { $Catalog = [IO.File]::ReadAllText((Join-Path $catalogDir "$Lang.json"), [Text.Encoding]::UTF8) | ConvertFrom-Json } catch {}
function T([string]$key, [hashtable]$vars = @{}) {
  $s = $null
  if ($Catalog -and ($Catalog.PSObject.Properties.Name -contains $key)) { $s = [string]$Catalog.$key }
  if ($null -eq $s) { $s = $key }
  foreach ($k in $vars.Keys) { $s = $s.Replace('{' + $k + '}', [string]$vars[$k]) }
  return $s
}

# ---------- known-risk table (fixed text written by us, never by the assistant) ----------
$RiskTable = @(
  @{ rx = 'livedump|createdump|procdump|minidump|\.dmp\b|get-storagediagnosticinfo|xperf|\bwpr(\.exe)?\s|logman\s+(start|create)|pktmon'; key = 'risk_dump' },
  @{ rx = 'bcdedit|bootrec|bootsect'; key = 'risk_boot' },
  @{ rx = 'diskpart|format-volume|\bformat\s+[a-z]:|clear-disk|remove-partition|initialize-disk|resize-partition|set-disk'; key = 'risk_disk' },
  @{ rx = 'chkdsk\s.*/[frx]|fsutil\s+(dirty|repair)|\bsfc\b|dism\s.*/(restorehealth|cleanup)'; key = 'risk_repair' },
  @{ rx = 'reg(\.exe)?\s+(delete|add|import|load)|remove-item(property)?\s.*hk(lm|cu|cr)|set-itemproperty\s.*hklm|new-itemproperty\s.*hklm'; key = 'risk_registry' },
  @{ rx = '\bsc(\.exe)?\s+(create|config|delete|stop)|new-service|set-service|remove-service|stop-service|pnputil|devcon|verifier'; key = 'risk_services' },
  @{ rx = 'restart-computer|stop-computer|\bshutdown\b|\blogoff\b|wininit'; key = 'risk_restart' },
  @{ rx = 'remove-item\s.*-recurse|\brd\s+/s|\brmdir\s+/s|\bdel\s+/[fsq]|cipher\s+/w|sdelete'; key = 'risk_delete' },
  @{ rx = 'net\s+user|net\s+localgroup|add-localgroupmember|new-localuser|set-localuser'; key = 'risk_accounts' },
  @{ rx = 'set-mpreference|add-mpreference|disable-windowsoptionalfeature|netsh\s+advfirewall|set-netfirewall|new-netfirewallrule|disable-netfirewall'; key = 'risk_security' },
  @{ rx = 'invoke-expression|\biex\b|-encodedcommand|\s-enc\s|frombase64string|downloadstring|downloadfile|invoke-webrequest|\biwr\b|\bcurl\b|\bwget\b|bitsadmin|certutil.*urlcache|mshta|regsvr32|rundll32'; key = 'risk_download' }
)

function Get-Risks([string]$command) {
  $low = $command.ToLowerInvariant()
  $out = New-Object System.Collections.Generic.List[string]
  foreach ($r in $RiskTable) { if ($low -match $r.rx) { $out.Add($r.key) } }
  return $out.ToArray()
}

# ---------- request validation (the request is untrusted) ----------
# invisible / look-alike characters: zero-width, bidi controls, soft hyphen, Hangul fillers, variation selectors, tag characters,
# NEL / line & paragraph separators and exotic spaces (a command is shown as plain text: nothing may hide in it)
$HiddenChars = '[\u0085 ­͏؜ᅟᅠ ឴឵᠋-᠎ -‏ -  -⁯　ㅤ︀-️﻿ﾠ￹-￻]|\uDB40[\uDC00-\uDC7F]'
$ControlChars = '[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]'

function Get-OneLine([string]$s, [int]$max) {
  if ($null -eq $s) { return '' }
  $t = ($s -replace $ControlChars, ' ') -replace $HiddenChars, ' ' -replace '\s+', ' '
  $t = $t.Trim()
  if ($t.Length -gt $max) { $t = $t.Substring(0, $max) + '...' }
  return $t
}

function Test-Request($raw) {
  # returns @{ ok = $true; req = <clean request> } or @{ ok = $false; reason = '...' }
  $cmd = [string]$raw.command
  if (-not $cmd.Trim()) { return @{ ok = $false; reason = 'empty command' } }
  if ($cmd.Length -gt $MaxCommandChars) { return @{ ok = $false; reason = 'command too long' } }
  if ($cmd -match $HiddenChars -or $cmd -match $ControlChars) {
    return @{ ok = $false; reason = 'the command contains hidden/format/control characters (possible disguise); it was not shown or run' }
  }
  if ($cmd -match '\r(?!\n)') { return @{ ok = $false; reason = 'the command contains a lone carriage return (it can overwrite what is displayed)' } }
  $shell = $(if ([string]$raw.shell -eq 'cmd') { 'cmd' } else { 'powershell' })
  $client = [string]$raw.client
  if ($AllowedClients -notcontains $client) { $client = T 'unknown_client' }
  $d = $raw.declared
  $timeout = 120; try { $timeout = [int][Math]::Min([Math]::Max([double]$raw.timeoutSec, 5), 600) } catch {}
  $limit = $DefaultWriteLimitGb; try { if ($raw.writeLimitGb) { $limit = [Math]::Min([Math]::Max([double]$raw.writeLimitGb, 0.05), 100.0) } } catch {}
  return @{ ok = $true; req = [pscustomobject]@{
      command = $cmd; shell = $shell; client = $client; timeoutSec = $timeout; writeLimitGb = $limit
      reason = Get-OneLine ([string]$raw.reason) 400
      impact = Get-OneLine ([string]$d.impact) 300
      worstCase = Get-OneLine ([string]$d.worstCase) 300
      undo = Get-OneLine ([string]$d.undo) 300
      writes = Get-OneLine ([string]$d.writes) 300
    } }
}

# ---------- audit log (JSON lines: one escaped object per event, so text cannot forge extra lines) ----------
function Write-Audit([string]$event, [hashtable]$fields = @{}) {
  try {
    $o = [ordered]@{ ts = (Get-Date).ToString('s'); event = $event }
    foreach ($k in $fields.Keys) { $o[$k] = $fields[$k] }
    Add-Content -LiteralPath $AuditFile -Value ($o | ConvertTo-Json -Compress) -Encoding UTF8
  } catch {}
}

function Get-ShortHash([string]$s) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $b = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($s))
  return ((($b | ForEach-Object { $_.ToString('x2') }) -join '').Substring(0, 16))
}

function Write-Result([string]$id, [hashtable]$data, $req) {
  $data['id'] = $id
  if ($req) {
    $data['client'] = [string]$req.client
    $sum = ([string]$req.command -replace '\s+', ' ')
    if ($sum.Length -gt 160) { $sum = $sum.Substring(0, 160) + '...' }
    $data['summary'] = $sum
  }
  $data['when'] = (Get-Date).ToString('s')
  [IO.File]::WriteAllText((Join-Path $Results "$id.json"), ($data | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))
}

# ---------- rate limit / cooldown (state kept in 'results', measured with OUR clock) ----------
function Get-RateState {
  try { return ([IO.File]::ReadAllText($StateFile) | ConvertFrom-Json) } catch { return [pscustomobject]@{ recent = @(); denyStreak = 0; cooldownUntil = 0 } }
}
function Save-RateState($s) { try { [IO.File]::WriteAllText($StateFile, ($s | ConvertTo-Json -Compress)) } catch {} }
function Test-RateLimited {
  $now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $s = Get-RateState
  if ($now -lt [int64]$s.cooldownUntil) { return 'cooldown after repeated denied/expired requests' }
  $recent = @($s.recent | Where-Object { ($now - [int64]$_) -lt ($RateWindowSeconds * 1000) })
  if ($recent.Count -ge $RateMaxRequests) { $s.recent = $recent; Save-RateState $s; return 'too many requests in a short time' }
  $s.recent = @($recent + $now); Save-RateState $s
  return $null
}
function Register-Outcome([string]$decision) {
  $s = Get-RateState
  # only an ALLOWED request resets the streak: an agent must not be able to clear it by withdrawing (cancelling) requests
  if ($decision -in @('denied', 'expired')) { $s.denyStreak = [int]$s.denyStreak + 1 } elseif ($decision -eq 'permitted') { $s.denyStreak = 0 }
  if ([int]$s.denyStreak -ge $DenyStreakLimit) { $s.cooldownUntil = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + ($CooldownSeconds * 1000); $s.denyStreak = 0 }
  Save-RateState $s
}

# ---------- facts measured by the helper (independent of what the assistant writes) ----------
function Get-Facts($req) {
  $lines = New-Object System.Collections.Generic.List[string]
  $alerts = New-Object System.Collections.Generic.List[string]
  $referenced = @{}
  foreach ($m in [regex]::Matches([string]$req.command, '(?i)\b([a-z]):[\\/]')) { $referenced[$m.Groups[1].Value.ToUpper()] = $true }
  $referenced[$SysLetter] = $true
  foreach ($d in [IO.DriveInfo]::GetDrives()) {
    if ($d.DriveType -ne 'Fixed' -or -not $d.IsReady) { continue }
    $letter = $d.Name.Substring(0, 1).ToUpper()
    $freeGb = $d.AvailableFreeSpace / 1GB; $totalGb = $d.TotalSize / 1GB; $pct = 100.0 * $d.AvailableFreeSpace / $d.TotalSize
    $lines.Add((T 'fact_disk' @{ letter = $letter; free = ('{0:N1}' -f $freeGb); total = ('{0:N0}' -f $totalGb); pct = ('{0:N0}' -f $pct) }))
    if ($referenced.ContainsKey($letter) -and ($pct -lt 5 -or $freeGb -lt 20)) {
      $alerts.Add((T 'alert_space' @{ letter = $letter; free = ('{0:N1}' -f $freeGb); pct = ('{0:N0}' -f $pct) }))
    }
    if ($letter -eq $SysLetter -and ($req.writeLimitGb + 5) -gt $freeGb) {
      $alerts.Add((T 'alert_limit' @{ limit = ('{0:N1}' -f $req.writeLimitGb); letter = $letter; free = ('{0:N1}' -f $freeGb) }))
    }
  }
  try {
    [void](Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'")
    Start-Sleep -Milliseconds 800
    $disk = Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk -Filter "Name='_Total'"
    $cpu = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'"
    $busy = [int]$disk.PercentDiskTime; $queue = [double]$disk.CurrentDiskQueueLength
    $lines.Add((T 'fact_load' @{ busy = $busy; queue = ('{0:N1}' -f $queue); cpu = [int]$cpu.PercentProcessorTime }))
    if ($busy -ge 80 -or $queue -ge 4) { $alerts.Add((T 'alert_busy' @{ busy = $busy; queue = ('{0:N1}' -f $queue) })) }
  } catch { $lines.Add((T 'fact_noload')) }
  try {
    $os = Get-CimInstance Win32_OperatingSystem
    $ramPct = 100.0 * $os.FreePhysicalMemory / $os.TotalVisibleMemorySize
    $lines.Add((T 'fact_ram' @{ free = ('{0:N1}' -f ($os.FreePhysicalMemory / 1MB)); pct = ('{0:N0}' -f $ramPct) }))
    if ($ramPct -lt 10) { $alerts.Add((T 'alert_ram' @{ pct = ('{0:N0}' -f $ramPct) })) }
  } catch {}
  return @{ lines = $lines.ToArray(); alerts = $alerts.ToArray() }
}

# ---------- dialog ----------
function Add-Text($rtb, [string]$text, [Drawing.Color]$color, [bool]$bold = $false, [float]$size = 9.5) {
  $rtb.SelectionStart = $rtb.TextLength; $rtb.SelectionLength = 0
  $rtb.SelectionColor = $color
  $style = $(if ($bold) { [Drawing.FontStyle]::Bold } else { [Drawing.FontStyle]::Regular })
  $rtb.SelectionFont = New-Object Drawing.Font('Segoe UI', $size, $style)
  $rtb.SelectedText = $text
}

function Show-Dialog($req, [string]$hash, $facts, [string[]]$riskKeys, [string]$requestPath) {
  $script:decision = 'expired'
  $script:mouseSeen = $false
  $needsAck = (($riskKeys.Count -gt 0) -or ($facts.alerts.Count -gt 0))
  $delay = $(if ($needsAck) { 10.0 } else { 2.5 })
  $wait = $(if ($needsAck) { 120 } else { 90 })
  $red = [Drawing.Color]::FromArgb(180, 0, 0); $gray = [Drawing.Color]::FromArgb(70, 70, 70); $black = [Drawing.Color]::Black
  $orange = [Drawing.Color]::FromArgb(200, 90, 0)
  $lineCount = ($req.command -split "`n").Count

  $form = New-Object Windows.Forms.Form
  $form.Text = T 'dlg_title'
  $form.ClientSize = New-Object Drawing.Size(820, 690)
  $form.StartPosition = 'CenterScreen'; $form.TopMost = $true
  $form.FormBorderStyle = 'FixedDialog'; $form.MaximizeBox = $false; $form.MinimizeBox = $false; $form.ControlBox = $false

  $banner = New-Object Windows.Forms.Label
  $banner.Text = '  ' + (T 'dlg_banner' @{ client = $req.client }) + $(if ($needsAck) { T 'dlg_banner_risk' } else { '' })
  $banner.BackColor = [Drawing.Color]::DarkRed; $banner.ForeColor = [Drawing.Color]::White
  $banner.Font = New-Object Drawing.Font('Segoe UI', 12.5, [Drawing.FontStyle]::Bold)
  $banner.SetBounds(0, 0, 820, 46); $banner.TextAlign = 'MiddleLeft'; $form.Controls.Add($banner)

  # 1) the COMMAND comes first, in its own control (the assistant's text can never push it off screen)
  $lc = New-Object Windows.Forms.Label
  $lc.Text = T 'cmd_label' @{ lines = $lineCount; chars = $req.command.Length; shell = $req.shell }
  $lc.SetBounds(14, 52, 792, 20); $lc.Font = New-Object Drawing.Font('Segoe UI', 9, [Drawing.FontStyle]::Bold); $form.Controls.Add($lc)
  $tc = New-Object Windows.Forms.TextBox
  $tc.Multiline = $true; $tc.ReadOnly = $true; $tc.ScrollBars = 'Vertical'; $tc.WordWrap = $true   # wrap: nothing can hide off to the right
  $tc.Text = ($req.command -replace "`r?`n", "`r`n")
  $tc.Font = New-Object Drawing.Font('Consolas', 10); $tc.SetBounds(14, 74, 792, 172); $form.Controls.Add($tc)
  $ll = New-Object Windows.Forms.Label
  $ll.SetBounds(14, 248, 792, 18); $ll.ForeColor = $orange; $ll.Font = New-Object Drawing.Font('Segoe UI', 9, [Drawing.FontStyle]::Bold)
  if ($req.command -match '\s{15,}') { $ll.Text = T 'cmd_padding' }
  elseif ($lineCount -gt 8 -or $req.command.Length -gt 600) { $ll.Text = T 'cmd_long' }
  $form.Controls.Add($ll)
  # the END of the command is always visible, whatever padding or length the assistant used
  $flat = ($req.command -replace '\s+', ' ').Trim()
  $tail = $(if ($flat.Length -gt 110) { '...' + $flat.Substring($flat.Length - 110) } else { $flat })
  $lt2 = New-Object Windows.Forms.Label
  $lt2.Text = T 'cmd_tail' @{ tail = $tail }
  $lt2.SetBounds(14, 268, 792, 20); $lt2.Font = New-Object Drawing.Font('Consolas', 9); $lt2.ForeColor = $gray; $form.Controls.Add($lt2)

  # 2) measured facts, known risks and (last, separate, labeled) what the assistant declared
  $rtb = New-Object Windows.Forms.RichTextBox
  $rtb.ReadOnly = $true; $rtb.BackColor = [Drawing.Color]::White; $rtb.BorderStyle = 'FixedSingle'; $rtb.DetectUrls = $false
  $rtb.SetBounds(14, 292, 792, 288); $rtb.ScrollBars = 'Vertical'
  Add-Text $rtb ((T 'facts_header') + "`n") $gray $true
  foreach ($x in $facts.lines) { Add-Text $rtb "  $x`n" $black }
  foreach ($a in $facts.alerts) { Add-Text $rtb "  ! $a`n" $red $true }
  Add-Text $rtb ("`n" + (T 'risk_header') + "`n") $gray $true
  if ($riskKeys.Count -gt 0) { foreach ($k in $riskKeys) { Add-Text $rtb ("  ! " + (T $k) + "`n") $red $true } }
  else { Add-Text $rtb ("  " + (T 'risk_none') + "`n") $black }
  Add-Text $rtb ("`n" + (T 'declared_header') + "`n") $orange $true
  $np = T 'not_provided'
  foreach ($pair in @(@('lbl_reason', $req.reason), @('lbl_impact', $req.impact), @('lbl_worst', $req.worstCase), @('lbl_undo', $req.undo), @('lbl_writes', $req.writes))) {
    Add-Text $rtb ("  " + (T $pair[0]) + ": " + $(if ($pair[1]) { $pair[1] } else { $np }) + "`n") $black
  }
  Add-Text $rtb ("  " + (T 'lbl_limit') + ": " + (T 'limit_note' @{ gb = ('{0:N1}' -f $req.writeLimitGb) }) + "`n") $black
  $rtb.SelectionStart = 0; $rtb.ScrollToCaret(); $form.Controls.Add($rtb)

  $chk = New-Object Windows.Forms.CheckBox
  $chk.Text = T 'chk_ack'; $chk.SetBounds(14, 586, 792, 24); $chk.ForeColor = $red
  $chk.Font = New-Object Drawing.Font('Segoe UI', 9.5, [Drawing.FontStyle]::Bold); $chk.Visible = $needsAck; $form.Controls.Add($chk)

  $lt = New-Object Windows.Forms.Label; $lt.SetBounds(14, 622, 480, 56); $lt.Font = New-Object Drawing.Font('Segoe UI', 9); $form.Controls.Add($lt)
  $deny = New-Object Windows.Forms.Button; $deny.Text = T 'btn_deny'; $deny.SetBounds(520, 632, 130, 46)
  $deny.Font = New-Object Drawing.Font('Segoe UI', 10, [Drawing.FontStyle]::Bold)
  $allow = New-Object Windows.Forms.Button; $allow.Text = T 'btn_allow'; $allow.SetBounds(660, 632, 146, 46); $allow.Enabled = $false
  $allow.BackColor = [Drawing.Color]::Firebrick; $allow.ForeColor = [Drawing.Color]::White; $allow.Font = New-Object Drawing.Font('Segoe UI', 9, [Drawing.FontStyle]::Bold)
  $form.Controls.Add($deny); $form.Controls.Add($allow)
  $form.AcceptButton = $deny; $form.CancelButton = $deny   # Enter / Esc = Deny; Allow only by clicking
  $deny.Add_Click({ $script:decision = 'denied'; $form.Close() })
  $allow.Add_Click({ $script:decision = 'allowed'; $form.Close() })

  $start = Get-Date
  $timer = New-Object Windows.Forms.Timer; $timer.Interval = 300
  $timer.Add_Tick({
    $el = ((Get-Date) - $start).TotalSeconds
    $left = [int][Math]::Max(0, $wait - $el)
    $remain = [Math]::Max(0, $delay - $el)
    if ($form.Bounds.Contains([Windows.Forms.Cursor]::Position)) { $script:mouseSeen = $true }   # a human must actually reach the window
    $ready = (($remain -le 0) -and $script:mouseSeen -and ((-not $needsAck) -or $chk.Checked))
    $allow.Enabled = $ready
    $msg = T 'timer_deny' @{ s = $left; hash = $hash }
    if ($remain -gt 0) { $msg += "`n" + (T 'timer_wait' @{ s = [int][Math]::Ceiling($remain) }) }
    elseif (-not $script:mouseSeen) { $msg += "`n" + (T 'timer_mouse') }
    elseif ($needsAck -and -not $chk.Checked) { $msg += "`n" + (T 'timer_check') }
    $lt.Text = $msg
    if (-not (Test-Path -LiteralPath $requestPath)) { $script:decision = 'cancelled'; $form.Close() }   # the agent withdrew the request
    elseif ($left -le 0) { $script:decision = 'expired'; $form.Close() }
  })
  # The helper is started hidden; Windows replaces the FIRST show request of such a process with "hidden", so ask again.
  $form.Add_Shown({ [void][Toolbox.Win32]::ShowWindow($form.Handle, 5); $form.Activate(); [void][Toolbox.Win32]::SetForegroundWindow($form.Handle); $deny.Focus(); [Media.SystemSounds]::Exclamation.Play(); $timer.Start() })
  [void]$form.ShowDialog()
  $timer.Stop(); $timer.Dispose(); $form.Dispose()
  return $script:decision
}

# ---------- execution ----------
function Expand-Safe([string]$s) {
  # expand only well-known variables from trusted literals (never from the process environment)
  $map = @{ 'SystemRoot' = $WinDir; 'windir' = $WinDir; 'SystemDrive' = $WinDir.Substring(0, 2); 'ProgramFiles' = [Environment]::GetFolderPath('ProgramFiles');
    'ProgramData' = [Environment]::GetFolderPath('CommonApplicationData'); 'ProgramFiles(x86)' = [Environment]::GetFolderPath('ProgramFilesX86') }
  return [regex]::Replace($s, '%([^%]+)%', { param($m) $k = $m.Groups[1].Value; if ($map.ContainsKey($k)) { $map[$k] } else { $m.Value } })
}

function Set-CleanEnvironment($psi) {
  $psi.EnvironmentVariables.Clear()
  $machine = [Environment]::GetEnvironmentVariables('Machine')   # HKLM only: the agent's user cannot change it
  foreach ($k in $machine.Keys) { $psi.EnvironmentVariables[[string]$k] = Expand-Safe ([string]$machine[$k]) }
  $fixed = @{
    'SystemRoot' = $WinDir; 'windir' = $WinDir; 'SystemDrive' = $WinDir.Substring(0, 2); 'ComSpec' = $CmdExe
    'PSModulePath' = (Join-Path $Sys32 'WindowsPowerShell\v1.0\Modules')
    'TEMP' = (Join-Path $WinDir 'Temp'); 'TMP' = (Join-Path $WinDir 'Temp')
    'ProgramData' = [Environment]::GetFolderPath('CommonApplicationData'); 'ProgramFiles' = [Environment]::GetFolderPath('ProgramFiles')
    'USERNAME' = [Environment]::UserName; 'USERPROFILE' = [Environment]::GetFolderPath('UserProfile')
    'APPDATA' = [Environment]::GetFolderPath('ApplicationData'); 'LOCALAPPDATA' = [Environment]::GetFolderPath('LocalApplicationData')
    'NoDefaultCurrentDirectoryInExePath' = '1'
  }
  foreach ($k in $fixed.Keys) { $psi.EnvironmentVariables[$k] = $fixed[$k] }
  if ($psi.EnvironmentVariables.ContainsKey('Path')) { $psi.EnvironmentVariables['Path'] = "$Sys32;$WinDir;$(Join-Path $Sys32 'Wbem');$(Join-Path $Sys32 'WindowsPowerShell\v1.0')" }
}

function Clean-Stderr([string]$s) {
  # with -EncodedCommand PowerShell writes stderr as CLIXML: keep only the real error text
  if (-not $s -or $s -notmatch '^#< CLIXML') { return $s }
  $parts = [regex]::Matches($s, '<S S="Error">(.*?)</S>', 'Singleline')
  $t = (($parts | ForEach-Object { $_.Groups[1].Value }) -join '')
  $t = $t -replace '_x000D__x000A_', "`n" -replace '_x000D_', '' -replace '_x000A_', "`n"
  return [Net.WebUtility]::HtmlDecode($t)
}

function Stop-Tree($proc) { try { & $TaskKill /PID $proc.Id /T /F 2>$null | Out-Null } catch {} }

function Invoke-Approved($req) {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  $psi = New-Object Diagnostics.ProcessStartInfo
  if ($req.shell -eq 'cmd') {
    $psi.FileName = $CmdExe
    $psi.Arguments = '/d /s /c "chcp 65001 >nul & ' + $req.command + '"'
  } else {
    $psi.FileName = $PowerShellExe
    $text = '$ProgressPreference=''SilentlyContinue''; [Console]::OutputEncoding=[Text.Encoding]::UTF8; ' + $req.command
    $psi.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ' + [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($text))
  }
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = [Text.Encoding]::UTF8; $psi.StandardErrorEncoding = [Text.Encoding]::UTF8
  $psi.WorkingDirectory = $Sys32   # never a folder the agent's user controls (planted .bat/.dll)
  Set-CleanEnvironment $psi
  $initial = @{}
  foreach ($d in [IO.DriveInfo]::GetDrives()) { if ($d.DriveType -eq 'Fixed' -and $d.IsReady) { $initial[$d.Name] = $d.AvailableFreeSpace } }
  $proc = [Diagnostics.Process]::Start($psi)
  $tOut = $proc.StandardOutput.ReadToEndAsync(); $tErr = $proc.StandardError.ReadToEndAsync()
  $timedOut = $false; $aborted = ''
  $deadline = (Get-Date).AddSeconds($req.timeoutSec)
  while (-not $proc.WaitForExit(1000)) {
    if ((Get-Date) -gt $deadline) { Stop-Tree $proc; $timedOut = $true; break }
    # write watchdog: abort if the disks lose more than the declared limit, or the system disk nearly fills up
    $drop = 0.0; $sysFree = [double]::MaxValue
    foreach ($d in [IO.DriveInfo]::GetDrives()) {
      if ($d.DriveType -ne 'Fixed' -or -not $d.IsReady) { continue }
      if ($initial.ContainsKey($d.Name)) { $q = $initial[$d.Name] - $d.AvailableFreeSpace; if ($q -gt 0) { $drop += $q } }
      if ($d.Name.StartsWith($WinDir.Substring(0, 2))) { $sysFree = $d.AvailableFreeSpace }
    }
    if ($drop -gt ($req.writeLimitGb * 1GB)) { Stop-Tree $proc; $aborted = ('wrote more than {0:N1} GB to disks (the limit of this request)' -f $req.writeLimitGb); break }
    if ($sysFree -lt 2GB) { Stop-Tree $proc; $aborted = 'free space on the system disk dropped below 2 GB'; break }
  }
  [void]$proc.WaitForExit(3000); [void]$tOut.Wait(3000); [void]$tErr.Wait(3000)
  $out = ''
  if ($tOut.IsCompleted) { $out += $tOut.Result }
  if ($tErr.IsCompleted) { $e = Clean-Stderr $tErr.Result; if ($e.Trim()) { $out += "`n[stderr]`n" + $e } }
  if ($out.Length -gt $MaxOutputChars) { $out = $out.Substring(0, $MaxOutputChars) + "`n[...output cut at $MaxOutputChars characters]" }
  $code = $(if ($timedOut -or $aborted) { -1 } else { $proc.ExitCode })
  return @{ exitCode = $code; timedOut = $timedOut; aborted = $aborted; output = $out; durationMs = [int]$sw.ElapsedMilliseconds }
}

# ---------- one request ----------
function Read-RequestFile($file) {
  # returns the parsed JSON object, or $null. Never throws and never echoes parser/exception text.
  try {
    $fs = New-Object IO.FileStream($file.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    try {
      if ($fs.Length -gt $MaxRequestBytes) { return $null }   # measured on the OPEN stream: the file cannot grow between check and read
      $buffer = New-Object byte[] ($MaxRequestBytes + 1)
      $n = $fs.Read($buffer, 0, $buffer.Length)
      if ($n -gt $MaxRequestBytes) { return $null }
      $text = [Text.Encoding]::UTF8.GetString($buffer, 0, $n)
    } finally { $fs.Dispose() }
    return ($text.TrimStart([char]0xFEFF) | ConvertFrom-Json)
  } catch { return $null }
}

function Invoke-Request($file) {
  $id = [IO.Path]::GetFileNameWithoutExtension($file.Name)
  $req = $null
  try {
    if ($id -notmatch '^[0-9a-fA-F-]{36}$') { Remove-Item -LiteralPath $file.FullName -Force; return }
    [IO.File]::WriteAllText((Join-Path $Results "$id.seen"), '')   # marker in the admin-only folder
    $raw = Read-RequestFile $file
    if ($null -eq $raw -or [string]$raw.id -ne $id) {
      Write-Audit 'invalid' @{ id = $id; reason = 'unreadable request file' }
      Write-Result $id @{ decision = 'invalid'; hash = ''; output = 'invalid request file' } $null; return
    }
    $v = Test-Request $raw
    if (-not $v.ok) {
      Write-Audit 'invalid' @{ id = $id; reason = $v.reason }
      Write-Result $id @{ decision = 'invalid'; hash = ''; output = $v.reason } $null; return
    }
    $req = $v.req
    $hash = Get-ShortHash ("$($req.shell)`n$($req.command)")
    $limited = Test-RateLimited
    if ($limited) {
      Write-Audit 'rate_limited' @{ id = $id; hash = $hash; client = $req.client; reason = $limited }
      Write-Result $id @{ decision = 'rate_limited'; hash = $hash; output = $limited } $req; return
    }
    $risks = @(Get-Risks $req.command)
    $facts = Get-Facts $req
    Write-Audit 'request' @{ id = $id; hash = $hash; client = $req.client; shell = $req.shell; writeLimitGb = $req.writeLimitGb; reason = $req.reason
      impact = $req.impact; worstCase = $req.worstCase; undo = $req.undo; writes = $req.writes; alerts = @($facts.alerts); risks = $risks; command = $req.command }
    $decision = Show-Dialog $req $hash $facts $risks $file.FullName
    if ($decision -eq 'allowed') {
      Write-Audit 'allowed' @{ id = $id; hash = $hash }
      [IO.File]::WriteAllText((Join-Path $Results "$id.running"), '')   # lets the caller know the command may be running
      $r = Invoke-Approved $req
      Write-Audit 'executed' @{ id = $id; exitCode = $r.exitCode; timedOut = $r.timedOut; aborted = $r.aborted; ms = $r.durationMs }
      Write-Result $id @{ decision = 'permitted'; hash = $hash; exitCode = $r.exitCode; timedOut = $r.timedOut; aborted = $r.aborted; output = $r.output; durationMs = $r.durationMs } $req
      Register-Outcome 'permitted'
    } else {
      Write-Audit $decision @{ id = $id; hash = $hash }
      Write-Result $id @{ decision = $decision; hash = $hash } $req
      Register-Outcome $decision
    }
  } catch {
    Write-Audit 'error' @{ id = $id; message = $_.Exception.Message }
    try { Write-Result $id @{ decision = 'error'; output = 'the administrator helper failed' } $req } catch {}
  } finally {
    Remove-Item -LiteralPath $file.FullName -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath (Join-Path $Results "$id.running") -Force -ErrorAction SilentlyContinue
  }
}

# ---------- self test (no dialog, nothing executed): used by the automated tests ----------
if ($SelfTest) {
  $raw = [pscustomobject]@{ command = $TestCommand; shell = 'powershell'; client = 'Claude'; declared = [pscustomobject]@{} }
  $v = Test-Request $raw
  if (-not $v.ok) { @{ valid = $false; reason = $v.reason } | ConvertTo-Json -Compress; exit 0 }
  @{ valid = $true; risks = @(Get-Risks $v.req.command); facts = (Get-Facts $v.req) } | ConvertTo-Json -Depth 5 -Compress
  exit 0
}

$me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($me)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { exit 3 }

Write-Audit 'helper_started'   # proves the scheduled task really runs the helper (the installer checks for this line)

# housekeeping: old results (only administrators can delete inside 'results')
Get-ChildItem -LiteralPath $Results -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'audit.log' -and $_.Name -ne 'ratelimit.json' -and $_.LastWriteTime -lt (Get-Date).AddHours(-$ResultRetentionHours) } | Remove-Item -Force -ErrorAction SilentlyContinue

# queue: one request at a time, in order of FIRST SIGHT (our own clock; timestamps inside the file are ignored).
# The helper leaves a few seconds after the queue is empty.
$firstSeen = [ordered]@{}
$idleSince = Get-Date
while ($true) {
  $files = @(Get-ChildItem -LiteralPath $Pending -Filter *.json -File -ErrorAction SilentlyContinue | Where-Object { -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) })
  foreach ($f in $files) { if (-not $firstSeen.Contains($f.Name)) { $firstSeen[$f.Name] = Get-Date } }
  $next = $null
  foreach ($name in @($firstSeen.Keys)) {
    $f = $files | Where-Object { $_.Name -eq $name } | Select-Object -First 1
    if (-not $f) { $firstSeen.Remove($name); continue }
    if (((Get-Date) - $firstSeen[$name]).TotalSeconds -gt $ExpireWaitingSeconds) {
      $eid = [IO.Path]::GetFileNameWithoutExtension($name)
      if ($eid -match '^[0-9a-fA-F-]{36}$') { Write-Audit 'expired' @{ id = $eid; reason = 'waited too long in the queue' }; try { Write-Result $eid @{ decision = 'expired'; hash = '' } $null } catch {} }
      Remove-Item -LiteralPath $f.FullName -Force -ErrorAction SilentlyContinue; $firstSeen.Remove($name); continue
    }
    $next = $f; break
  }
  if (-not $next) {
    if (((Get-Date) - $idleSince).TotalSeconds -gt 6) { break }
    Start-Sleep -Milliseconds 500; continue
  }
  $idleSince = Get-Date
  Invoke-Request $next
  $firstSeen.Remove($next.Name)
}
