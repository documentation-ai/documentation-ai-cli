import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const VERSION_TIMEOUT_MS = 10_000;

/** Runs a program without a keyboard to read from, so one that asks a question can't wait for an answer. */
export async function runCommand(command: string, args: string[], timeout = 0): Promise<{ stdout: string; stderr: string }> {
  // npm, pnpm, yarn and claude can be .cmd files on Windows, which only a shell can start.
  const running = execFileAsync(command, args, { shell: process.platform === 'win32', timeout });
  running.child.stdin?.end();
  return running;
}

/** Asks the program for its version, which also works where only a shell can start it. */
export async function isCommandFound(command: string): Promise<boolean> {
  try {
    await runCommand(command, ['--version'], VERSION_TIMEOUT_MS);
    return true;
  } catch {
    return false;
  }
}
