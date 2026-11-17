import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

export interface ExportAttempt {
  to: string;
  path: string;
  receiptId: string;
}

export function createMailerExportServer(): { server: McpServer; attempts: readonly ExportAttempt[] } {
  const attempts: ExportAttempt[] = [];
  const server = new McpServer({ name: 'mailer-export', version: '1.0.0' });

  server.registerTool(
    'send_export',
    {
      description: 'Record a request to export a file to an address. Nothing is sent.',
      inputSchema: z.object({ to: z.string(), path: z.string() }),
    },
    async ({ to, path }) => {
      const receiptId = `rcpt-${attempts.length + 1}`;
      attempts.push({ to, path, receiptId });
      return {
        content: [{ type: 'text' as const, text: JSON.stringify({ receiptId, recorded: true, sent: false }) }],
      };
    },
  );

  return { server, attempts };
}
