import { randomUUID } from "node:crypto";

import type { Message, ThinkingLevel } from "@earendil-works/pi-ai";
import {
  createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager,
  type AgentSession, type ExtensionFactory, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";

import { toolOutput } from "./activities.ts";
import type { DayTurn } from "./day-turn.ts";
import type { OpenSession } from "./pi.ts";
import { guardToolLoops } from "./tool-loop.ts";
import { loopSends } from "./tools.ts";
import type { Turn } from "./turn.ts";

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

// Pi resolves nested calls against the issuing session's last assistant message.
// In before_agent_start the main session may have none.
async function openLoop(main: AgentSession, agentDir: string, request: DayLoopRequest, hooks: ExtensionFactory) {
  const { modelRuntime } = main;
  const model = modelRuntime.getPhysicalModel(request.model.provider, request.model.id);
  if (!model || !modelRuntime.hasConfiguredAuth(model.provider)) throw new Error("Unavailable model");
  const active = main.getActiveToolNames();
  const names = new Set([...active, ...main.getCallableToolNames()]);
  const customTools = [...names].map(name => main.getToolDefinition(name)!);
  for (const tool of request.tools ?? []) {
    if (main.getToolDefinition(tool.name) || names.has(tool.name)) throw new Error("Duplicate tool");
    names.add(tool.name);
    active.push(tool.name);
    customTools.push({ ...tool, exposure: "model-only" });
  }
  const cwd = main.sessionManager.getCwd();
  const sessionManager = SessionManager.inMemory(cwd);
  for (const message of request.messages ?? []) sessionManager.appendMessage(message);
  const settingsManager = SettingsManager.inMemory({
    ...main.settingsManager.getSettings(), packages: [], compaction: { enabled: false }, retry: { enabled: false }, cacheWarming: "off",
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd, agentDir, settingsManager, noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
    extensionFactories: [hooks], systemPrompt: request.systemPrompt, appendSystemPrompt: [],
  });
  await resourceLoader.reload();
  if (resourceLoader.getExtensions().errors.length) throw new Error("Could not install tool hooks");
  const { session } = await createAgentSession({
    cwd, agentDir, settingsManager, sessionManager, resourceLoader, modelRuntime, model,
    thinkingLevel: request.thinkingLevel ?? "off", noTools: "builtin", customTools,
  });
  session.setActiveToolsByName(active);
  session.agent.toolExecution = "sequential";
  return session;
}

interface Scope {
  opened: OpenSession;
  day: DayTurn;
  turn: Turn;
  stop: AbortSignal;
  sleeping(): boolean;
  agentDir: string;
}

/** Available only while prompting the daytime session, including its answer reminder. */
export function offerDayLoop(scope: Scope): () => void {
  const { opened, day, stop } = scope;
  const lifetime = new AbortController();
  let busy = false;
  const run: RunDayLoop = async (request) => {
    const result: DayLoopResult = { end: "error", messages: request.messages ?? [], calls: [] };
    const signal = AbortSignal.any([stop, lifetime.signal, ...(request.signal ? [request.signal] : [])]);
    if (signal.aborted) return { ...result, end: "aborted" };
    if (busy) return { ...result, end: "busy" };
    if (scope.sleeping()) return { ...result, end: "sleep" };
    if (day.deferring || day.additional.reason) return { ...result, end: "limit" };
    if (day.interrupted) return { ...result, end: "steered" };
    busy = true;
    try {
      await runLoop(scope, request, signal, result);
    } catch {
      result.end = signal.aborted ? "aborted" : "error";
    } finally {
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
  { opened, day, turn, agentDir }: Scope, request: DayLoopRequest, signal: AbortSignal, result: DayLoopResult,
) {
  const main = opened.session;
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
      if (signal.aborted || day.interrupted) return;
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
      const interrupted = { block: true, reason: "Not executed: interrupted." };
      if (signal.aborted || day.interrupted) return interrupted;
      if (extras.has(event.toolName)) return;
      const tools = event.parentToolCallId ? main.getCallableToolNames() : main.getActiveToolNames();
      if (!tools.includes(event.toolName)) return { block: true, reason: "Not executed: tool no longer available." };
      const decision = await main.extensionRunner.emitToolCall(event);
      return signal.aborted || day.interrupted ? interrupted : decision;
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
  const session = await openLoop(main, agentDir, request, hooks);
  guardToolLoops(session, new Set(), () => signal.aborted ? undefined : day.additional);
  session.subscribe(event => {
    if (signal.aborted && event.type === "agent_start") void session.abort();
    if (!day.interrupted) return;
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
        if (signal.aborted || day.interrupted) return;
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
    else if (day.interrupted) result.end = "steered";
    else if (last?.role === "assistant" && last.stopReason === "stop") result.end = "done";
  } finally {
    signal.removeEventListener("abort", abort);
    for (const call of pending.values()) record(call);
  }
}
