import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { platform } from 'node:os'

// Surveille les sessions audio Windows (Core Audio API) pour détecter
// quand une autre application commence à jouer du son — afin de mettre
// Despote en pause automatiquement, façon "audio focus" mobile, mais
// sur desktop. Un processus PowerShell unique tourne en continu et
// notifie les changements d'état par ligne sur stdout, évitant les
// spawns répétés toutes les 2s.
//
// Sur macOS/Linux, start() est un no-op : la surveillance OS-level
// n'est pas encore implémentée pour ces plateformes.
//
// *** IMPLÉMENTATION ***
// Le PowerShell compile une petite classe C# via Add-Type qui utilise
// Windows Core Audio API (IMMDeviceEnumerator → IAudioSessionManager2
// → IAudioSessionEnumerator → IAudioSessionControl2) pour énumérer les
// sessions audio actives et leurs PID. Le marshaling COM est confié au
// CLR via [MarshalAs(UnmanagedType.Interface)] sur chaque paramètre out
// — pas de IntPtr manuel ni de Marshal.GetObjectForIUnknown, qui
// posaient problème avec l'apartment COM en PowerShell.

const POWERSHELL_ARGS = [
  '-STA',
  '-NoProfile',
  '-NonInteractive',
  '-ExecutionPolicy', 'Bypass',
  '-Command',
]

function psScript(ourPid: number, execPath: string): string {
  return `
$pidDespote = ${ourPid}
$cheminDespoteLit = '${execPath.replace(/'/g, "''")}'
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

// Interface de base retournée par GetSession — on cast vers Control2
// pour accéder à GetProcessId / GetState.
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

    public static bool HasOtherActiveSession(int ourPid, string notreChemin, string nosPidsCsv) {
        Diagnostics.Clear();
        try {
            var nosPids = new System.Collections.Generic.HashSet<uint>();
            nosPids.Add((uint)ourPid);
            if (!string.IsNullOrEmpty(nosPidsCsv)) {
                foreach (var s in nosPidsCsv.Split(',')) {
                    if (uint.TryParse(s, out uint parsed)) nosPids.Add(parsed);
                }
            }
            Diagnostics.Add("DIAG_SELF cheminDespote=" + (notreChemin ?? "null") + " nbNosPids=" + nosPids.Count);

            IMMDeviceEnumerator enumerator = (IMMDeviceEnumerator)new _MMDeviceEnumerator();
            IMMDevice device;
            int hr = enumerator.GetDefaultAudioEndpoint(
                EDataFlow.eRender, ERole.eMultimedia, out device);
            if (hr != 0 || device == null) return false;

            Guid iid = typeof(IAudioSessionManager2).GUID;
            object managerObj;
            hr = device.Activate(ref iid, 0, IntPtr.Zero, out managerObj);
            if (hr != 0 || managerObj == null) return false;
            IAudioSessionManager2 manager = (IAudioSessionManager2)managerObj;

            IAudioSessionEnumerator sessionEnum;
            hr = manager.GetSessionEnumerator(out sessionEnum);
            if (hr != 0 || sessionEnum == null) return false;

            int count;
            sessionEnum.GetCount(out count);
            bool foundOther = false;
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

                string cheminSession = "?";
                string jugee = "?";
                if (pid == 0) {
                    jugee = "PID0";
                } else {
                    try {
                        var proc = System.Diagnostics.Process.GetProcessById((int)pid);
                        cheminSession = proc.MainModule.FileName;
                        bool estNous = nosPids.Contains(pid)
                                       || string.Equals(cheminSession, notreChemin, StringComparison.OrdinalIgnoreCase);
                        jugee = estNous ? "NOUS" : "AUTRE";
                    } catch { jugee = nosPids.Contains(pid) ? "NOUS" : "ERR_RESOLVE"; }
                }

                string peakStr = "-";
                if (state == AudioSessionState.Active && pid != 0 && jugee == "AUTRE") {
                    try {
                        IAudioMeterInformation meter = control as IAudioMeterInformation;
                        if (meter != null) {
                            float peak;
                            int hrPeak = meter.GetPeakValue(out peak);
                            if (hrPeak == 0) {
                                peakStr = peak.ToString("F6");
                                if (peak > 0.001f) foundOther = true;
                            } else {
                                peakStr = "HR_ERR=" + hrPeak;
                            }
                        } else {
                            peakStr = "NO_METER";
                        }
                    } catch { peakStr = "ERR_CAST"; }
                }

                Diagnostics.Add("DIAG_SESSION pid=" + pid + " etat=" + state + " chemin=" + cheminSession + " jugee=" + jugee + " peak=" + peakStr);
            }
            return foundOther;
        } catch {
            return false;
        }
    }
}
'@

$erreur = $null
try { Add-Type -TypeDefinition $code -ErrorAction Stop }
catch { Write-Output "ADD_TYPE_ERROR:$($_.Exception.Message)" ; exit 1 }

$cheminDespote = try { ([System.Diagnostics.Process]::GetProcessById($pidDespote)).MainModule.FileName } catch { "inconnu" }
Write-Output "DIAG_OURPID=$pidDespote DIAG_CHEMIN_DESPOTE=$cheminDespote"

# Construit la liste de tous les PID descendants (BFS) pour exclure tous
# les sous-processus Electron de la détection. Get-CimInstance est fiable
# car le processus PowerShell est un enfant direct d'Electron.
$tousNosPids = @($pidDespote)
$idx = 0
while ($idx -lt $tousNosPids.Count) {
    $courant = $tousNosPids[$idx]
    $idx++
    $enfants = try {
        @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $courant" -ErrorAction Stop | ForEach-Object { $_.ProcessId })
    } catch { @() }
    foreach ($e in $enfants) {
        if ($e -notin $tousNosPids) { $tousNosPids += $e }
    }
}
$nosPidsCsv = $tousNosPids -join ','

Write-Output "started"
$dernier = ""
while ($true) {
    try {
        $autre = [AudioHelper]::HasOtherActiveSession($pidDespote, $cheminDespoteLit, $nosPidsCsv)
        foreach ($ligne in [AudioHelper]::Diagnostics) { Write-Output $ligne }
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
  start(ourPid: number): void
  stop(): void
  on(event: 'interrupted', listener: () => void): this
  on(event: 'resumed', listener: () => void): this
  removeAllListeners(event?: string): this
}

export function createAudioFocusMonitor(): AudioFocusMonitor {
  const emitter = new EventEmitter()
  let child: ChildProcess | null = null
  let started = false

  let buffer = ''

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

  function start(ourPid: number): void {
    if (started) return
    if (platform() !== 'win32') return

    started = true
    try {
      child = spawn(
        'powershell.exe',
        [...POWERSHELL_ARGS, psScript(ourPid, process.execPath)],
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
  }

  return Object.assign(emitter, { start, stop })
}
