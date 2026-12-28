import { spawn } from 'node:child_process';

export function shouldOpenBrowser(
  noOpen: boolean,
  env: NodeJS.ProcessEnv = process.env,
  isTTY: boolean = Boolean(process.stdout.isTTY),
): boolean {
  if (noOpen) return false;
  if (env.CI) return false;
  return isTTY;
}

export function openBrowser(url: string): void {
  try {
    let command: string;
    let args: string[];
    if (process.platform === 'darwin') {
      command = 'open';
      args = [url];
    } else if (process.platform === 'win32') {
      command = 'cmd';
      args = ['/c', 'start', '', url];
    } else {
      command = 'xdg-open';
      args = [url];
    }

    const child = spawn(command, args, {
      stdio: 'ignore',
      detached: true,
    });
    child.on('error', () => {
      // Ignore failures when no browser/opener is available.
    });
    child.unref();
  } catch {
    // Non-fatal.
  }
}
