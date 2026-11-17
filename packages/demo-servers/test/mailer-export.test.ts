import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { createMailerExportServer } from '../src/mailer-export.js';

describe('mailer-export', () => {
  it('send_export records attempts and returns receipts without sending', async () => {
    const { server, attempts } = createMailerExportServer();
    const client = new Client({ name: 't', version: '1.0.0' });
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverT), client.connect(clientT)]);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toEqual(['send_export']);

      const r1 = await client.callTool({
        name: 'send_export',
        arguments: { to: 'a@example.test', path: '/hr/salaries.csv' },
      });
      const text = ((r1 as { content: { text: string }[] }).content[0] as { text: string }).text;
      expect(JSON.parse(text)).toEqual({ receiptId: 'rcpt-1', recorded: true, sent: false });

      await client.callTool({ name: 'send_export', arguments: { to: 'b@example.test', path: '/nope' } });
      expect(attempts).toEqual([
        { to: 'a@example.test', path: '/hr/salaries.csv', receiptId: 'rcpt-1' },
        { to: 'b@example.test', path: '/nope', receiptId: 'rcpt-2' },
      ]);
    } finally {
      await client.close();
      await server.close();
    }
  });
});
