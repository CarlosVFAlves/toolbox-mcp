# Toolbox tray icon. No windows, no pop-ups: it only changes color and tooltip.
#   gray = nobody using    blue = toolbox open in an agent    orange = a call in the last 3 s    red = administrator request waiting
# Right click: switch servers per conversation, open the panel. It closes itself after a few minutes without any conversation.
param([string]$Folder = '', [string]$Root = '', [string]$Node = 'node')
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
if (-not $Folder) { $Folder = Join-Path ([Environment]::GetFolderPath('UserProfile')) '.toolbox' }

$mutex = New-Object System.Threading.Mutex($false, 'Local\ToolboxMcpTray')
if (-not $mutex.WaitOne(0)) { exit }
Set-Content -Path (Join-Path $Folder 'tray.pid') -Value $PID

$stateDir = Join-Path $Folder 'state'; $ctlDir = Join-Path $Folder 'control'
$quitAfter = New-TimeSpan -Minutes 3
$script:lastSeen = Get-Date

# ---------- language: config.language, else the system culture ----------
function Read-Config {
  try { return ([IO.File]::ReadAllText((Join-Path $Folder 'toolbox.json')).TrimStart([char]0xFEFF) | ConvertFrom-Json) } catch { return $null }
}
$lang = 'en'
$c0 = Read-Config
if ($c0 -and $c0.language -in @('en', 'pt-BR')) { $lang = $c0.language } elseif ((Get-Culture).Name -like 'pt*') { $lang = 'pt-BR' }
$catalog = $null
try { $catalog = [IO.File]::ReadAllText((Join-Path $Root "windows\i18n\$lang.json"), [Text.Encoding]::UTF8) | ConvertFrom-Json } catch {}
function T([string]$key, [hashtable]$vars = @{}) {
  $s = $key
  if ($catalog -and ($catalog.PSObject.Properties.Name -contains $key)) { $s = [string]$catalog.$key }
  foreach ($k in $vars.Keys) { $s = $s.Replace('{' + $k + '}', [string]$vars[$k]) }
  return $s
}

# ---------- icons ----------
function New-StatusIcon([System.Drawing.Color]$color) {
  $bmp = New-Object System.Drawing.Bitmap 16, 16
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.Clear([System.Drawing.Color]::Transparent)
  $g.FillEllipse((New-Object System.Drawing.SolidBrush $color), 1, 1, 14, 14)
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), 1.6
  $g.DrawLine($pen, 4.5, 5.5, 11.5, 5.5); $g.DrawLine($pen, 8, 5.5, 8, 11.5)   # a "T"
  $g.Dispose()
  return [System.Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$icons = @{
  idle = New-StatusIcon ([System.Drawing.Color]::FromArgb(130, 130, 130))
  active = New-StatusIcon ([System.Drawing.Color]::FromArgb(38, 120, 220))
  busy = New-StatusIcon ([System.Drawing.Color]::FromArgb(240, 140, 20))
  request = New-StatusIcon ([System.Drawing.Color]::FromArgb(200, 20, 20))
}

function Get-Sessions {
  $list = @(Get-ChildItem $stateDir -Filter *.json -ErrorAction SilentlyContinue | ForEach-Object {
    try {
      $s = [IO.File]::ReadAllText($_.FullName) | ConvertFrom-Json
      if (Get-Process -Id $s.pid -ErrorAction SilentlyContinue) { $s } else { Remove-Item $_.FullName -ErrorAction SilentlyContinue }
    } catch {}
  })
  return $list
}

function Start-Panel {
  $script = Join-Path $Root 'ui\server.mjs'
  if (Test-Path -LiteralPath $script) { Start-Process -FilePath $Node -ArgumentList @("`"$script`"", '--open') -WindowStyle Hidden }
}

$ni = New-Object System.Windows.Forms.NotifyIcon
$ni.Icon = $icons.idle
$ni.Text = T 'tray_none'
$ni.Visible = $true
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$ni.ContextMenuStrip = $menu
$ni.Add_DoubleClick({ Start-Panel })

$menu.Add_Opening({
  $menu.Items.Clear()
  $sessions = @(Get-Sessions)
  $cfg = Read-Config
  $open = $menu.Items.Add((T 'tray_open_panel'))
  $open.Font = New-Object System.Drawing.Font($open.Font, [System.Drawing.FontStyle]::Bold)
  $open.Add_Click({ Start-Panel })
  [void]$menu.Items.Add('-')
  if ($sessions.Count -eq 0) { $i = $menu.Items.Add((T 'tray_no_conv')); $i.Enabled = $false }
  foreach ($s in $sessions) {
    $top = $menu.Items.Add((T 'tray_conv' @{ client = $s.client; folder = (Split-Path ([string]$s.cwd) -Leaf); calls = $s.calls }))
    if ($cfg -and $cfg.servers) {
      foreach ($name in $cfg.servers.PSObject.Properties.Name) {
        $on = $false
        if ($s.servers -and ($s.servers.PSObject.Properties.Name -contains $name)) { $on = [bool]$s.servers.$name }
        $sub = New-Object System.Windows.Forms.ToolStripMenuItem($name)
        $sub.Checked = $on
        $sub.Tag = @{ pid = $s.pid; name = $name; action = $(if ($on) { 'disable' } else { 'enable' }) }
        $sub.Add_Click({
          param($sender, $e)
          $t = $sender.Tag
          [IO.File]::WriteAllText((Join-Path $ctlDir "$($t.pid).json"), (@{ action = $t.action; name = $t.name } | ConvertTo-Json -Compress))
        })
        [void]$top.DropDownItems.Add($sub)
      }
    }
  }
  [void]$menu.Items.Add('-')
  $folder = $menu.Items.Add((T 'tray_open_folder')); $folder.Add_Click({ Start-Process explorer.exe $Folder })
  $quit = $menu.Items.Add((T 'tray_close')); $quit.Add_Click({ $ni.Visible = $false; [System.Windows.Forms.Application]::Exit() })
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 1500
$timer.Add_Tick({
  $sessions = @(Get-Sessions)
  $nowMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $state = 'idle'; $text = T 'tray_none'
  if ($sessions.Count -gt 0) {
    $script:lastSeen = Get-Date
    $state = 'active'
    $parts = $sessions | ForEach-Object {
      $on = @(); if ($_.servers) { foreach ($p in $_.servers.PSObject.Properties) { if ($p.Value) { $on += $p.Name } } }
      "$($_.client)" + $(if ($on.Count) { ' [' + ($on -join ',') + ']' } else { '' })
    }
    $text = 'Toolbox: ' + ($parts -join ' | ')
    if (@($sessions | Where-Object { ($nowMs - $_.lastActivity) -lt 3000 }).Count -gt 0) { $state = 'busy' }
    $asking = @($sessions | Where-Object { $_.adminPending })
    if ($asking.Count -gt 0) { $state = 'request'; $text = T 'tray_admin' @{ who = (($asking | ForEach-Object { $_.client }) -join ', ') } }
  } elseif (((Get-Date) - $script:lastSeen) -gt $quitAfter) {
    $ni.Visible = $false; [System.Windows.Forms.Application]::Exit(); return
  }
  if ($text.Length -gt 120) { $text = $text.Substring(0, 117) + '...' }
  $ni.Icon = $icons[$state]; $ni.Text = $text
  try { [IO.File]::WriteAllText((Join-Path $Folder 'tray.status.json'), (@{ state = $state; text = $text; sessions = $sessions.Count; pid = $PID } | ConvertTo-Json -Compress)) } catch {}
})
$timer.Start()

[System.Windows.Forms.Application]::Run()

$timer.Stop(); $ni.Dispose()
Remove-Item (Join-Path $Folder 'tray.pid') -ErrorAction SilentlyContinue
$mutex.ReleaseMutex()
