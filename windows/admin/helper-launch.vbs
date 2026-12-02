' helper-launch.vbs - started by the "ToolboxAdmin" scheduled task (elevated). Installed to Program Files (administrators only).
'
' Why a script host: wscript.exe is a NATIVE program, so the variables that inject code into .NET programs (inherited from the
' user's environment, which an agent can change without approval) can be removed here, BEFORE PowerShell (.NET) starts.
' It also pins the system paths. No console window is ever created.
' (conhost.exe --headless was tried first: under Task Scheduler it exits at once and takes the helper with it.)
' The helper's window is started hidden, so admin-helper.ps1 shows its dialog explicitly (Windows ignores the first show request).
Option Explicit
Dim sh, fso, env, shellApp, winDir, sys32, here, cmd, name

Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
Set env = sh.Environment("Process")
here = fso.GetParentFolderName(WScript.ScriptFullName)
winDir = fso.GetSpecialFolder(0).Path   ' asks Windows, not the environment
sys32 = fso.GetSpecialFolder(1).Path

On Error Resume Next   ' removing a variable that does not exist raises an error
For Each name In Array("COR_ENABLE_PROFILING", "COR_PROFILER", "COR_PROFILER_PATH", "COR_PROFILER_PATH_32", "COR_PROFILER_PATH_64", _
    "CORECLR_ENABLE_PROFILING", "CORECLR_PROFILER", "CORECLR_PROFILER_PATH", "CORECLR_PROFILER_PATH_32", "CORECLR_PROFILER_PATH_64", _
    "DOTNET_STARTUP_HOOKS", "DOTNET_gcServer", "APPDOMAIN_MANAGER_ASM", "APPDOMAIN_MANAGER_TYPE", "COMPLUS_VERSION", _
    "COMPLUS_INSTALLROOT", "COMPLUS_PROFAPI_PROFILERCOMPATIBILITYSETTING", "COMPLUS_ENABLEDIAGNOSTICS", "COMPLUS_ETWENABLED")
  env.Remove name
Next
On Error GoTo 0

Set shellApp = CreateObject("Shell.Application")
env("SystemRoot") = winDir
env("windir") = winDir
env("SystemDrive") = Left(winDir, 2)
env("ComSpec") = sys32 & "\cmd.exe"
env("ProgramData") = shellApp.NameSpace(35).Self.Path    ' common application data
env("ProgramFiles") = shellApp.NameSpace(38).Self.Path
env("PSModulePath") = sys32 & "\WindowsPowerShell\v1.0\Modules"
env("Path") = sys32 & ";" & winDir & ";" & sys32 & "\Wbem"
env("TEMP") = winDir & "\Temp"
env("TMP") = winDir & "\Temp"

cmd = """" & sys32 & "\WindowsPowerShell\v1.0\powershell.exe"" -NoProfile -ExecutionPolicy Bypass -STA -File """ & here & "\admin-helper.ps1"""
WScript.Quit sh.Run(cmd, 0, True)   ' 0 = hidden console; True = wait, so the task stays "running" while a dialog is open
