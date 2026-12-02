' MOSS-Live launcher - all logic in start.sh
Option Explicit

Dim WSL_DISTRO, START_SCRIPT, OUT_FILE
WSL_DISTRO   = "Ubuntu"
START_SCRIPT = "/mnt/f/moss-live/start.sh"
OUT_FILE     = "C:\Windows\Temp\moss_out.txt"

Dim oShell, oFso, sApiKey, sAdvisorKey, sCmd
Set oShell = CreateObject("WScript.Shell")
Set oFso   = CreateObject("Scripting.FileSystemObject")

sApiKey = ""
If WScript.Arguments.Count > 0 Then sApiKey = Trim(WScript.Arguments(0))
sAdvisorKey = ""
If WScript.Arguments.Count > 1 Then sAdvisorKey = Trim(WScript.Arguments(1))

' Pass both keys as quoted bash arguments (no shell expansion inside quotes)
sCmd = "%ComSpec% /c wsl.exe -d " & WSL_DISTRO & " -- bash " & START_SCRIPT & _
       " """ & sApiKey & """ """ & sAdvisorKey & """ > """ & OUT_FILE & """ 2>&1"

oShell.Run sCmd, 0, True

Dim sResult, oFile, sLine, sToken, sUrl
sResult = ""
If oFso.FileExists(OUT_FILE) Then
    Set oFile = oFso.OpenTextFile(OUT_FILE, 1)
    Do While Not oFile.AtEndOfStream
        sLine = oFile.ReadLine()
        If InStr(sLine, "READY") > 0 Then sResult = sLine
        If InStr(sLine, "FAIL") > 0 Then sResult = sLine
    Loop
    oFile.Close
End If

If InStr(sResult, "READY") = 0 Then
    MsgBox "Start failed: " & sResult & vbCrLf & "Log: /tmp/moss-live.log", vbCritical, "MOSS-Live"
    WScript.Quit 2
End If

sToken = Trim(Mid(sResult, InStr(sResult, "READY") + 5))
sUrl = "http://127.0.0.1:17860/"
If sToken <> "" Then sUrl = sUrl & "#" & sToken
oShell.Run sUrl, 1, False
