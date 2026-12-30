import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import type { ResolvedLaunch } from '../../shared/types';

const WINDOWS_PTY_CONSOLE_CSHARP = String.raw`using System;
using System.Runtime.InteropServices;
public static class MusterInteractiveConsole {
  private delegate bool Handler(uint kind);
  private static readonly Handler HeldHandler = Handle;
  private static bool Handle(uint kind) { return kind == 0 || kind == 1; }
  [DllImport("kernel32.dll", SetLastError=true)]
  private static extern bool SetConsoleCtrlHandler(Handler handler, bool add);
  public static void Protect() {
    if (!SetConsoleCtrlHandler(HeldHandler, true)) throw new System.ComponentModel.Win32Exception();
  }
  public static void WaitForInputOrExit(System.Threading.Tasks.Task<string> input, System.Diagnostics.Process process) {
    using (var processEvent = new System.Threading.EventWaitHandle(false, System.Threading.EventResetMode.AutoReset)) {
      processEvent.SafeWaitHandle = new Microsoft.Win32.SafeHandles.SafeWaitHandle(process.Handle, false);
      System.Threading.WaitHandle.WaitAny(new [] { ((IAsyncResult)input).AsyncWaitHandle, processEvent });
    }
  }
}`;

export const WINDOWS_PTY_CONSOLE_HASH = createHash('sha256')
  .update(WINDOWS_PTY_CONSOLE_CSHARP, 'utf8')
  .digest('hex');

export const WINDOWS_PTY_CONSOLE_DLL_NAME = `muster-pty-console-${WINDOWS_PTY_CONSOLE_HASH}.dll`;
export const WINDOWS_PTY_CONSOLE_HASH_NAME = `${WINDOWS_PTY_CONSOLE_DLL_NAME}.sha256`;

export function defaultWindowsPtyCacheDir(
  env: NodeJS.ProcessEnv = process.env,
  homedir: string = os.homedir()
): string {
  const explicit = env.MUSTER_PTY_CACHE_DIR?.trim();
  if (explicit) return explicit;
  const localAppData = env.LOCALAPPDATA?.trim();
  if (localAppData) {
    return path.win32.join(localAppData, 'MusterConsole', 'pty-cache');
  }
  const userProfile = env.USERPROFILE?.trim() || homedir;
  return path.win32.join(userProfile, 'AppData', 'Local', 'MusterConsole', 'pty-cache');
}

/** A console-subsystem held root; Electron's GUI executable cannot be the ConPTY console anchor. */
const WINDOWS_PTY_BOOTSTRAP = `
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
$pipe=$null; $reader=$null; $writer=$null; $command=$null
try {
  function IsRegularFile([string]$p) {
    if (![System.IO.File]::Exists($p)) { return $false }
    $fi=New-Object System.IO.FileInfo($p)
    return (($fi.Attributes -band ([System.IO.FileAttributes]::ReparsePoint -bor [System.IO.FileAttributes]::Directory)) -eq 0) -and ($fi.Length -gt 0)
  }
  function IsTrustedAcl([string]$p,[string]$ownerExpected) {
    $acl=if ([IO.Directory]::Exists($p)) { [IO.Directory]::GetAccessControl($p) } else { [IO.File]::GetAccessControl($p) }
    $ownerSid=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if ($ownerSid -ne $ownerExpected) { return $false }
    $untrustedSids=@('S-1-1-0','S-1-5-32-545','S-1-5-11')
    $writeMask=([int]([System.Security.AccessControl.FileSystemRights]::Write -bor [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [System.Security.AccessControl.FileSystemRights]::Delete -bor [System.Security.AccessControl.FileSystemRights]::ChangePermissions -bor [System.Security.AccessControl.FileSystemRights]::TakeOwnership)) -bor 0x50000000
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
      if ($rule.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }
      $sid=$rule.IdentityReference.Value
      if (($untrustedSids -contains $sid) -and (([int]$rule.FileSystemRights -band $writeMask) -ne 0)) { return $false }
    }
    return $true
  }
  function SetNewFileOwner($p,$user) {
    if (!(IsRegularFile $p)) { throw 'Invalid PTY cache output' }
    $acl=[IO.File]::GetAccessControl($p,[Security.AccessControl.AccessControlSections]::Owner)
    if (!$user.Equals($acl.GetOwner([Security.Principal.SecurityIdentifier]))) {
      $acl.SetOwner($user)
      [IO.File]::SetAccessControl($p,$acl)
    }
  }
  function FileDigest([string]$p) {
    $sha=[Security.Cryptography.SHA256]::Create()
    try {
      $stream=[IO.File]::OpenRead($p)
      try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','').ToLowerInvariant() }
      finally { $stream.Dispose() }
    } finally { $sha.Dispose() }
  }
  function ProtectConsole {
    $src=@'
${WINDOWS_PTY_CONSOLE_CSHARP}
'@
    $dllLoaded=$false
    $stage='directory'
    $prior=$Error[0]
    $cacheDir=$env:MUSTER_PTY_CACHE_DIR
    if (!$cacheDir) {
      if ($env:LOCALAPPDATA) { $cacheDir=[System.IO.Path]::Combine($env:LOCALAPPDATA,'MusterConsole','pty-cache') }
      elseif ($env:USERPROFILE) { $cacheDir=[System.IO.Path]::Combine($env:USERPROFILE,'AppData','Local','MusterConsole','pty-cache') }
    }
    try {
      if ($cacheDir) {
        $user=[Security.Principal.WindowsIdentity]::GetCurrent().User
        $currentUserSid=$user.Value
        if (![System.IO.Directory]::Exists($cacheDir)) {
          $security=[Security.AccessControl.DirectorySecurity]::new()
          $security.SetOwner($user)
          $security.SetAccessRuleProtection($true,$false)
          $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user,'FullControl','ContainerInherit, ObjectInherit','None','Allow'))
          [void][System.IO.Directory]::CreateDirectory($cacheDir,$security)
        }
        $dirInfo=New-Object System.IO.DirectoryInfo($cacheDir)
        if ($dirInfo.Exists -and (($dirInfo.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0) -and (IsTrustedAcl $cacheDir $currentUserSid)) {
          $stage='files'
          $dllPath=[System.IO.Path]::Combine($cacheDir,'${WINDOWS_PTY_CONSOLE_DLL_NAME}')
          $hashPath=[System.IO.Path]::Combine($cacheDir,'${WINDOWS_PTY_CONSOLE_HASH_NAME}')
          $dllExists=[System.IO.File]::Exists($dllPath) -or [System.IO.Directory]::Exists($dllPath)
          if (!$dllExists) {
            $stage='compile'
            $tag=$PID.ToString()+'.'+[Guid]::NewGuid().ToString('N')
            $tmpDll=[System.IO.Path]::Combine($cacheDir,('muster-pty-console-${WINDOWS_PTY_CONSOLE_HASH}.'+$tag+'.tmp.dll'))
            $tmpHash=[System.IO.Path]::Combine($cacheDir,('muster-pty-console-${WINDOWS_PTY_CONSOLE_HASH}.'+$tag+'.tmp.sha256'))
            $movedDll=$false
            try {
              Add-Type -TypeDefinition $src -OutputAssembly $tmpDll | Out-Null
              SetNewFileOwner $tmpDll $user
              $computed=FileDigest $tmpDll
              $hashEncoding=New-Object System.Text.UTF8Encoding($false)
              [System.IO.File]::WriteAllText($tmpHash,$computed,$hashEncoding)
              SetNewFileOwner $tmpHash $user
              $stage='publish'
              try {
                [System.IO.File]::Move($tmpDll,$dllPath)
                $movedDll=$true
              } catch {
                try { if ([System.IO.File]::Exists($tmpDll)) { [System.IO.File]::Delete($tmpDll) } } catch {}
              }
              if ($movedDll) {
                try {
                  if ([System.IO.File]::Exists($hashPath) -and (IsRegularFile $hashPath) -and (IsTrustedAcl $hashPath $currentUserSid)) { [System.IO.File]::Delete($hashPath) }
                  [System.IO.File]::Move($tmpHash,$hashPath)
                } catch {
                  try { if ([System.IO.File]::Exists($tmpHash)) { [System.IO.File]::Delete($tmpHash) } } catch {}
                }
              } else {
                try { if ([System.IO.File]::Exists($tmpHash)) { [System.IO.File]::Delete($tmpHash) } } catch {}
              }
            } catch {
              try { if ([System.IO.File]::Exists($tmpDll)) { [System.IO.File]::Delete($tmpDll) } } catch {}
              try { if ([System.IO.File]::Exists($tmpHash)) { [System.IO.File]::Delete($tmpHash) } } catch {}
            }
          }
          if ((IsRegularFile $dllPath) -and (IsRegularFile $hashPath) -and (IsTrustedAcl $cacheDir $currentUserSid) -and (IsTrustedAcl $dllPath $currentUserSid) -and (IsTrustedAcl $hashPath $currentUserSid)) {
            $stage='verify'
            $expectedHash=[System.IO.File]::ReadAllText($hashPath).Trim().ToLowerInvariant()
            if ($expectedHash -match '^[0-9a-f]{64}$') {
              $actualHash=FileDigest $dllPath
              if ($actualHash -eq $expectedHash) {
                $stage='load'
                Add-Type -LiteralPath $dllPath | Out-Null
                if (('MusterInteractiveConsole' -as [type]) -ne $null) { $dllLoaded=$true }
              }
            }
          }
        }
      }
    } catch { $dllLoaded=$false }
    $script:consoleCache=if ($dllLoaded) { 'cached' } else { 'memory:'+ $stage }
    if (!$dllLoaded -and $Error[0] -and $Error[0] -ne $prior) {
      $err=$Error[0]
      $cause=$err.Exception.GetBaseException()
      $script:consoleCache+=':'+ $err.InvocationInfo.ScriptLineNumber +':'+ $cause.GetType().Name +':'+ $cause.HResult
    }
    if (!$dllLoaded) { Add-Type -TypeDefinition $src | Out-Null }
    [MusterInteractiveConsole]::Protect()
  }
  $name=$env:MUSTER_PTY_OWNER_ENDPOINT.Substring(9)
  $pipe=New-Object System.IO.Pipes.NamedPipeClientStream('.', $name, [System.IO.Pipes.PipeDirection]::InOut, [System.IO.Pipes.PipeOptions]::Asynchronous)
  $pipe.Connect(7000)
  $utf8=New-Object System.Text.UTF8Encoding($false)
  $reader=New-Object System.IO.StreamReader($pipe,$utf8,$false,4096,$true)
  $writer=New-Object System.IO.StreamWriter($pipe,$utf8,4096,$true)
  $writer.AutoFlush=$true; $writer.NewLine=[string][char]10
  function Send($frame) { $writer.WriteLine(($frame | ConvertTo-Json -Compress -Depth 8)) }
  function QuoteArgument([string]$value) {
    # CommandLineToArgvW/libuv quoting, without executing data as PowerShell.
    $result='"'; $slashes=0
    foreach($character in $value.ToCharArray()) {
      if($character -eq [char]92){$slashes++;continue}
      if($character -eq [char]34){$result+=('\\' * (2*$slashes+1))+'"';$slashes=0;continue}
      $result+=('\\' * $slashes)+$character; $slashes=0
    }
    return $result+('\\' * (2*$slashes))+'"'
  }
  Send @{type='hello';token=$env:MUSTER_PTY_OWNER_TOKEN;pid=$PID}
  $pending=$reader.ReadLineAsync(); $launched=$false; $reported=$false
  while($true) {
    if($pending.IsCompleted) {
      $line=$pending.GetAwaiter().GetResult()
      if($null -eq $line){exit 92}
      if($line.Length -gt 16777216){throw 'PTY control frame exceeds limit'}
      $message=$line | ConvertFrom-Json
      if($message.type -eq 'challenge'){Send @{type='proof';nonce=$message.nonce;pid=$PID}}
      elseif($message.type -eq 'run' -and !$launched) {
        $launched=$true
        try {
          # The run frame is sent only after the held root belongs to its Job.
          ProtectConsole
          $info=New-Object System.Diagnostics.ProcessStartInfo
          $info.FileName=[string]$message.command; $info.WorkingDirectory=[string]$message.cwd
          $info.UseShellExecute=$false; $info.CreateNoWindow=$false
          if($message.windowsVerbatimArguments){$info.Arguments=([string[]]$message.args -join ' ')}
          else {$info.Arguments=(($message.args | ForEach-Object {QuoteArgument ([string]$_)}) -join ' ')}
          $info.EnvironmentVariables.Clear()
          foreach($property in $message.env.PSObject.Properties){$info.EnvironmentVariables[$property.Name]=[string]$property.Value}
          $command=New-Object System.Diagnostics.Process; $command.StartInfo=$info
          if(!$command.Start()){throw 'Windows shell could not be started'}
          Send @{type='started';consoleCache=$script:consoleCache}
        } catch {
          $originalError=$_.Exception.Message
          if($null -ne $command){$command.Dispose();$command=$null}
          Send @{type='failed';error=('Windows interactive command startup failed (PowerShell/Add-Type capability required): '+$originalError)}
        }
      }
      $pending=$reader.ReadLineAsync()
    }
    if($null -ne $command -and !$reported -and $command.HasExited){$reported=$true;Send @{type='completed';code=$command.ExitCode}}
    if($null -ne $command -and !$reported){[MusterInteractiveConsole]::WaitForInputOrExit($pending,$command)}
    else {$pending.Wait()}
  }
} catch {
  $failure='Windows interactive console bootstrap failed (PowerShell/Add-Type capability required): '+$_.Exception.Message
  if($null -ne $writer){try{Send @{type='failed';error=$failure}}catch{}}
  [Console]::Error.WriteLine($failure)
  exit 93
} finally {
  if($null -ne $command){$command.Dispose()}
  if($null -ne $writer){$writer.Dispose()}
  if($null -ne $reader){$reader.Dispose()}
  if($null -ne $pipe){$pipe.Dispose()}
}
`;

export function windowsPtyBootstrap(
  endpoint: string,
  token: string,
  cacheDir: string = defaultWindowsPtyCacheDir()
): ResolvedLaunch {
  return {
    command: path.win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(WINDOWS_PTY_BOOTSTRAP, 'utf16le').toString('base64')],
    env: {
      MUSTER_PTY_OWNER_ENDPOINT: endpoint,
      MUSTER_PTY_OWNER_TOKEN: token,
      MUSTER_PTY_CACHE_DIR: cacheDir
    }
  };
}
