import net from 'node:net';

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
    const available = await canListenOnPort(candidate, bindHost);
    if (available) {
      return candidate;
    }
  }

  throw new Error(
    `No available port found in range ${startPort}-${Math.min(65535, startPort + maxAttempts - 1)}.`,
  );
}
