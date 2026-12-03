/**
 * Connects a webhook dispatcher to a gateway event bus. The subscriber is synchronous and cheap: it
 * starts an async lookup of the current webhook list and hands each definition to `enqueue`, which
 * never blocks or throws. Any failure (an unreadable list, a throwing dispatcher) is swallowed so the
 * call path that emitted the event is never affected.
 */
import { stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { GatewayEvents } from '../events.js';
import { createLocalWebhookFetch, createWebhookDispatcher } from './dispatcher.js';
import type { WebhookDispatcher, WebhookDispatcherDeps } from './dispatcher.js';
import { createLocalWebhookStore } from './local-store.js';
import type { WebhookDefinition } from './types.js';

/** Returns the unsubscribe function. */
export function attachWebhooks(
  events: GatewayEvents,
  listWebhooks: () => Promise<readonly WebhookDefinition[]>,
  dispatcher: WebhookDispatcher,
): () => void {
  return events.subscribe((e) => {
    try {
      listWebhooks().then(
        (defs) => {
          for (const def of defs) dispatcher.enqueue(def, e);
        },
        () => undefined,
      );
    } catch {
      // a throwing list function must not reach the emitter
    }
  });
}

export interface LocalWebhooksHandle {
  close(): Promise<void>;
}

/**
 * Local `serve`: always attaches a dispatcher fed from `<config dir>/.uninvited/webhooks.json`, so a
 * webhook created later (for example through `uninvited ui`) is delivered without a restart. The file
 * is re-read per event but only when its size or modification time changed. A missing file means no
 * webhooks; an unreadable one means none either, with one diagnostic on stderr per change, and never
 * affects the call that emitted the event. Disabling a webhook is persisted to the file.
 */
export async function startLocalWebhooks(
  configPath: string,
  events: GatewayEvents,
  deps: Partial<WebhookDispatcherDeps> = {},
): Promise<LocalWebhooksHandle> {
  const store = createLocalWebhookStore({ baseDir: dirname(resolve(configPath)) });
  let stamp: string | undefined;
  let cached: WebhookDefinition[] = [];
  const list = async (): Promise<WebhookDefinition[]> => {
    let next: string;
    try {
      const s = await stat(store.filePath);
      next = `${s.mtimeMs}:${s.ctimeMs}:${s.size}`;
    } catch {
      next = 'absent';
    }
    if (next === stamp) return cached;
    if (next === 'absent') {
      stamp = next;
      cached = [];
      return cached;
    }
    try {
      cached = await store.listDefinitions();
    } catch {
      cached = [];
      console.error('uninvited: webhooks.json is unreadable; webhooks are off until it is fixed');
    }
    stamp = next;
    return cached;
  };
  const dispatcher = createWebhookDispatcher({
    fetchImpl: createLocalWebhookFetch(),
    isActive: async (definition) => {
      try {
        return (await store.listDefinitions()).some((current) => current.id === definition.id && current.disabledAtMs === undefined);
      } catch {
        return false;
      }
    },
    onDisable: (id, atMs) => {
      store.markDisabled(id, atMs).catch(() => undefined);
    },
    ...deps,
  });
  const detach = attachWebhooks(events, list, dispatcher);
  return {
    async close() {
      detach();
      await dispatcher.close();
    },
  };
}
