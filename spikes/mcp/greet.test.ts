import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { createGreetServer } from './greet-server.ts';

describe('greet server over an in-memory transport', () => {
  it('lists only greet and greets Ada', async () => {
    const server = createGreetServer();
    const client = new Client({ name: 'greet-client', version: '0.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);

      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(['greet']);

      const result = await client.callTool({ name: 'greet', arguments: { name: 'Ada' } });
      expect(result.content).toEqual([{ type: 'text', text: 'Hello, Ada!' }]);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
