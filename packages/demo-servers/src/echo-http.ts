import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { McpServer, WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

export interface EchoHttpOptions {
  /** Path the MCP endpoint is served on. Default `/mcp`. */
  path?: string;
}

export interface EchoHttpHandle {
  server: McpServer;
  /** Binds 127.0.0.1 on an OS-assigned port and resolves the port and base URL of the MCP endpoint. */
  listen(): Promise<{ port: number; url: string }>;
  /** Closes the transport, the MCP server, and the HTTP server. Safe to call more than once. */
  close(): Promise<void>;
}

function toWebRequest(req: IncomingMessage, port: number): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const v of value) headers.append(name, v);
    else headers.set(name, value);
  }
  const method = req.method ?? 'GET';
  const url = `http://127.0.0.1:${port}${req.url ?? '/'}`;
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const init: RequestInit & { duplex?: 'half' } = { method, headers };
  if (hasBody) {
    init.body = new ReadableStream<Uint8Array>({
      start(controller) {
        req.on('data', (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
        req.on('end', () => controller.close());
        req.on('error', (err) => controller.error(err));
      },
    });
    init.duplex = 'half';
  }
  return new Request(url, init);
}

async function writeWebResponse(res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, name) => {
    headers[name] = value;
  });
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  res.on('close', () => {
    void reader.cancel().catch(() => undefined);
  });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  } catch {
    // client went away or the stream was cancelled
  }
  res.end();
}

/**
 * In-process HTTP MCP server for tests. One `echo` tool. Stateful Streamable HTTP with JSON
 * responses, bound to 127.0.0.1 only.
 */
export function createEchoHttpServer(options: EchoHttpOptions = {}): EchoHttpHandle {
  const path = options.path ?? '/mcp';
  const server = new McpServer({ name: 'echo-http', version: '1.0.0' });

  server.registerTool(
    'echo',
    {
      description: 'Return the given text unchanged.',
      inputSchema: z.object({ text: z.string() }),
    },
    async ({ text }) => ({ content: [{ type: 'text' as const, text }] }),
  );

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    enableJsonResponse: true,
  });

  let http: HttpServer | undefined;
  let connected = false;
  let closed = false;

  const listen = async (): Promise<{ port: number; url: string }> => {
    if (http) throw new Error('echo-http server is already listening');
    if (!connected) {
      await server.connect(transport);
      connected = true;
    }
    const httpServer = createServer((req, res) => {
      const port = (httpServer.address() as AddressInfo).port;
      const pathname = (req.url ?? '/').split('?')[0];
      if (pathname !== path) {
        res.writeHead(404).end();
        return;
      }
      transport
        .handleRequest(toWebRequest(req, port))
        .then((response) => writeWebResponse(res, response))
        .catch(() => {
          if (!res.headersSent) res.writeHead(500);
          res.end();
        });
    });
    http = httpServer;
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', () => {
        httpServer.off('error', reject);
        resolve();
      });
    });
    const port = (httpServer.address() as AddressInfo).port;
    return { port, url: `http://127.0.0.1:${port}${path}` };
  };

  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    const httpServer = http;
    if (httpServer) {
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
    await transport.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  };

  return { server, listen, close };
}
