param(
  [Parameter(Mandatory = $true)][ValidateSet('play', 'pause')][string]$Action
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))

# Plays or pauses what holds the media session of Windows (the one that the media keys go to) by the session's own
# operations: the media key only toggles, so "pause" could start what was paused. Replies {"done":true}, or
# {"done":false,"reason":"none"} when nothing has a media session, or {"done":false} when the player did not take it.
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]

  $asTask = $null
  foreach ($method in [System.WindowsRuntimeSystemExtensions].GetMethods()) {
    if ($method.Name -ne 'AsTask' -or $method.GetParameters().Count -ne 1) { continue }
    if ($method.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1') {
      $asTask = $method
      break
    }
  }

  function Wait-Operation {
    param($Operation, [Type]$Type)
    $task = $asTask.MakeGenericMethod($Type).Invoke($null, @($Operation))
    if (-not $task.Wait(5000)) { throw 'Windows did not answer in time.' }
    return $task.Result
  }

  $managerType = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]
  $manager = Wait-Operation ($managerType::RequestAsync()) $managerType
  $session = $manager.GetCurrentSession()
  if ($null -eq $session) {
    Write-Result '{"done":false,"reason":"none"}'
    exit 0
  }
  # A player that is playing already, or paused already, is what was asked for.
  $wanted = if ($Action -eq 'play') { 'Playing' } else { 'Paused' }
  if ($session.GetPlaybackInfo().PlaybackStatus -eq $wanted) {
    Write-Result '{"done":true}'
    exit 0
  }
  $operation = if ($Action -eq 'play') { $session.TryPlayAsync() } else { $session.TryPauseAsync() }
  Write-Result ('{"done":' + (ConvertTo-JsonBool (Wait-Operation $operation ([bool]))) + '}')
} catch {
  Exit-Failure 'failed' $_.Exception.Message
}
