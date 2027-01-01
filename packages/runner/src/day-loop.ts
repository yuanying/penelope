import { randomUUID } from "node:crypto";

import type { Message, ThinkingLevel } from "@earendil-works/pi-ai";
import {
  createAgentSession, createCodemodeExtension, DefaultResourceLoader, SessionManager, SettingsManager,
  type ExtensionFactory, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { toolOutput } from "./activities.ts";
import { CLAUDE_BRIDGE_PROVIDER } from "./claude-bridge.ts";
import type { DayTurn } from "./day-turn.ts";
import type { OpenSession } from "./pi.ts";
import { guardToolLoops } from "./tool-loop.ts";
import { loopSends } from "./tools.ts";
import type { Turn } from "./turn.ts";
import { DAY_LOOP_TOOL } from "./usage-sample.ts";

type History = Exclude<Message, { role: "system" }>[];

export interface DayLoopRequest {
  model: { provider: string; id: string };
  thinkingLevel?: ThinkingLevel;
  systemPrompt: string;
  input: string;
  messages?: History;
  tools?: ToolDefinition[];
  signal?: AbortSignal;
}

interface Call {
  id: string;
  parentId?: string;
  name: string;
  args: unknown;
  state: "ok" | "error" | "unknown";
  output: string;
}

export interface DayLoopResult {
  end: "done" | "error" | "limit" | "aborted" | "steered" | "sleep" | "busy";
  messages: History;
  calls: Call[];
}

export type RunDayLoop = (request: DayLoopRequest) => Promise<DayLoopResult>;

class SetupError extends Error {}

// Pi resolves nested calls against the issuing session's last assistant message.
// In before_agent_start the main session may have none.
async function openLoop({ opened, agentDir }: Scope, request: DayLoopRequest, hooks: ExtensionFactory, signal: AbortSignal) {
  const main = opened.session;
  const { modelRuntime } = main;
  const model = modelRuntime.getPhysicalModel(request.model.provider, request.model.id);
  if (!model || !modelRuntime.hasConfiguredAuth(model.provider) ||
      (model.provider === CLAUDE_BRIDGE_PROVIDER && !opened.bridgeReady())) {
    throw new SetupError("Unavailable model");
  }
  const pending = opened.getPendingNamespaces();
  const mainTools = () => new Set([...main.getActiveToolNames(), ...main.getCallableToolNames()]);
  const names = mainTools();
  // codemode binds store() to the registering extension and load() to the executing session.
  const customTools = [...names].filter(name => name !== "codemode").map(name => main.getToolDefinition(name)!);
  for (const tool of request.tools ?? []) {
    if (main.getToolDefinition(tool.name) || names.has(tool.name)) throw new SetupError("Duplicate tool");
    names.add(tool.name);
    customTools.push({ ...tool, exposure: "model-only" });
  }
  // Let Pi wait only when the script needs a connecting namespace. Reuse the
  // main connection and publish its definitions before waking the script.
  const sharePending: ExtensionFactory = pi => {
    for (const { namespace, ready } of pending) {
      pi.registerPendingNamespace(namespace, ready.then(() => {
        if (signal.aborted) return;
        for (const name of mainTools()) {
          if (name.startsWith(namespace.name + "__") && !names.has(name)) {
            pi.registerTool(main.getToolDefinition(name)!);
            names.add(name);
          }
        }
      }));
    }
  };
  const cwd = main.sessionManager.getCwd();
  const sessionManager = SessionManager.inMemory(cwd);
  for (const message of request.messages ?? []) sessionManager.appendMessage(message);
  const settings = main.settingsManager.getSettings();
  const settingsManager = SettingsManager.inMemory({
    ...settings, packages: [], compaction: { enabled: false }, retry: { ...settings.retry, enabled: false }, cacheWarming: "off",
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
    extensionFactories: [...opened.modelGuards, createCodemodeExtension({ mode: "on" }), sharePending, hooks],
    systemPrompt: request.systemPrompt, appendSystemPrompt: [],
  });
  await resourceLoader.reload();
  if (resourceLoader.getExtensions().errors.length) throw new SetupError("Could not install tool hooks");
  const { session } = await createAgentSession({
    cwd, agentDir, settingsManager, sessionManager, resourceLoader, modelRuntime, model,
    thinkingLevel: request.thinkingLevel ?? "off", noTools: "builtin", customTools,
  });
  session.setActiveToolsByName([...main.getActiveToolNames(), ...(request.tools ?? []).map(t => t.name)]);
  session.agent.toolExecution = "sequential";
  return session;
}

interface Scope {
  opened: OpenSession;
  day: DayTurn;
  turn: Turn;
  stop: AbortSignal;
  log(line: string): void;
  sleeping(): boolean;
  interrupted(): boolean;
  agentDir: string;
}

/** Available only while prompting the daytime session, including its answer reminder. */
export function offerDayLoop(scope: Scope): () => void {
  const { opened, day, stop } = scope;
  const lifetime = new AbortController();
  let busy = false;
  const run: RunDayLoop = async (request) => {
    const result: DayLoopResult = { end: "error", messages: request.messages ?? [], calls: [] };
    const finished = new AbortController();
    const signal = AbortSignal.any([stop, lifetime.signal, finished.signal, ...(request.signal ? [request.signal] : [])]);
    if (signal.aborted) return { ...result, end: "aborted" };
    if (busy) return { ...result, end: "busy" };
    if (scope.sleeping()) return { ...result, end: "sleep" };
    if (day.deferring || day.additional.reason) return { ...result, end: "limit" };
    if (scope.interrupted()) return { ...result, end: "steered" };
    busy = true;
    try {
      await runLoop(scope, request, signal, result);
    } catch (error) {
      result.end = signal.aborted ? "aborted" : "error";
      if (!signal.aborted) scope.log(`day loop: ${error instanceof SetupError ? error.message : "session failed"}`);
    } finally {
      finished.abort();
      busy = false;
    }
    return result;
  };
  const off = opened.events.on("penelope:day-loop", accept => {
    if (typeof accept === "function") accept(run);
  });
  return () => {
    off();
    lifetime.abort();
  };
}

async function runLoop(
  scope: Scope, request: DayLoopRequest, signal: AbortSignal, result: DayLoopResult,
) {
  const { opened, day, turn, interrupted } = scope;
  const main = opened.session;
  // A steer leaves the current script (including its nested calls) intact.
  const skip = (parent?: string) => signal.aborted || (!parent && interrupted());
  const extras = new Set(request.tools?.map(t => t.name));
  const pending = new Map<string, Call>();
  const unconfirmed = new Set<string>();
  function record(call: Call) {
    if (!extras.has(call.name)) turn.send({
      kind: "tool_result", turn_id: turn.id, at: new Date().toISOString(), call_id: call.id,
      is_error: call.state !== "ok", output: call.output,
    });
  }
  const hooks: ExtensionFactory = pi => {
    pi.on("before_agent_start", () => ({ systemPrompt: request.systemPrompt }));
    pi.on("tool_execution_start", event => {
      // Pi emits start/end even for the unstarted tail of an aborted batch.
      if (skip(event.parentToolCallId)) return;
      const parent = event.parentToolCallId && pending.get(event.parentToolCallId);
      const call: Call = {
        id: randomUUID(), ...(parent && { parentId: parent.id }), name: event.toolName, args: event.args,
        state: "unknown", output: "Outcome unknown. Do not retry automatically.",
      };
      result.calls.push(call);
      pending.set(event.toolCallId, call);
      if (extras.has(call.name)) return;
      day.answers.observe(event);
      turn.send({ kind: "tool_call", turn_id: turn.id, at: new Date().toISOString(), call_id: call.id, name: call.name, arguments: call.args });
      return main.extensionRunner.emit(event);
    });
    pi.on("tool_call", async event => {
      const blocked = { block: true, reason: "Not executed: interrupted." };
      if (skip(event.parentToolCallId)) return blocked;
      if (extras.has(event.toolName)) {
        // A connecting server may have registered the same name since setup.
        if (main.getToolDefinition(event.toolName)) return { block: true, reason: "Duplicate tool" };
        return;
      }
      const tools = event.parentToolCallId ? main.getCallableToolNames() : main.getActiveToolNames();
      if (!tools.includes(event.toolName)) return { block: true, reason: "Not executed: tool no longer available." };
      const decision = await main.extensionRunner.emitToolCall(event);
      return skip(event.parentToolCallId) ? blocked : decision;
    });
    pi.on("tool_execution_update", event => {
      if (!signal.aborted && !extras.has(event.toolName)) return main.extensionRunner.emit(event);
    });
    pi.on("tool_result", event => {
      if (!signal.aborted && !extras.has(event.toolName)) return main.extensionRunner.emitToolResult(event);
    });
    pi.on("tool_execution_end", event => {
      const call = pending.get(event.toolCallId);
      if (!call || signal.aborted) return;
      pending.delete(event.toolCallId);
      call.state = unconfirmed.delete(event.toolCallId) ? "unknown" : event.isError ? "error" : "ok";
      call.output = toolOutput(event.result);
      record(call);
      if (!extras.has(call.name)) return main.extensionRunner.emit(event);
    });
  };
  const session = await openLoop(scope, request, hooks, signal);
  guardToolLoops(session, new Set(), () => signal.aborted ? undefined : day.additional);
  session.subscribe(event => {
    if (signal.aborted && event.type === "agent_start") void session.abort();
    // message_end fires once for each new response, including failed and
    // cancelled ones, never for the caller's history. Pi folds nested usage
    // into the outer tool result, whose model cannot be identified.
    if (event.type === "message_end") {
      const { message } = event;
      try {
        if (message.role === "assistant") {
          main.sessionManager.appendUsage("penelope:day-loop", message.provider, message.model, message.usage);
        } else if (message.role === "toolResult" && message.usage) {
          main.sessionManager.appendUsage(DAY_LOOP_TOOL, "unknown", "unknown", message.usage);
        }
      } catch {
        scope.log("day loop: could not record usage");
      }
    }
    if (!interrupted()) return;
    if (event.type === "turn_end" || (event.type === "tool_execution_end" && !event.parentToolCallId)) void session.abort();
  });
  let cancel: () => void;
  const cancelled = new Promise<void>(resolve => { cancel = resolve; });
  const abort = () => {
    void session.abort();
    cancel();
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const prompt = async () => {
      try {
        if (skip()) return;
        await loopSends.run({ signal, unconfirmed }, () => session.prompt(request.input, { expandPromptTemplates: false }));
      } finally {
        session.dispose();
      }
    };
    await Promise.race([prompt(), cancelled]);
    if (signal.aborted) {
      result.end = "aborted";
      return;
    }
    result.messages = session.messages.filter(m => m.role === "user" || m.role === "assistant" || m.role === "toolResult");
    const last = result.messages.at(-1);
    if (day.additional.reason) result.end = "limit";
    else if (interrupted()) result.end = "steered";
    // Pi ends on the tool result itself when the batch requests termination.
    else if (last?.role === "toolResult" && !last.isError) result.end = "done";
    else if (last?.role === "assistant" && last.stopReason === "stop") result.end = "done";
  } finally {
    signal.removeEventListener("abort", abort);
    for (const call of pending.values()) record(call);
  }
}
