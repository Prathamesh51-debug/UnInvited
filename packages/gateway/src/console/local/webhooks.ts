// Local webhook port for the console: checks the URL with the upstream policy before a secret
// exists, then stores through the local webhook store. Delivery is wired elsewhere.
import type { UpstreamPolicy } from '../../upstream-policy.js';
import { PolicyError } from '../../upstream-policy.js';
import { createLocalWebhookStore, WebhookStoreError } from '../../webhooks/local-store.js';
import type { LocalWebhookStore } from '../../webhooks/local-store.js';
import { ConsoleError } from '../types.js';
import type { CreatedWebhook, CreateWebhook, WebhookView } from '../types.js';

export interface LocalWebhooksPort {
  list(): Promise<WebhookView[]>;
  create(input: CreateWebhook): Promise<CreatedWebhook>;
  remove(id: string): Promise<void>;
}

export interface LocalWebhooksOptions {
  policy: UpstreamPolicy;
  baseDir: string;
  /** Test seam; defaults to the file store under `<baseDir>/.uninvited/webhooks.json`. */
  store?: LocalWebhookStore;
}

function mapStoreError(e: unknown): never {
  if (e instanceof ConsoleError) throw e;
  if (e instanceof WebhookStoreError) {
    switch (e.code) {
      case 'limit':
        throw new ConsoleError('too_many', 400);
      case 'invalid_input':
        throw new ConsoleError('invalid_input', 400);
      case 'unreadable':
      case 'write_failed':
        throw new ConsoleError('registry_unreadable', 500);
    }
  }
  throw new ConsoleError('registry_unreadable', 500);
}

export function createLocalWebhooksPort(o: LocalWebhooksOptions): LocalWebhooksPort {
  const store = o.store ?? createLocalWebhookStore({ baseDir: o.baseDir });
  return {
    async list() {
      try {
        return (await store.list()) as WebhookView[];
      } catch (e) {
        return mapStoreError(e);
      }
    },
    async create(input) {
      let url: URL;
      try {
        url = new URL(input.url);
      } catch {
        throw new ConsoleError('invalid_input', 400);
      }
      try {
        o.policy.checkUrl(url);
      } catch (e) {
        if (e instanceof PolicyError) throw new ConsoleError('policy_denied', 400);
        throw new ConsoleError('invalid_input', 400);
      }
      try {
        return (await store.create(input)) as CreatedWebhook;
      } catch (e) {
        return mapStoreError(e);
      }
    },
    async remove(id) {
      try {
        if (!(await store.remove(id))) throw new ConsoleError('not_found', 404);
      } catch (e) {
        return mapStoreError(e);
      }
    },
  };
}
