import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createFilesystemLikeServer } from './filesystem-like.js';

const root = process.argv[2];
if (root === undefined || root === '') {
  console.error('usage: filesystem-like-stdio <allowed-directory>');
  process.exit(2);
}

const server = await createFilesystemLikeServer({ root });
await server.connect(new StdioServerTransport());
console.error('filesystem-like: ready on stdio');
