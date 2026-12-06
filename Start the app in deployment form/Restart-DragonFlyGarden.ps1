param(
    [string]$TaskName,
    [string]$ReadyFile
)

$ErrorActionPreference = 'Stop'

$repositoryRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$backendPath = Join-Path $repositoryRoot 'restaurant-system\backend'
$logsPath = Join-Path $backendPath 'logs'
$logPath = Join-Path $logsPath ("restart-{0}-{1}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), [guid]::NewGuid().ToString('N'))
$launcherPath = Join-Path $PSScriptRoot 'Start-DragonFlyGarden.ps1'

function Write-RestartLog {
    param([Parameter(Mandatory = $true)][string]$Message)
    Add-Content -LiteralPath $logPath -Value "[$(Get-Date -Format o)] $Message"
}

function Test-BackendReady {
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:5000/ready' -TimeoutSec 2
        return $response.StatusCode -eq 200
    }
    catch {
        return $false
    }
}

function Test-BackendPortListening {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $connection = $client.BeginConnect('127.0.0.1', 5000, $null, $null)
        if (-not $connection.AsyncWaitHandle.WaitOne(500)) {
            return $false
        }
        $client.EndConnect($connection)
        return $true
    }
    catch {
        return $false
    }
    finally {
        $client.Dispose()
    }
}

try {
    New-Item -ItemType Directory -Path $logsPath -Force | Out-Null
    Write-RestartLog 'Manager requested an application restart.'
    if ($TaskName) {
        Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
        $TaskName = $null
    }
    if ($ReadyFile) {
        [System.IO.File]::WriteAllText($ReadyFile, 'ready', [System.Text.Encoding]::ASCII)
    }

    $shutdownDeadline = (Get-Date).AddSeconds(150)
    while ((Test-BackendReady) -or (Test-BackendPortListening)) {
        if ((Get-Date) -ge $shutdownDeadline) {
            throw 'The existing server did not release port 5000 within 150 seconds.'
        }
        Start-Sleep -Seconds 1
    }
    Write-RestartLog 'The existing server has stopped. Starting the deployment launcher without opening a browser.'

    $windowsScriptHostPath = Join-Path $env:SystemRoot 'System32\wscript.exe'
    $hiddenRunnerPath = Join-Path $PSScriptRoot 'Run-DragonFlyGardenHidden.vbs'
    if (-not (Test-Path -LiteralPath $hiddenRunnerPath -PathType Leaf)) {
        throw "Hidden deployment launcher not found: $hiddenRunnerPath"
    }
    $launcherArguments = '//B //NoLogo "{0}" launcher "{1}" - -' -f $hiddenRunnerPath, $launcherPath
    $launcherProcess = Start-Process `
        -FilePath $windowsScriptHostPath `
        -ArgumentList $launcherArguments `
        -WorkingDirectory $repositoryRoot `
        -WindowStyle Hidden `
        -PassThru

    $startupDeadline = (Get-Date).AddSeconds(150)
    while ((Get-Date) -lt $startupDeadline) {
        $launcherProcess.Refresh()
        if (Test-BackendReady) {
            break
        }
        if ($launcherProcess.HasExited -and $launcherProcess.ExitCode -ne 0) {
            throw "The startup launcher failed with exit code $($launcherProcess.ExitCode)."
        }
        Start-Sleep -Seconds 1
    }
    if (-not (Test-BackendReady)) {
        if ($launcherProcess.HasExited) {
            throw "The startup launcher exited with code $($launcherProcess.ExitCode) before the backend became ready."
        }
        throw 'The backend did not become ready within 150 seconds after starting the launcher.'
    }

    Write-RestartLog 'Restart completed successfully. Existing browser windows were left open.'
}
catch {
    $message = $_.Exception.Message
    try {
        Write-RestartLog "Restart failed: $message"
    }
    catch {
        $message = "$message`r`nRestart log: $logPath"
    }

    try {
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.MessageBox]::Show(
            "$message`r`n`r`nRestart log: $logPath",
            'DragonFly Garden restart failed',
            [System.Windows.Forms.MessageBoxButtons]::OK,
            [System.Windows.Forms.MessageBoxIcon]::Error
        ) | Out-Null
    }
    catch {
        Write-Error $message
    }
    throw $message
}
finally {
    if ($TaskName) {
        try {
            Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction Stop
        }
        catch {
            try {
                Write-RestartLog "Could not remove temporary restart task: $($_.Exception.Message)"
            }
            catch {
                Write-Error $_.Exception.Message
            }
        }
    }
}
