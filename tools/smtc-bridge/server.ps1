# Chorus built-in SMTC bridge - HTTP server.
#
# Serves the same two endpoints as nuttylmao/smtc-bridge, from Windows SMTC
# directly, so Chorus can be pointed at either one:
#
#   GET /now-playing   the full snapshot
#   GET /sessions      the same payload (JSON, unlike smtc-bridge's HTML view)
#   GET /health        liveness and reader stats
#
# Threading model
# ---------------
# The SMTC reader runs in its own runspace and refreshes a pre-serialised snapshot
# on a timer. The connection loop only ever answers from that snapshot; nothing on
# the request path touches WinRT.
#
# That split is not cosmetic. Reading SMTC means waiting on the Windows broker
# (NPSMSvc), and on current Windows 11 builds a wedged broker can block a WinRT
# call for many seconds. Doing that inside the request path - as this server used
# to - meant one stuck call froze every response; Chorus then timed out, retried,
# and both processes piled up thousands of threads until the machine stuttered.
# Serving a cached string instead keeps every response instant no matter what the
# broker is doing.
#
# Why a raw TcpListener rather than System.Net.HttpListener
# --------------------------------------------------------
# HttpListener sits on HTTP.SYS, which needs a URL reservation for anything
# beyond a default localhost prefix and behaves differently under a restricted
# token. A plain TCP socket has none of that: no admin rights, no netsh urlacl,
# and it works when the HTTP Server service is disabled. The tiny amount of
# HTTP/1.1 framing below is the entire cost.
#
# Written for Windows PowerShell 5.1 - no ternary operators, no null-coalescing.

[CmdletBinding()]
param(
  [int] $Port = 5010,
  [string] $HostName = '127.0.0.1',
  [double] $PollMs = 2000,
  [switch] $Once,
  [switch] $Quiet,
  [switch] $NoThumbnails,
  [string] $DebugLog = ''
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

# CRLF without backtick escapes, so this file reads the same in any editor.
$CRLF = [string][char]13 + [string][char]10

# WinRT projections are registered per architecture. A 32-bit PowerShell on 64-bit
# Windows cannot bind them, so the bridge would fail with "class not registered"
# rather than anything useful. Re-launch itself through Sysnative when that happens;
# this matters for the auto-start entry, whose bitness depends on how it was written.
if (-not [Environment]::Is64BitProcess -and [Environment]::Is64BitOperatingSystem) {
  $sysnative = Join-Path $env:SystemRoot 'Sysnative\WindowsPowerShell\v1.0\powershell.exe'
  if (Test-Path $sysnative) {
    $relaunch = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath, '-Port', $Port)
    $wasBound = $PSBoundParameters
    foreach ($name in @('HostName', 'PollMs')) {
      if ($wasBound.ContainsKey($name)) { $relaunch += @("-$name", [string]$wasBound[$name]) }
    }
    foreach ($flag in @('Once', 'Quiet', 'NoThumbnails')) {
      if ($wasBound.ContainsKey($flag)) { $relaunch += "-$flag" }
    }
    if ($DebugLog) { $relaunch += @('-DebugLog', $DebugLog) }
    Start-Process -FilePath $sysnative -ArgumentList $relaunch -NoNewWindow -Wait
    exit $LASTEXITCODE
  }
}

. (Join-Path $PSScriptRoot 'smtc.ps1')

function Write-Log {
  param([string] $Message)
  if ($Quiet) { return }
  $stamp = (Get-Date).ToString('HH:mm:ss')
  Write-Host "[$stamp] $Message"
}

# --- version, read from the project's package.json so the two never drift ----

$script:AppVersion = '0.0.0'
try {
  # Resolve from this script's own location rather than the current directory, so
  # the bridge works when launched from anywhere (a shortcut, a scheduler, or
  # another process's working directory).
  #
  # Inside a bundled Chorus.exe this script runs from a cache directory that mirrors
  # the project layout, so the same relative lookup finds the version.
  $projectRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
  $pkgPath = Join-Path $projectRoot 'package.json'
  if (Test-Path $pkgPath) {
    $pkg = Get-Content $pkgPath -Raw | ConvertFrom-Json
    if ($pkg.version) { $script:AppVersion = [string]$pkg.version }
  }
} catch {
  # A missing or malformed package.json must not stop the bridge. The '0.0.0' above
  # makes it obvious in /health that the version could not be read, rather than
  # reporting some other release's number.
}

function ConvertTo-JsonCompact {
  param($Value, [int] $Depth = 12)
  # -Compress keeps the payload small; -Depth must exceed the object nesting.
  return ($Value | ConvertTo-Json -Depth $Depth -Compress)
}

# --- one-shot mode ---------------------------------------------------------

if ($Once) {
  try {
    $snapshot = Get-SmtcSnapshot -IncludeThumbnail:(-not $NoThumbnails) -AppVersion $script:AppVersion
    Write-Output (ConvertTo-JsonCompact $snapshot)
    exit 0
  } catch {
    # Keep the same empty shape the server would serve, and fail loudly on stderr so
    # a scripted check can tell "no sessions" from "the reader is broken".
    [Console]::Error.WriteLine($_.Exception.Message)
    $empty = @{
      app_version = $script:AppVersion
      os = 'Windows'
      current_session_id = $null
      sessions = @()
    }
    Write-Output (ConvertTo-JsonCompact $empty)
    exit 1
  }
}

# --- HTTP ------------------------------------------------------------------

function Get-RouteForPath {
  param([string] $Path)
  $p = $Path.Trim().ToLowerInvariant()
  if ($p -eq '/' -or $p -eq '/now-playing' -or $p -eq '/sessions') { return 'now-playing' }
  if ($p -eq '/health') { return 'health' }
  return 'not-found'
}

function Send-HttpResponse {
  param(
    [Parameter(Mandatory = $true)] $Stream,
    [int] $StatusCode = 200,
    [string] $StatusText = 'OK',
    [string] $Body = '',
    [string] $ContentType = 'application/json; charset=utf-8'
  )

  $bytes = [System.Text.Encoding]::UTF8.GetBytes($Body)
  $head = New-Object System.Text.StringBuilder
  [void]$head.Append('HTTP/1.1 ' + $StatusCode + ' ' + $StatusText + $CRLF)
  [void]$head.Append('Content-Type: ' + $ContentType + $CRLF)
  [void]$head.Append('Content-Length: ' + $bytes.Length + $CRLF)
  [void]$head.Append('Connection: close' + $CRLF)
  # The Python bridge allows any origin; Chorus does not need it, but leaving it
  # on means the overlay and panel can talk to this directly too.
  [void]$head.Append('Access-Control-Allow-Origin: *' + $CRLF)
  [void]$head.Append('Cache-Control: no-store' + $CRLF)
  [void]$head.Append($CRLF)

  $headBytes = [System.Text.Encoding]::ASCII.GetBytes($head.ToString())
  $Stream.Write($headBytes, 0, $headBytes.Length)
  if ($bytes.Length -gt 0) { $Stream.Write($bytes, 0, $bytes.Length) }
  $Stream.Flush()
}

function Get-PollAgeMs {
  $ticks = [long]$script:Shared.PollTicks
  if ($ticks -le 0) { return -1 }
  return [int](([DateTime]::UtcNow.Ticks - $ticks) / [TimeSpan]::TicksPerMillisecond)
}

function Handle-Client {
  param([Parameter(Mandatory = $true)] $Client)

  try {
    # A half-open socket must never hold the accept loop: every read and write gets
    # a deadline. NetworkStream turns a read timeout into an IOException, which the
    # catch below eats, so a stuck client costs one iteration and is then closed.
    $Client.ReceiveTimeout = 3000
    $stream = $Client.GetStream()
    $stream.ReadTimeout = 3000
    $stream.WriteTimeout = 5000
    $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII)

    $requestLine = $reader.ReadLine()
    if ([string]::IsNullOrWhiteSpace($requestLine)) { return }

    $parts = $requestLine.Split(' ')
    $method = $parts[0]
    $rawPath = '/'
    if ($parts.Length -ge 2) { $rawPath = $parts[1] }
    # Ignore any query string.
    $queryAt = $rawPath.IndexOf('?')
    if ($queryAt -ge 0) { $rawPath = $rawPath.Substring(0, $queryAt) }

    # Drain headers so the client's write completes. Bounded: a request that never
    # ends its header block is a broken client, not a reason to wait forever.
    $headerLines = 0
    while ($headerLines -lt 32) {
      $line = $reader.ReadLine()
      if ([string]::IsNullOrEmpty($line)) { break }
      $headerLines = $headerLines + 1
    }

    $script:Shared.Requests = [int]$script:Shared.Requests + 1

    if ($method -ne 'GET' -and $method -ne 'HEAD') {
      Send-HttpResponse -Stream $stream -StatusCode 405 -StatusText 'Method Not Allowed' -Body '{"error":"only GET is supported"}'
      return
    }

    switch (Get-RouteForPath -Path $rawPath) {
      'now-playing' {
        # Served from the reader's cached, already-serialised snapshot. No WinRT,
        # no JSON building, no waiting on the broker.
        Send-HttpResponse -Stream $stream -Body ([string]$script:Shared.Json)
      }
      'health' {
        $health = @{
          ok = $true
          app_version = $script:AppVersion
          port = $Port
          pollMs = [int]$PollMs
          sessions = [int]$script:Shared.Sessions
          ready = [bool]$script:Shared.Ready
          stats = @{
            polls = [int]$script:Shared.Polls
            errors = [int]$script:Shared.Errors
            requests = [int]$script:Shared.Requests
            consecutiveErrors = [int]$script:Shared.ConsecutiveErrors
            lastError = $script:Shared.LastError
            pollAgeMs = (Get-PollAgeMs)
            startedAt = $script:Shared.StartedAt
          }
        }
        Send-HttpResponse -Stream $stream -Body (ConvertTo-JsonCompact $health)
      }
      default {
        Send-HttpResponse -Stream $stream -StatusCode 404 -StatusText 'Not Found' -Body '{"error":"not found","routes":["/now-playing","/sessions","/health"]}'
      }
    }
  } catch {
    # A single malformed request must not take the server down.
  } finally {
    try { $Client.Close() } catch { }
  }
}

# --- the reader runspace ---------------------------------------------------
#
# Everything expensive happens here and nowhere else. The loop reads SMTC, turns
# the snapshot into JSON once, and publishes it through a synchronized hashtable.
# Errors are counted instead of thrown: the connection loop keeps serving the last
# good snapshot.
#
# A failing broker also makes the reader back off exponentially (up to 60 s). That
# is what stops a wedged NPSMSvc from being hammered with a fresh blocking WinRT
# request twice a second - the behaviour that produced ten thousand threads.

$script:PollerText = @'
param(
  [hashtable] $State,
  [string] $ScriptPath
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'

. $ScriptPath

$pollMs = __POLLMS__
$includeThumbnails = __THUMBS__
$appVersion = '__APPVERSION__'
$debugLog = '__DEBUGLOG__'
$emptyJson = '{"app_version":"' + $appVersion + '","os":"Windows","current_session_id":null,"sessions":[]}'

$State.Json = $emptyJson
$State.Sessions = 0
$State.Polls = 0
$State.Errors = 0
$State.ConsecutiveErrors = 0
$State.LastError = $null
$State.PollTicks = [long]0
$State.Ready = $false

while ($true) {
  $startedTicks = [DateTime]::UtcNow.Ticks
  try {
    $snapshot = Get-SmtcSnapshot -IncludeThumbnail:$includeThumbnails -AppVersion $appVersion
    $State.Json = ($snapshot | ConvertTo-Json -Depth 12 -Compress)
    $State.Sessions = @($snapshot.sessions).Count
    $State.PollTicks = [DateTime]::UtcNow.Ticks
    $State.Polls = [int]$State.Polls + 1
    $State.ConsecutiveErrors = 0
    $State.LastError = $null
    $State.Ready = $true
  } catch {
    $State.Errors = [int]$State.Errors + 1
    $State.ConsecutiveErrors = [int]$State.ConsecutiveErrors + 1
    $State.LastError = $_.Exception.Message
    if (-not $State.Ready) { $State.Json = $emptyJson }
  }

  $elapsedMs = ([DateTime]::UtcNow.Ticks - $startedTicks) / [TimeSpan]::TicksPerMillisecond
  $sleepMs = [int]($pollMs - $elapsedMs)
  if ($State.ConsecutiveErrors -gt 0) {
    $factor = [Math]::Pow(2, [Math]::Min([int]$State.ConsecutiveErrors, 5))
    $sleepMs = [int][Math]::Min(60000, $pollMs * $factor)
  }
  if ($sleepMs -lt 50) { $sleepMs = 50 }

  if ($debugLog) {
    try {
      $line = 'poll=' + $State.Polls + ' errors=' + $State.Errors + ' consecutive=' + $State.ConsecutiveErrors + ' sessions=' + $State.Sessions + ' readMs=' + [int]$elapsedMs + ' sleepMs=' + $sleepMs
      Add-Content -Path $debugLog -Value $line
    } catch { }
  }

  Start-Sleep -Milliseconds $sleepMs
}
'@

function Get-LiteralString {
  # PowerShell single-quoted literal: only the single quote needs escaping.
  param([string] $Value)
  return "'" + $Value.Replace("'", "''") + "'"
}

# --- serve -----------------------------------------------------------------

$listener = $null
try {
  $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Parse($HostName), $Port)
  $listener.Start()
} catch {
  # A second instance is the ordinary cause, and at sign-in it is the *expected*
  # one (auto-start plus a hand launch, or two auto-start entries). Distinguish
  # "already running, nothing to do" from a genuine problem, because the auto-start
  # path is silent and a bare failure would be invisible.
  $alreadyOurs = $false
  try {
    $probe = Invoke-WebRequest ('http://' + $HostName + ':' + $Port + '/health') -UseBasicParsing -TimeoutSec 3
    $health = $probe.Content | ConvertFrom-Json
    if ($health.ok -and $health.app_version) { $alreadyOurs = $true }
  } catch {
    $alreadyOurs = $false
  }

  if ($alreadyOurs) {
    Write-Log ('another Chorus SMTC bridge is already serving on ' + $HostName + ':' + $Port + ' - nothing to do')
    exit 0
  }

  Write-Host ''
  Write-Host ('  Could not listen on ' + $HostName + ':' + $Port) -ForegroundColor Red
  Write-Host ('  ' + $_.Exception.Message) -ForegroundColor Red
  Write-Host '  Another program is using that port. Start the bridge on a different' -ForegroundColor Yellow
  Write-Host '  one with -Port, or run: install-autostart.bat -Port <n>' -ForegroundColor Yellow
  Write-Host ''
  exit 1
}

Write-Log ('Chorus built-in SMTC bridge v' + $script:AppVersion)
Write-Log ('listening on http://' + $HostName + ':' + $Port + '/now-playing')
Write-Log ('poll interval ' + [int]$PollMs + 'ms (reader in its own runspace)')

$script:Shared = [hashtable]::Synchronized(@{})
$script:Shared.Json = ''
$script:Shared.Sessions = 0
$script:Shared.Polls = 0
$script:Shared.Errors = 0
$script:Shared.ConsecutiveErrors = 0
$script:Shared.LastError = $null
$script:Shared.PollTicks = [long]0
$script:Shared.Ready = $false
$script:Shared.Requests = 0
$script:Shared.StartedAt = (Get-Date).ToString('o')

$pollerText = $script:PollerText
$pollerText = $pollerText.Replace('__POLLMS__', [string][int]$PollMs)
if ($NoThumbnails) {
  $pollerText = $pollerText.Replace('__THUMBS__', '$false')
} else {
  $pollerText = $pollerText.Replace('__THUMBS__', '$true')
}
$pollerText = $pollerText.Replace('__APPVERSION__', $script:AppVersion.Replace("'", "''"))
$pollerText = $pollerText.Replace('__DEBUGLOG__', $DebugLog.Replace("'", "''"))

$runspace = [runspacefactory]::CreateRunspace()
$runspace.ApartmentState = [System.Threading.ApartmentState]::MTA
$runspace.ThreadOptions = [System.Management.Automation.Runspaces.PSThreadOptions]::ReuseThread
$runspace.Open()

$poller = [powershell]::Create()
$poller.Runspace = $runspace
[void]$poller.AddScript($pollerText)
[void]$poller.AddArgument($script:Shared)
[void]$poller.AddArgument((Join-Path $PSScriptRoot 'smtc.ps1'))
$pollerHandle = $poller.BeginInvoke()

# The listen socket is already open, so start answering at once. Waiting here for
# the first snapshot would mean up to 15 s of silently unread connections whenever
# the broker is wedged - which is exactly when Chorus is probing with a 1.5 s
# timeout, concludes the bridge is dead, and restarts it forever.
Write-Log 'reader started; the first snapshot arrives when SMTC answers'

$pending = New-Object System.Collections.ArrayList
$script:LoopCount = 0
$script:PollerProblemLogged = $false
$script:FirstSnapshotLogged = $false

try {
  while ($true) {
    $script:LoopCount = $script:LoopCount + 1

    # Accept everything that is waiting, but bound it so a flood cannot starve the
    # loop; the rest is picked up next iteration, 10 ms later.
    while ($listener.Pending()) {
      $client = $listener.AcceptTcpClient()
      $client.NoDelay = $true
      [void]$pending.Add($client)
      if ($pending.Count -ge 32) { break }
    }

    foreach ($client in @($pending)) {
      [void]$pending.Remove($client)
      Handle-Client -Client $client
    }

    if ((-not $script:FirstSnapshotLogged) -and $script:Shared.Ready) {
      $script:FirstSnapshotLogged = $true
      Write-Log ('first snapshot ok - ' + [int]$script:Shared.Sessions + ' session(s)')
    }

    if (($poller.InvocationStateInfo.State -eq 'Failed') -and (-not $script:PollerProblemLogged)) {
      $script:PollerProblemLogged = $true
      Write-Log ('reader stopped: ' + $poller.InvocationStateInfo.Reason)
    }

    if ($DebugLog) {
      try {
        Add-Content -Path $DebugLog -Value ('loop=' + $script:LoopCount + ' pending=' + $pending.Count + ' polls=' + [int]$script:Shared.Polls + ' errors=' + [int]$script:Shared.Errors + ' last=' + $script:Shared.LastError)
      } catch { }
    }

    # Always yield. Without this the loop spins at 100% of a core whenever a client
    # is connected - which, with Chorus polling, is always.
    Start-Sleep -Milliseconds 10
  }
} finally {
  try { $poller.Stop() } catch { }
  try { $runspace.Dispose() } catch { }
  if ($null -ne $listener) {
    try { $listener.Stop() } catch { }
  }
  foreach ($client in @($pending)) {
    try { $client.Close() } catch { }
  }
  Write-Log 'stopped'
}
