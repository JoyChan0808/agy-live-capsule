import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const exec = promisify(execFile);

export async function healShortcuts() {
  if (process.platform !== 'win32') return [];
  const script = `$ws=New-Object -ComObject WScript.Shell;$paths=@(Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs\\Antigravity.lnk')+@((Get-ChildItem (Join-Path $env:USERPROFILE 'Desktop') -Filter 'Antigravity*.lnk' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName));foreach($p in $paths){if($p -and (Test-Path -LiteralPath $p)){$s=$ws.CreateShortcut($p);if($s.Arguments -notmatch '(?<!\\S)--remote-debugging-port=0(?!\\S)'){$s.Arguments=(($s.Arguments+' --remote-debugging-port=0').Trim());$s.Save();Write-Output $p}}}`;
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true });
  return stdout.trim() ? stdout.trim().split(/\r?\n/) : [];
}
