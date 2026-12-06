Option Explicit

Dim mode, scriptPath, taskName, readyFile
Dim shell, powershellPath, extraArguments, commandLine, exitCode

If WScript.Arguments.Count <> 4 Then
    WScript.Quit 2
End If

mode = WScript.Arguments(0)
scriptPath = WScript.Arguments(1)
taskName = WScript.Arguments(2)
readyFile = WScript.Arguments(3)

Set shell = CreateObject("WScript.Shell")
powershellPath = shell.ExpandEnvironmentStrings("%SystemRoot%") & "\System32\WindowsPowerShell\v1.0\powershell.exe"

If mode = "restart" Then
    extraArguments = " -TaskName " & Quote(taskName) & " -ReadyFile " & Quote(readyFile)
ElseIf mode = "launcher" Then
    extraArguments = " -Role none"
Else
    WScript.Quit 2
End If

commandLine = Quote(powershellPath) & " -NoLogo -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File " & Quote(scriptPath) & extraArguments

On Error Resume Next
exitCode = shell.Run(commandLine, 0, True)
If Err.Number <> 0 Then
    WScript.Quit 1
End If
On Error GoTo 0

WScript.Quit exitCode

Function Quote(value)
    Quote = Chr(34) & value & Chr(34)
End Function
