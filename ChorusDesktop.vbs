' ChorusDesktop launcher — opens the native Chorus window (the window starts the
' engine itself). Falls back to a hidden engine plus a Chromium app window while
' the native shell has not been published.
'
'   wscript ChorusDesktop.vbs [port]
Option Explicit

Dim fso, sh, dir, port, arg, shellExe, nodePath, engine, browser, url
Dim candidates, c, i, ready, http, logFile, logStream

Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)

port = "6750"
If WScript.Arguments.Count > 0 Then
  arg = Trim(WScript.Arguments(0))
  If IsNumeric(arg) Then port = arg
End If

' The native shell is the intended way in: it hosts the panel in its own window
' and starts the engine when one is not already listening.
shellExe = dir & "\shell\ChorusDesktopShell.exe"
If fso.FileExists(shellExe) Then
  sh.CurrentDirectory = dir
  sh.Run """" & shellExe & """ --port " & port, 1, False
  WScript.Quit 0
End If

' ---- fallback: engine hidden in the background, panel in an app window ------
If Not fso.FolderExists(dir & "\data") Then fso.CreateFolder dir & "\data"
logFile = dir & "\data\launcher.log"
Set logStream = fso.OpenTextFile(logFile, 8, True)
Sub Note(msg)
  logStream.WriteLine Now & "  " & msg
End Sub

url = "http://127.0.0.1:" & port & "/control"
Note "launch requested, port " & port

engine = ""
If fso.FileExists(dir & "\ChorusDesktop.exe") Then
  engine = """" & dir & "\ChorusDesktop.exe"" --no-open --port " & port
Else
  nodePath = ""
  candidates = Array( _
    sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\nodejs\node.exe", _
    sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\nodejs\node.exe", _
    sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\nodejs\node.exe")
  For Each c In candidates
    If nodePath = "" Then
      If fso.FileExists(c) Then nodePath = c
    End If
  Next
  If nodePath = "" Then
    Note "ERROR: no node.exe and no packaged engine"
    MsgBox "ChorusDesktop could not find Node.js or the packaged engine." & vbCrLf & vbCrLf & _
           "Install Node.js 22+ or build the native shell.", 16, "ChorusDesktop"
    WScript.Quit 1
  End If
  engine = """" & nodePath & """ """ & dir & "\src\index.js"" --no-open --port " & port
End If

sh.CurrentDirectory = dir
On Error Resume Next
sh.Run engine, 0, False
If Err.Number <> 0 Then
  Note "ERROR starting engine: " & Err.Number & " " & Err.Description
  Err.Clear
End If
On Error GoTo 0

ready = False
For i = 1 To 60
  WScript.Sleep 500
  On Error Resume Next
  Set http = CreateObject("MSXML2.XMLHTTP")
  http.Open "GET", "http://127.0.0.1:" & port & "/api/health", False
  http.Send
  If Err.Number = 0 And http.Status = 200 Then ready = True
  Err.Clear
  On Error GoTo 0
  Set http = Nothing
  If ready Then Exit For
Next
If ready Then
  Note "server answered on " & port
Else
  Note "WARNING: server did not answer on " & port & " after 30 s"
End If

browser = ""
candidates = Array( _
  sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Microsoft\Edge\Application\msedge.exe", _
  sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Microsoft\Edge\Application\msedge.exe", _
  sh.ExpandEnvironmentStrings("%ProgramFiles%") & "\Google\Chrome\Application\chrome.exe", _
  sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%") & "\Google\Chrome\Application\chrome.exe")
For Each c In candidates
  If browser = "" Then
    If fso.FileExists(c) Then browser = c
  End If
Next

If browser = "" Then
  Note "no Chromium found, opening the default browser"
  sh.Run url, 1, False
Else
  Note "app window via " & browser
  sh.Run """" & browser & """ --app=" & url & _
    " --window-size=1180,860 --window-position=120,80" & _
    " --user-data-dir=""" & dir & "\data\window-profile""" & _
    " --no-first-run --no-default-browser-check --disable-features=Translate", 1, False
End If

logStream.Close
