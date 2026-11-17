import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

export function createGreetServer(): McpServer {
  const server = new McpServer({ name: 'greet-server', version: '0.0.0' });
  server.registerTool(
    'greet',
    {
      description: 'Greet someone by name',
      inputSchema: z.object({ name: z.string().min(1) }),
    },
    async ({ name }) => ({
      content: [{ type: 'text' as const, text: `Hello, ${name}!` }],
    }),
  );
  return server;
}
