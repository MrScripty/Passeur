import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

type Input = { type?: string; output?: unknown; content?: unknown };

/**
 * A model on localhost that both agent CLIs accept, so their real behaviour can be tested without an
 * account. It asks for each command in turn, then ends with a message.
 */
export async function fakeModel(t: TestContext, commands: string[]) {
  const model = { commands, outputs: [] as string[], inputs: "", baseUrl: "" };
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      if (request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ object: "list", data: [{ id: "fake-model", object: "model" }] }));
        return;
      }
      const { tools = [], input = [] } = JSON.parse(body) as {
        tools?: { name?: string; tools?: { name: string }[] }[];
        input?: Input[];
      };
      const group = tools.find((tool) => tool.tools?.some((inner) => inner.name === "bash"));
      const shell = group ? "bash" : tools.find((tool) => tool.name === "exec_command")?.name;
      const lastUser = input.findLastIndex((item) => !item.type || (item.type === "message" && isUser(item)));
      const outputs = input.slice(lastUser + 1).filter((item) => item.type === "function_call_output");
      // Muse also runs small side agents that have no shell; they only get the final message.
      if (shell) {
        model.outputs = outputs.map((item) => JSON.stringify(item.output));
        model.inputs = body;
      }
      const command = shell ? model.commands[outputs.length] : undefined;
      const id = `${Date.now()}_${outputs.length}`;
      const argument = group ? { command, description: "test" } : { cmd: command };
      const item = command
        ? {
            type: "function_call",
            id: `fc_${id}`,
            call_id: `call_${id}`,
            name: shell,
            ...(group ? { namespace: group.name } : {}),
            arguments: JSON.stringify(argument),
            status: "completed",
          }
        : {
            type: "message",
            id: `msg_${id}`,
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: "All done.", annotations: [] }],
          };
      const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2 };
      const events: [string, object][] = [
        ["response.created", { response: { id, object: "response", status: "in_progress", output: [] } }],
        ["response.output_item.added", { output_index: 0, item }],
        ["response.output_item.done", { output_index: 0, item }],
        [
          "response.completed",
          { response: { id, object: "response", status: "completed", output: [item], usage } },
        ],
      ];
      response.writeHead(200, { "content-type": "text/event-stream" });
      for (const [type, data] of events) {
        response.write(`event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: 0, ...data })}\n\n`);
      }
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.closeAllConnections());
  t.after(() => server.close());
  model.baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  return model;
}

const isUser = (item: Input) => (item as { role?: string }).role === "user";
