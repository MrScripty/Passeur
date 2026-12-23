import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import type { TestContext } from "node:test";

type Message = { type?: string; role?: string; output?: unknown; content?: unknown };
type Tool = { name?: string; function?: { name?: string }; tools?: { name: string }[] };
type Request = { tools?: Tool[]; input?: Message[]; messages?: Message[] };
/** What the model does next: run a command with a tool, or finish. */
type Step = Readonly<{ id: string; tool?: string; input?: object; namespace?: string | undefined }>;

const FINAL = "All done.";
const isObject = (value: unknown): value is Message => typeof value === "object" && value !== null;
const parts = (message: Message) => (Array.isArray(message.content) ? message.content.filter(isObject) : []);

/** Each protocol: how to find the results of earlier commands in a request, and how to send a step. */
const protocols = {
  responses: {
    path: "/responses",
    results(request: Request): unknown[] {
      const input = request.input ?? [];
      const turn = input.findLastIndex((m) => !m.type || (m.type === "message" && m.role === "user"));
      return input
        .slice(turn + 1)
        .filter((m) => m.type === "function_call_output")
        .map((m) => m.output);
    },
    send(response: ServerResponse, { id, tool, input, namespace }: Step) {
      const item = tool
        ? {
            type: "function_call",
            id: `fc_${id}`,
            call_id: `call_${id}`,
            name: tool,
            ...(namespace ? { namespace } : {}),
            arguments: JSON.stringify(input),
            status: "completed",
          }
        : {
            type: "message",
            id: `msg_${id}`,
            role: "assistant",
            status: "completed",
            content: [{ type: "output_text", text: FINAL, annotations: [] }],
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
      for (const [type, data] of events) sendEvent(response, type, { sequence_number: 0, ...data });
    },
  },
  messages: {
    path: "/messages",
    results(request: Request): unknown[] {
      const messages = request.messages ?? [];
      const isResult = (m: Message) => parts(m).some((p) => p.type === "tool_result");
      const turn = messages.findLastIndex((m) => m.role === "user" && !isResult(m));
      return messages
        .slice(turn + 1)
        .flatMap(parts)
        .filter((p) => p.type === "tool_result")
        .map((p) => p.content);
    },
    send(response: ServerResponse, { id, tool, input }: Step) {
      const usage = { input_tokens: 1, output_tokens: 1 };
      const message = { id, type: "message", role: "assistant", model: "fake-model", content: [], usage };
      const block = tool ? { type: "tool_use", id: `toolu_${id}`, name: tool, input: {} } : textBlock("");
      const delta = tool
        ? { type: "input_json_delta", partial_json: JSON.stringify(input) }
        : { type: "text_delta", text: FINAL };
      sendEvent(response, "message_start", { message });
      sendEvent(response, "content_block_start", { index: 0, content_block: block });
      sendEvent(response, "content_block_delta", { index: 0, delta });
      sendEvent(response, "content_block_stop", { index: 0 });
      const stop_reason = tool ? "tool_use" : "end_turn";
      sendEvent(response, "message_delta", { delta: { stop_reason }, usage: { output_tokens: 1 } });
      sendEvent(response, "message_stop", {});
    },
  },
  chat: {
    path: "/chat/completions",
    results(request: Request): unknown[] {
      const messages = request.messages ?? [];
      const turn = messages.findLastIndex((m) => m.role === "user");
      return messages
        .slice(turn + 1)
        .filter((m) => m.role === "tool")
        .map((m) => m.content);
    },
    send(response: ServerResponse, { id, tool, input }: Step) {
      const call = { name: tool, arguments: JSON.stringify(input) };
      const delta = tool
        ? {
            role: "assistant",
            tool_calls: [{ index: 0, id: `call_${id}`, type: "function", function: call }],
          }
        : { role: "assistant", content: FINAL };
      const chunk = (delta: object, finish_reason: string | null) => {
        const choices = [{ index: 0, delta, finish_reason }];
        const body = { id, object: "chat.completion.chunk", model: "fake-model", choices };
        response.write(`data: ${JSON.stringify(body)}\n\n`);
      };
      chunk(delta, null);
      chunk({}, tool ? "tool_calls" : "stop");
      response.write("data: [DONE]\n\n");
    },
  },
};

const textBlock = (text: string) => ({ type: "text", text });
const sendEvent = (response: ServerResponse, type: string, data: object) =>
  response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);

/** The tool that runs a command, or writes a file for `WRITE <path>`, whatever the agent calls it. */
function shellTool(tools: Tool[], command: string | undefined): Omit<Step, "id"> | undefined {
  const names = tools.map((tool) => tool.name ?? tool.function?.name);
  const path = command?.match(/^WRITE (.*)/)?.[1];
  if (path) {
    // A tool the agent does not offer is asked for anyway, as a confused model might.
    const tool = names.find((name) => name === "Write") ?? "write";
    const input = tool === "Write" ? { file_path: path } : { path };
    return { tool, input: { ...input, content: "written\n" } };
  }
  const group = tools.find((tool) => tool.tools?.some((inner) => inner.name === "bash"));
  if (group) return { tool: "bash", namespace: group.name, input: { command, description: "test" } };
  if (names.includes("exec_command")) return { tool: "exec_command", input: { cmd: command } };
  const tool = names.find((name) => name === "Bash" || name === "shell");
  return tool ? { tool, input: { command, description: "test" } } : undefined;
}

/**
 * A model on localhost that every agent program accepts, so their real behaviour can be tested without an
 * account. It asks for each command in turn, then ends with a message.
 */
export async function fakeModel(t: TestContext, commands: string[]) {
  const model = {
    commands,
    outputs: [] as string[],
    inputs: "",
    /** Answer every request with an error that is not worth retrying. */
    refuse: false,
    headers: {} as NodeJS.Dict<string | string[]>,
    /** Answers to GET requests. */
    models: { object: "list", data: [{ id: "fake-model", object: "model" }] } as object,
    origin: "",
    baseUrl: "",
  };
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const path = request.url?.split("?")[0] ?? "";
      const protocol = Object.values(protocols).find((p) => path.endsWith(p.path));
      if (!protocol) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(request.method === "GET" ? model.models : { input_tokens: 1 }));
        return;
      }
      if (model.refuse) {
        response.writeHead(400, { "content-type": "application/json" });
        const error = { type: "invalid_request_error", message: "REFUSED BY MODEL" };
        response.end(JSON.stringify({ type: "error", error }));
        return;
      }
      const parsed = JSON.parse(body) as Request;
      const results = protocol.results(parsed);
      const command = model.commands[results.length];
      const shell = shellTool(parsed.tools ?? [], command);
      // Agents also run small side requests that have no shell; they only get the final message.
      if (shell) {
        model.outputs = results.map((result) => JSON.stringify(result));
        model.inputs = body;
        model.headers = request.headers;
      }
      response.writeHead(200, { "content-type": "text/event-stream" });
      protocol.send(response, { id: `${Date.now()}_${results.length}`, ...(command ? shell : {}) });
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.closeAllConnections());
  t.after(() => server.close());
  model.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  model.baseUrl = `${model.origin}/v1`;
  return model;
}
