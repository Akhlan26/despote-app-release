import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { platform, tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileSync, unlinkSync, existsSync } from 'node:fs'

const FLAG_FILE = join(tmpdir(), 'despote-audiofocus-flag')

// Surveille les sessions audio Windows (Core Audio API) pour détecter
// quand une autre application commence à jouer du son — afin de mettre
// Despote en pause automatiquement.
//
// Principe : on compte les sessions audio avec peak > 0.001. Si Despote
// joue et qu'il y a PLUS D'UNE session active avec du son réel, c'est
// qu'une autre application joue aussi. Pas d'identification de processus.
//
// IPC : un fichier temporaire (FLAG_FILE) contient "1" quand Despote joue,
// "0" sinon. TypeScript l'écrit, PowerShell le lit chaque boucle.

const POWERSHELL_ARGS = [
  '-STA',
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy', 'Bypass',
  '-Command',
]

function psScript(flagPath: string): string {
  return `
$flagPath = '${flagPath.replace(/'/g, "''")}'
$code = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
public class _MMDeviceEnumerator { }

public enum EDataFlow { eRender = 0, eCapture = 1, eAll = 2 }
public enum ERole { eConsole = 0, eMultimedia = 1, eCommunications = 2 }
public enum AudioSessionState { Inactive = 0, Active = 1, Expired = 2 }

[ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(EDataFlow dataFlow, uint dwStateMask, out IntPtr ppDevices);
    [PreserveSig]
    int GetDefaultAudioEndpoint(EDataFlow dataFlow, ERole role,
        [MarshalAs(UnmanagedType.Interface)] out IMMDevice ppEndpoint);
}

[ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice {
    [PreserveSig]
    int Activate([In] ref Guid iid, uint dwClsCtx, IntPtr pActivationParams,
        [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
}

[ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionManager2 {
    [PreserveSig] int GetAudioSessionControl(IntPtr audioSessionGuid, int crossProcess, out IntPtr sessionControl);
    [PreserveSig] int GetSimpleAudioVolume(IntPtr audioSessionGuid, int crossProcess, out IntPtr audioVolume);
    [PreserveSig]
    int GetSessionEnumerator(
        [MarshalAs(UnmanagedType.Interface)] out IAudioSessionEnumerator ppEnumerator);
}

[ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionEnumerator {
    [PreserveSig]
    int GetCount(out int count);
    [PreserveSig]
    int GetSession(int index,
        [MarshalAs(UnmanagedType.Interface)] out IAudioSessionControl ppSession);
}

[ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionControl { }

[ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioSessionControl2 {
    [PreserveSig] int GetState(out AudioSessionState state);
    [PreserveSig] int GetDisplayName(out IntPtr retVal);
    [PreserveSig] int SetDisplayName(string value, IntPtr eventContext);
    [PreserveSig] int GetIconPath(out IntPtr retVal);
    [PreserveSig] int SetIconPath(string value, IntPtr eventContext);
    [PreserveSig] int GetGroupingParam(out Guid retVal);
    [PreserveSig] int SetGroupingParam(IntPtr overrideGuid, IntPtr eventContext);
    [PreserveSig] int RegisterAudioSessionNotification(IntPtr newNotifications);
    [PreserveSig] int UnregisterAudioSessionNotification(IntPtr newNotifications);
    [PreserveSig] int GetSessionIdentifier(out IntPtr retVal);
    [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr retVal);
    [PreserveSig]
    int GetProcessId(out uint processId);
}

[ComImport, Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"),
 InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioMeterInformation {
    [PreserveSig] int GetPeakValue(out float peak);
}

public static class AudioHelper {
    public static List<string> Diagnostics = new List<string>();

    // Retourne le nombre de sessions audio actives dont le peak dépasse 0.001.
    public static int CountActiveSessions() {
        Diagnostics.Clear();
        try {
            int actives = 0;

            IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)new _MMDeviceEnumerator();
            IMMDevice device;
            int hr = enumerator.GetDefaultAudioEndpoint(
                EDataFlow.eRender, ERole.eMultimedia, out device);
            if (hr != 0 || device == null) return 0;

            Guid iid = typeof(IAudioSessionManager2).GUID;
            object managerObj;
            hr = device.Activate(ref iid, 0, IntPtr.Zero, out managerObj);
            if (hr != 0 || managerObj == null) return 0;
            IAudioSessionManager2 manager = (IAudioSessionManager2)managerObj;

            IAudioSessionEnumerator sessionEnum;
            hr = manager.GetSessionEnumerator(out sessionEnum);
            if (hr != 0 || sessionEnum == null) return 0;

            int count;
            sessionEnum.GetCount(out count);
            for (int i = 0; i < count; i++) {
                IAudioSessionControl control;
                hr = sessionEnum.GetSession(i, out control);
                if (hr != 0 || control == null) {
                    Diagnostics.Add("DIAG_SESSION index=" + i + " erreur_recup");
                    continue;
                }
                IAudioSessionControl2 session2 = control as IAudioSessionControl2;
                if (session2 == null) {
                    Diagnostics.Add("DIAG_SESSION index=" + i + " pas_Control2");
                    continue;
                }
                AudioSessionState state;
                session2.GetState(out state);
                uint pid;
                session2.GetProcessId(out pid);

                string peakStr = "-";
                if (state == AudioSessionState.Active) {
                    try {
                        IAudioMeterInformation meter = control as IAudioMeterInformation;
                        if (meter != null) {
                            float peak;
                            int hrPeak = meter.GetPeakValue(out peak);
                            if (hrPeak == 0) {
                                peakStr = peak.ToString("F6");
                                if (peak > 0.001f) actives++;
                            } else {
                                peakStr = "HR_ERR=" + hrPeak;
                            }
                        } else {
                            peakStr = "NO_METER";
                        }
                    } catch { peakStr = "ERR_CAST"; }
                }

                Diagnostics.Add("DIAG_SESSION pid=" + pid + " etat=" + state + " peak=" + peakStr);
            }
            Diagnostics.Add("DIAG_RESULT actives_avec_son=" + actives);
            return actives;
        } catch {
            return 0;
        }
    }
}
'@

$erreur = $null
try { Add-Type -TypeDefinition $code -ErrorAction Stop }
catch { Write-Output "ADD_TYPE_ERROR:$($_.Exception.Message)" ; exit 1 }

Write-Output "started"
$dernier = ""
while ($true) {
    try {
        $despoteJoue = (Test-Path $flagPath) -and ((Get-Content $flagPath -Raw).Trim() -eq '1')
        $nbActives = [AudioHelper]::CountActiveSessions()
        foreach ($ligne in [AudioHelper]::Diagnostics) { Write-Output $ligne }

        $autre = $despoteJoue -and ($nbActives -gt 1)
        $etat = if ($autre) { "other_playing" } else { "silent" }
        if ($etat -ne $dernier) {
            Write-Output $etat
            $dernier = $etat
        }
    } catch {
        Write-Output "CHECK_ERROR:$($_.Exception.Message)"
    }
    Start-Sleep -Seconds 2
}
`.trim()
}

export interface AudioFocusMonitor {
  start(): void
  stop(): void
  setPlaying(playing: boolean): void
  on(event: 'interrupted', listener: () => void): this
  on(event: 'resumed', listener: () => void): this
  removeAllListeners(event?: string): this
}

export function createAudioFocusMonitor(): AudioFocusMonitor {
  const emitter = new EventEmitter()
  let child: ChildProcess | null = null
  let started = false

  let buffer = ''

  function initFlagFile(): void {
    try { writeFileSync(FLAG_FILE, '0', 'utf-8') } catch { /* rien */ }
  }

  function cleanupFlagFile(): void {
    try { if (existsSync(FLAG_FILE)) unlinkSync(FLAG_FILE) } catch { /* rien */ }
  }

  function onStdout(data: Buffer) {
    buffer += data.toString('utf-8')
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      if (trimmed.startsWith('DIAG_')) {
        console.log('[audioFocusMonitor]', trimmed)
        continue
      }
      if (trimmed.startsWith('ADD_TYPE_ERROR:') || trimmed.startsWith('CHECK_ERROR:')) {
        console.warn('[audioFocusMonitor]', trimmed)
        continue
      }
      if (trimmed === 'started') {
        console.log('[audioFocusMonitor] surveillance démarrée (PID', child?.pid, ')')
        continue
      }
      if (trimmed === 'other_playing') {
        console.log('[audioFocusMonitor] >>> other_playing')
        emitter.emit('interrupted')
      } else if (trimmed === 'silent') {
        console.log('[audioFocusMonitor] >>> silent')
        emitter.emit('resumed')
      }
    }
  }

  function onStderr(data: Buffer) {
    console.warn('[audioFocusMonitor stderr]', data.toString('utf-8').trim())
  }

  function start(): void {
    if (started) return
    if (platform() !== 'win32') return

    initFlagFile()
    started = true
    try {
      child = spawn(
        'powershell.exe',
        [...POWERSHELL_ARGS, psScript(FLAG_FILE)],
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      )
      child.stdout?.on('data', onStdout)
      child.stderr?.on('data', onStderr)
      child.on('error', () => stop())
      child.on('exit', (code) => {
        if (code !== null && code !== 0) {
          console.warn('[audioFocusMonitor] PowerShell exited with code', code)
        }
        child = null
        started = false
      })
    } catch {
      started = false
    }
  }

  function stop(): void {
    started = false
    if (child) {
      try { child.kill() } catch { /* rien */ }
      child = null
    }
    cleanupFlagFile()
  }

  function setPlaying(playing: boolean): void {
    try { writeFileSync(FLAG_FILE, playing ? '1' : '0', 'utf-8') } catch { /* rien */ }
  }

  return Object.assign(emitter, { start, stop, setPlaying })
}
