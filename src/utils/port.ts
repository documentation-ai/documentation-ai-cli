import net from 'node:net';

const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1'];
const CONNECT_TIMEOUT_MS = 300;

export interface FindAvailablePortOptions {
  host?: boolean;
  maxAttempts?: number;
}

function canListenOnPort(port: number, bindHost: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();

    server.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
        resolve(false);
        return;
      }
      reject(err);
    });

    server.once('listening', () => {
      server.close((closeErr) => {
        if (closeErr) {
          reject(closeErr);
          return;
        }
        resolve(true);
      });
    });

    server.listen(port, bindHost);
  });
}

/**
 * Whether another app answers on the port. Listening on 127.0.0.1 succeeds beside an app
 * listening on every address or on ::1, and `localhost` would then open that app.
 */
function isPortAnswering(port: number, address: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: address, timeout: CONNECT_TIMEOUT_MS });
    const settle = (isAnswering: boolean) => {
      socket.destroy();
      resolve(isAnswering);
    };
    socket.once('connect', () => settle(true));
    socket.once('timeout', () => settle(false));
    socket.once('error', () => settle(false));
  });
}

async function isPortAvailable(port: number, bindHost: string): Promise<boolean> {
  const answers = await Promise.all(LOOPBACK_ADDRESSES.map((address) => isPortAnswering(port, address)));
  return !answers.includes(true) && canListenOnPort(port, bindHost);
}

export async function findAvailablePort(
  startPort: number,
  options: FindAvailablePortOptions = {},
): Promise<number> {
  if (!Number.isInteger(startPort) || startPort < 1 || startPort > 65535) {
    throw new Error(`Invalid port number: ${startPort}. Expected an integer between 1 and 65535.`);
  }

  const bindHost = options.host ? '0.0.0.0' : '127.0.0.1';
  const maxAttempts = options.maxAttempts ?? 21;

  for (let offset = 0; offset < maxAttempts; offset += 1) {
    const candidate = startPort + offset;
    if (candidate > 65535) break;
    if (await isPortAvailable(candidate, bindHost)) {
      return candidate;
    }
  }

  throw new Error(
    `No available port found in range ${startPort}-${Math.min(65535, startPort + maxAttempts - 1)}.`,
  );
}
