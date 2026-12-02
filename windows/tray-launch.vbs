' Starts the toolbox tray icon completely detached from whoever launched it (via WMI), with no window and no flash.
' Usage: wscript //B tray-launch.vbs <tray.ps1> <data folder> <repo root> <node.exe>
Set args = WScript.Arguments
If args.Count < 4 Then WScript.Quit 1
cmd = "powershell.exe -NoProfile -STA -WindowStyle Hidden -ExecutionPolicy Bypass -File """ & args(0) & """ -Folder """ & args(1) & """ -Root """ & args(2) & """ -Node """ & args(3) & """"
Set svc = GetObject("winmgmts:\\.\root\cimv2")
Set si = svc.Get("Win32_ProcessStartup").SpawnInstance_
si.ShowWindow = 0
Set proc = svc.Get("Win32_Process")
rc = proc.Create(cmd, Null, si, newPid)
WScript.Quit rc
