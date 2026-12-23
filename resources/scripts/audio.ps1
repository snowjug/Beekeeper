param(
  [Parameter(Mandatory = $true)][ValidateSet('get', 'set', 'adjust', 'mute', 'unmute', 'restore')][string]$Action,
  [ValidateRange(0, 100)][int]$Percent = 0,
  [ValidateRange(-100, 100)][int]$Delta = 0,
  # For 'restore': whether it was muted, and the device that it was read from.
  [switch]$Muted,
  [string]$Device = '',
  [string]$CacheDir = ''
)

. ([System.IO.Path]::Combine($PSScriptRoot, '_common.ps1'))

# Core Audio (IAudioEndpointVolume) on the default playback device. C# 5 only: Windows PowerShell
# compiles with the .NET Framework compiler. The vtable order of the interfaces must stay intact.
$source = @'
using System;
using System.Runtime.InteropServices;

namespace Beekeeper
{
    [Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IAudioEndpointVolume
    {
        [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
        [PreserveSig] int GetChannelCount(out uint channelCount);
        [PreserveSig] int SetMasterVolumeLevel(float levelDb, ref Guid eventContext);
        [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid eventContext);
        [PreserveSig] int GetMasterVolumeLevel(out float levelDb);
        [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
        [PreserveSig] int SetChannelVolumeLevel(uint channel, float levelDb, ref Guid eventContext);
        [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid eventContext);
        [PreserveSig] int GetChannelVolumeLevel(uint channel, out float levelDb);
        [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
        [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid eventContext);
        [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }

    [Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, out IAudioEndpointVolume endpointVolume);
        [PreserveSig] int OpenPropertyStore(int access, out IntPtr store);
        [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    }

    [Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
        [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
    }

    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    internal class MMDeviceEnumeratorComObject
    {
    }

    // The default playback device as it was when it was looked for: everything that a run does is done to that one.
    public sealed class Audio
    {
        private const int ERender = 0;
        private const int EMultimedia = 1;
        private const int ClsCtxAll = 23;

        private readonly IAudioEndpointVolume endpoint;
        private readonly string id;

        private Audio(IAudioEndpointVolume endpoint, string id)
        {
            this.endpoint = endpoint;
            this.id = id;
        }

        private static void Check(int hr)
        {
            if (hr < 0)
            {
                Marshal.ThrowExceptionForHR(hr);
            }
        }

        public static Audio Default()
        {
            IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorComObject();
            IMMDevice device;
            Check(enumerator.GetDefaultAudioEndpoint(ERender, EMultimedia, out device));
            string id;
            Check(device.GetId(out id));
            Guid iid = typeof(IAudioEndpointVolume).GUID;
            IAudioEndpointVolume endpoint;
            Check(device.Activate(ref iid, ClsCtxAll, IntPtr.Zero, out endpoint));
            return new Audio(endpoint, id);
        }

        public string Id
        {
            get { return id; }
        }

        public float GetVolume()
        {
            float level;
            Check(endpoint.GetMasterVolumeLevelScalar(out level));
            return level;
        }

        public void SetVolume(float level)
        {
            Guid context = Guid.Empty;
            Check(endpoint.SetMasterVolumeLevelScalar(level, ref context));
        }

        public bool GetMute()
        {
            bool mute;
            Check(endpoint.GetMute(out mute));
            return mute;
        }

        public void SetMute(bool mute)
        {
            Guid context = Guid.Empty;
            Check(endpoint.SetMute(mute, ref context));
        }
    }
}
'@

function ConvertTo-Percent {
  param([double]$Scalar)
  return [int][Math]::Round($Scalar * 100, [MidpointRounding]::AwayFromZero)
}

try {
  Import-CachedType -Name 'BeekeeperAudio' -Source $source -CacheDir $CacheDir
  $audio = [Beekeeper.Audio]::Default()
  if ($Action -eq 'restore' -and $Device -ne '' -and $audio.Id -ne $Device) {
    Exit-Failure 'failed' 'The playback device has changed.'
  }
  $current = ConvertTo-Percent ($audio.GetVolume())
  $wasMuted = $audio.GetMute()
  $target = $null

  switch ($Action) {
    'set' { $target = $Percent }
    'adjust' { $target = [Math]::Max(0, [Math]::Min(100, $current + $Delta)) }
    'mute' { $audio.SetMute($true) }
    'unmute' { $audio.SetMute($false) }
    'restore' {
      # Put back as it was, with none of the unmuting of the volume keys: muted before the level is set, unmuted after it, so that nothing is heard in between.
      if ($Muted) { $audio.SetMute($true) }
      $audio.SetVolume([single]($Percent / 100.0))
      if (-not $Muted) { $audio.SetMute($false) }
    }
  }

  if ($null -ne $target) {
    $audio.SetVolume([single]($target / 100.0))
    # Like the hardware volume keys: raising the level above zero also unmutes.
    if ($wasMuted -and $target -gt 0 -and ($Action -eq 'set' -or $Delta -gt 0)) {
      $audio.SetMute($false)
    }
  }

  $level = ConvertTo-Percent ($audio.GetVolume())
  $muted = $audio.GetMute()
  Write-Result ('{"percent":' + $level + ',"muted":' + (ConvertTo-JsonBool $muted) + ',"device":' + (ConvertTo-JsonString $audio.Id) + '}')
} catch {
  # PowerShell wraps what a .NET call throws, so the innermost error is asked.
  $cause = $_.Exception.GetBaseException()
  # 0x80070490 (E_NOTFOUND): there is no default playback device.
  if ($cause -is [System.Runtime.InteropServices.COMException] -and $cause.HResult -eq 0x80070490) {
    Exit-Failure 'unsupported' 'No audio output device is available.'
  }
  Exit-Failure 'failed' $cause.Message
}
