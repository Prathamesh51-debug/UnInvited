import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { createMailerExportServer } from './mailer-export.js';

const { server } = createMailerExportServer();
await server.connect(new StdioServerTransport());
console.error('mailer-export: ready on stdio');
