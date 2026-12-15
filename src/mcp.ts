import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ops } from './ops.ts';
import type { Client } from './client.ts';
import { VERSION } from './version.ts';

export function buildMcp(client: Client): McpServer {
  const server = new McpServer({ name: 'hqvm', version: VERSION }, {
    instructions: 'hqvm manages QEMU virtual machines on ' + client.where + '. Typical loop: iso_catalog or iso_list, create (with iso and start: true), screenshot to see the screen, type_text / send_keys to drive an installer, snapshot_create before risky steps. remove deletes a VM and its disk for good: confirm with the user first.',
  });
  for (const [name, o] of Object.entries(ops)) {
    server.registerTool(name, { description: o.description, inputSchema: o.schema.shape, annotations: { readOnlyHint: !o.write, destructiveHint: name === 'remove' || name === 'kill' || name.endsWith('_delete') || name === 'iso_remove' || name === 'snapshot_restore' } }, async (args: any) => {
      try {
        const r: any = await client.call(name, args);
        if (name === 'screenshot') return { content: [{ type: 'image' as const, data: r.base64, mimeType: r.mime }] };
        return { content: [{ type: 'text' as const, text: JSON.stringify(r, null, 2) }] };
      } catch (e: any) {
        return { isError: true, content: [{ type: 'text' as const, text: e.message || String(e) }] };
      }
    });
  }
  return server;
}

export async function runStdioMcp(client: Client) {
  await buildMcp(client).connect(new StdioServerTransport());
}
