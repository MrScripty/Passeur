import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));

/** A real MCP client connected to a real server process. */
export async function connect(cwd: string, command: string[] = [process.execPath, "--no-warnings", CLI]) {
  const client = new Client({ name: "test", version: "1" });
  const [program = "", ...args] = command;
  const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => !!e[1]));
  await client.connect(new StdioClientTransport({ command: program, args: [...args, "mcp"], cwd, env }));
  async function call(name: string, input: Record<string, unknown> = {}) {
    const reply = await client.callTool({ name, arguments: input });
    const [content] = reply.content as { text: string }[];
    if (reply.isError) throw new Error(content?.text);
    // biome-ignore lint/suspicious/noExplicitAny: tests assert on the parts they use
    return JSON.parse(content?.text ?? "") as any;
  }
  return { client, call };
}
