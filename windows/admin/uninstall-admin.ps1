# uninstall-admin.ps1 - run ELEVATED. Removes the ToolboxAdmin task, the helper and its data folder.
# The audit log is copied to your user profile first.
$me = [Security.Principal.WindowsIdentity]::GetCurrent()
if (-not (New-Object Security.Principal.WindowsPrincipal($me)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  Write-Host 'Run this as administrator.' -ForegroundColor Red; Read-Host 'Press Enter to close'; exit 1
}
$PF = [Environment]::GetFolderPath('ProgramFiles'); $PD = [Environment]::GetFolderPath('CommonApplicationData')
$base = Join-Path $PD 'ToolboxAdmin'; $codeDir = Join-Path $PF 'ToolboxAdmin'
try { Stop-ScheduledTask -TaskName 'ToolboxAdmin' -ErrorAction SilentlyContinue } catch {}
Unregister-ScheduledTask -TaskName 'ToolboxAdmin' -Confirm:$false -ErrorAction SilentlyContinue
$audit = Join-Path $base 'results\audit.log'
if (Test-Path -LiteralPath $audit) {
  Copy-Item -LiteralPath $audit -Destination (Join-Path ([Environment]::GetFolderPath('UserProfile')) 'toolbox-admin-audit-old.log') -ErrorAction SilentlyContinue
}
foreach ($d in @($codeDir, $base)) {
  if (Test-Path -LiteralPath $d) {
    $item = Get-Item -LiteralPath $d -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { Write-Host "$d is a link: left alone" -ForegroundColor Yellow; continue }
    Remove-Item -LiteralPath $d -Recurse -Force -ErrorAction SilentlyContinue
  }
}
Write-Host 'Removed. (The audit log was copied to toolbox-admin-audit-old.log in your user folder.)' -ForegroundColor Green
Read-Host 'Press Enter to close'
