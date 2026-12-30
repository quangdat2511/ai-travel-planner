import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Behavior } from '../server/fake-model.js';
import type { ServerInfo } from '../server/main.js';

/** What the web server sent to the model: the HTTP bodies, as text. */
export interface TestServer extends ServerInfo {
  /** Picks how the fake model behaves, and forgets the requests before now. */
  setModel: (behavior: Behavior) => Promise<void>;
  modelRequests: () => Promise<string[]>;
  stop: () => Promise<void>;
}

/** Starts e2e/server/main.ts in its own process, with an empty database. */
export async function startServer(): Promise<TestServer> {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', fileURLToPath(new URL('../server/main.ts', import.meta.url))],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  );
  const lines = createInterface({ input: child.stdout });
  const info = await Promise.race([
    once(lines, 'line').then(([line]) => JSON.parse(line as string) as ServerInfo),
    once(child, 'exit').then(([code]) => {
      throw new Error(`The test server stopped with code ${String(code)}.`);
    }),
  ]);
  return {
    ...info,
    setModel: async (behavior) => {
      await fetch(`${info.modelUrl}/__behavior`, { method: 'POST', body: behavior });
    },
    modelRequests: async () =>
      (await (await fetch(`${info.modelUrl}/__requests`)).json()) as string[],
    stop: async () => {
      child.kill();
      await once(child, 'exit');
    },
  };
}
