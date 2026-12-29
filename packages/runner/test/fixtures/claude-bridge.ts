import { type AssistantMessage, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";

export const bridge = (ids: string[]): ExtensionFactory => (pi) => {
  pi.on("session_start", () => {
    pi.registerProvider("claude-bridge", {
      baseUrl: "https://example.com",
      api: "claude-bridge",
      apiKey: "unused",
      models: ids.map((id) => ({
        id, name: id, reasoning: false, input: ["text"], contextWindow: 200_000, maxTokens: 4096,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      })),
      streamSimple(model, context, options) {
        const input = JSON.stringify(context.messages.at(-1)?.content);
        const error = input?.includes("simulate-429")
          ? "Claude quota exceeded — rate limit: API Error: 429 temporary private-response"
          : input?.includes("simulate-401")
            ? "Failed to authenticate. API Error: 401 private-response"
            : input?.includes("simulate-plan-window")
              ? "Claude quota exceeded — rate limit (five_hour) — resets 6:30:00 PM: private-response"
              : undefined;
        const tools = new Set<string>();
        for (const event of context.messages) {
          if (event.role !== "system") continue;
          for (const tool of event.toolsAdded ?? []) tools.add(tool.name);
          for (const tool of event.toolsRemoved ?? []) tools.delete(tool.name);
        }
        const text = `${model.id}: ${[...tools].sort().join(" ")}`;
        const message: AssistantMessage = {
          role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(),
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
          content: [{ type: "text", text: error ?? text }],
          stopReason: error ? "error" : "stop",
          ...(error ? { errorMessage: error } : {}),
        };
        const stream = createAssistantMessageEventStream();
        if (input?.includes("simulate-limit")) {
          const headers = {
            "anthropic-ratelimit-unified-5h-utilization": "1.2",
            "anthropic-ratelimit-unified-5h-reset": String(Math.floor(Date.now() / 1000) + 3600),
            "unrelated": "private-response",
          };
          void Promise.resolve(options?.onResponse?.({ status: 200, headers }, model)).then(() => {
            stream.push({ type: "done", reason: "stop", message });
          });
        } else if (input?.includes("simulate-repeated-replies")) {
          message.stopReason = "toolUse";
          message.content = Array.from({ length: 4 }, (_, i) => ({
            type: "toolCall", id: `reply-${i}`, name: "reply", arguments: { text: "hello" },
          }));
          stream.push({ type: "done", reason: "toolUse", message });
        } else if (error) {
          stream.push({ type: "error", reason: "error", error: message });
        } else {
          stream.push({ type: "start", partial: message });
          stream.push({ type: "text_end", contentIndex: 0, content: text, partial: message });
          stream.push({ type: "done", reason: "stop", message });
        }
        return stream;
      },
    });
  });
};

export default bridge([
  "claude-fable-5-2", "claude-haiku-5-6", "claude-mythos-5-6",
  "claude-opus-5-6", "claude-opus-5-5", "claude-opus-5-7-20261201",
  "claude-sonnet-5-5", "claude-sonnet-5-6", "claude-sonnet-latest",
]);
