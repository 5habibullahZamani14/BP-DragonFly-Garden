param(
    [Parameter(Mandatory = $true)][string]$TaskName,
    [Parameter(Mandatory = $true)][string]$RestartScriptPath
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $RestartScriptPath -PathType Leaf)) {
    throw "Restart workflow not found: $RestartScriptPath"
}

$windowsScriptHostPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
$hiddenRunnerPath = Join-Path $PSScriptRoot 'Run-DragonFlyGardenHidden.vbs'
if (-not (Test-Path -LiteralPath $hiddenRunnerPath -PathType Leaf)) {
    throw "Hidden restart launcher not found: $hiddenRunnerPath"
}
$readyFile = Join-Path $env:TEMP "$TaskName.ready"
if (Test-Path -LiteralPath $readyFile -PathType Leaf) {
    Remove-Item -LiteralPath $readyFile -ErrorAction Stop
}
$restartArguments = '//B //NoLogo "{0}" restart "{1}" "{2}" "{3}"' -f $hiddenRunnerPath, $RestartScriptPath, $TaskName, $readyFile
$action = New-ScheduledTaskAction -Execute $windowsScriptHostPath -Argument $restartArguments
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddDays(1)
$principal = New-ScheduledTaskPrincipal `
    -UserId ([System.Security.Principal.WindowsIdentity]::GetCurrent().Name) `
    -LogonType Interactive `
    -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
    -Hidden `
    -ExecutionTimeLimit (New-TimeSpan -Minutes 10) `
    -MultipleInstances IgnoreNew

try {
    Register-ScheduledTask `
        -TaskName $TaskName `
        -Action $action `
        -Trigger $trigger `
        -Principal $principal `
        -Settings $settings `
        -Description 'Temporary DragonFly Garden manager-requested restart.' `
        -Force | Out-Null
    Start-ScheduledTask -TaskName $TaskName

    $startupDeadline = (Get-Date).AddSeconds(10)
    $startupSignaled = $false
    while ((Get-Date) -lt $startupDeadline) {
        if (Test-Path -LiteralPath $readyFile -PathType Leaf) {
            Remove-Item -LiteralPath $readyFile -ErrorAction Stop
            $startupSignaled = $true
            break
        }
        Start-Sleep -Milliseconds 200
    }

    if (-not $startupSignaled) {
        throw 'Windows Task Scheduler did not start the restart workflow.'
    }
}
catch {
    try {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
    }
    catch {
        Write-Warning "Could not remove temporary restart task after setup failed: $($_.Exception.Message)"
    }
    throw
}
finally {
    if (Test-Path -LiteralPath $readyFile -PathType Leaf) {
        try {
            Remove-Item -LiteralPath $readyFile -ErrorAction Stop
        }
        catch {
            Write-Warning "Could not remove restart readiness file '$readyFile': $($_.Exception.Message)"
        }
    }
}
