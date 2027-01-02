// Opening Pi's sessions: hers, which persists and goes on after a restart, and
// the nightly workers', which start empty every night with file tools only.

import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  type AgentSession,
  createAgentSession,
  createCodemodeExtension,
  createEventBus,
  DefaultResourceLoader,
  type EventBus,
  isToolCallEventType,
  type ModelRuntime,
  type PendingNamespace,
  type ExtensionFactory,
  SessionManager,
  type SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { modelRef, type NightTurnStage, type TurnResult } from "@penelope/contract";

import { bridgeExtensionPath, bridgeFailure, bridgeModels, CLAUDE_BRIDGE_PROVIDER, ClaudeBridgeUnavailable, guardBridgeErrors } from "./claude-bridge.ts";
import type { Config } from "./config.ts";
import { imageLimitExtension } from "./image-limit.ts";
import { deploymentMcp } from "./mcp.ts";
import type { TurnModels } from "./model-settings.ts";
import type { DaytimeRecords, MemoryFile } from "./night-memory.ts";
import type { RecentMemory } from "./summarizer.ts";
import type { SplitAttempt } from "./memory-split.ts";
import type { MemoryRead } from "./memory-reads.ts";
import { longCommandHint } from "./prompts.ts";
import { type ExtensionNotice, type MemoryExtensionTrials, SessionExtensions } from "./extensions.ts";
import { guardToolLoops, ToolLoop } from "./tool-loop.ts";
import { errorMessage, writeAtomic } from "./util.ts";

export interface PiSetup {
  config: Config;
  modelRuntime: ModelRuntime;
  turnModels: TurnModels;
  claudeLimits?: ExtensionFactory;
  /** Pi's settings. A deployment reads them from Pi's directory. */
  settings: () => SettingsManager;
  log: (line: string) => void;
  tools: ToolDefinition[];
  /** The runner's own factories, given to Pi as they are. */
  extensions: ExtensionFactory[];
  imageLimits?: ReadonlyMap<string, number> | undefined;
  promptGuidance?: ReadonlySet<string> | undefined;
  /** Night workers use only the supplied file tools, with no skills or other resources. */
  fileOnly?: boolean;
  /** Opt in to the owner's extensions; with trials, only for her own session, also to memory extensions. */
  diskExtensions?: { trials?: MemoryExtensionTrials; log: (line: string) => void };
}

/** Which session is hers, and the last nightly event that switched it. */
export interface SessionState {
  file: string;
  nightly?: number;
  verifierMemory?: MemoryFile[];
  curatorMemory?: MemoryFile[];
  recentMemory?: RecentMemory;
  unverifiedRecords?: DaytimeRecords[];
  memoryReads?: MemoryRead[];
  lastTopicReviews?: [path: string, date: string][];
  lastBodyReads?: [path: string, date: string][];
  splitAttempts?: [path: string, attempt: SplitAttempt][];
}

const stateFile = (config: Config) => join(config.sessionDir, "current.json");

export async function readState(config: Config): Promise<SessionState | undefined> {
  try {
    const state = JSON.parse(await readFile(stateFile(config), "utf8")) as SessionState;
    await access(state.file);
    return state;
  } catch {
    return undefined;
  }
}

export async function writeState(config: Config, state: SessionState): Promise<void> {
  await writeAtomic(stateFile(config), `${JSON.stringify(state)}\n`);
}

/**
 * A new session file of hers. Pi writes the file only after the first answer,
 * so its header is written here: a restart before that still finds it.
 */
export async function newSessionFile(config: Config): Promise<string> {
  return newSessionFileIn(config.home, config.sessionDir);
}

/** A new session file in `dir`, of a session working in `cwd`. */
export async function newSessionFileIn(cwd: string, dir: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const manager = SessionManager.create(cwd, dir);
  const file = manager.getSessionFile();
  const header = manager.getHeader();
  if (!file || !header) throw new Error("Pi did not make a session file");
  await writeFile(file, `${JSON.stringify(header)}\n`, { flag: "wx", mode: 0o600 });
  return file;
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function bashTimeoutExtension(seconds: number): ExtensionFactory {
  return (pi) => {
    pi.on("tool_call", (event) => {
      if (!isToolCallEventType("bash", event)) return;
      event.input.timeout = Math.min(event.input.timeout ?? seconds, seconds);
    });
    pi.on("tool_result", (event) => {
      if (event.toolName !== "bash" || !event.isError) return;
      const last = event.content.at(-1);
      if (last?.type !== "text") return;
      const status = last.text.slice(last.text.lastIndexOf("\n") + 1);
      if (!status.startsWith(`Command timed out after ${event.input.timeout} seconds`)) return;
      const hint = longCommandHint(pi.getActiveTools().includes("job_start"));
      return { content: [...event.content, { type: "text", text: `\n${hint}` }] };
    });
  };
}

const MCP_NAME = "deployment-mcp";
const MCP_PATH = `<inline:${MCP_NAME}>`;

export interface OpenSession {
  session: AgentSession;
  events: EventBus;
  modelGuards: ExtensionFactory[];
  bridgeReady(): boolean;
  getPendingNamespaces(): PendingNamespace[];
  close(): Promise<void>;
  /** Refresh changed disk extensions and return any new diagnostics for this turn. */
  beforeTurn(): Promise<ExtensionNotice[]>;
  beginTurn(): ToolLoop;
  finishTurn(result: TurnResult): Promise<void>;
}

/**
 * A session with the given system prompt, over `sessionManager`, working in
 * `cwd` (HOME unless given). The skills are found from HOME whatever `cwd` is.
 */
export async function openSession(
  setup: Omit<PiSetup, "turnModels"> & { turnModels?: TurnModels },
  systemPrompt: string,
  sessionManager: SessionManager,
  cwd = setup.config.home,
): Promise<OpenSession> {
  const { config, modelRuntime, diskExtensions, fileOnly } = setup;
  const settingsManager = setup.settings();
  const skillPaths: string[] = [];
  async function refreshSkillPaths(): Promise<void> {
    skillPaths.length = 0;
    // Pi keeps the first skill of a name: the owner's, then her own, then the image's.
    for (const dir of [config.ownerSkillsDir, join(config.memoryDir, "skills")]) {
      if (dir && (await exists(dir))) skillPaths.push(dir);
    }
    if (config.imageSkills === undefined) {
      if (await exists(config.imageSkillsDir)) skillPaths.push(config.imageSkillsDir);
      return;
    }
    // Pi accepts individual Markdown files, so only the selected image skills are loaded.
    for (const name of new Set(config.imageSkills)) {
      if (/^[a-z0-9-]+$/.test(name)) {
        const file = join(config.imageSkillsDir, name, "SKILL.md");
        if ((await stat(file).catch(() => undefined))?.isFile()) {
          skillPaths.push(file);
          continue;
        }
      }
      setup.log(`PENELOPE_IMAGE_SKILLS: image skill ${JSON.stringify(name)} not found; skipping`);
    }
  }
  if (!fileOnly) await refreshSkillPaths();
  const disk = diskExtensions && new SessionExtensions(
    config.ownerExtensionsDir,
    resolve(config.memoryDir, "extensions"),
    diskExtensions.trials,
    diskExtensions.log,
  );
  let loaded = await disk?.prepare();
  const bridgePath = setup.turnModels && await bridgeExtensionPath(config.claudeBridge, config.agentDir, setup.log);
  const extensionPaths = [...(bridgePath ? [bridgePath] : []), ...(disk?.paths ?? [])];
  const mcp = !fileOnly && config.mcpConfigFile ? deploymentMcp(config.mcpConfigFile, setup.log) : undefined;
  let loop: ToolLoop | undefined;
  const stopExtensionInput: ExtensionFactory = (pi) => {
    pi.on("input", (event) => {
      if (event.source === "extension" && loop?.reason) return { action: "handled" };
    });
  };
  const modelGuards = [
    ...(bridgePath ? [guardBridgeErrors] : []),
    ...(bridgePath && setup.claudeLimits ? [setup.claudeLimits] : []),
    ...(setup.imageLimits?.size ? [imageLimitExtension(setup.imageLimits)] : []),
  ];
  let getPendingNamespaces: () => PendingNamespace[] = () => [];
  const events = createEventBus();
  const resourceLoader = new DefaultResourceLoader({
    eventBus: events,
    cwd: config.home,
    agentDir: config.agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: fileOnly === true,
    extensionFactories: [
      ...setup.extensions,
      ...(setup.promptGuidance?.size ? [stopExtensionInput] : []),
      ...(config.bashTimeoutSeconds ? [bashTimeoutExtension(config.bashTimeoutSeconds)] : []),
      ...modelGuards,
      pi => { getPendingNamespaces = () => pi.getPendingNamespaces(); },
      ...(fileOnly ? [] : [createCodemodeExtension({ mode: "on" })]),
      ...(mcp ? [{ name: MCP_NAME, factory: mcp }] : []),
    ],
    additionalExtensionPaths: extensionPaths,
    noContextFiles: true,
    noPromptTemplates: true,
    noThemes: true,
    additionalSkillPaths: skillPaths,
    systemPrompt,
  });
  let bridgeBindingFailed = false;
  function checkExtensions(): boolean {
    const { extensions, errors } = resourceLoader.getExtensions();
    for (const { path, error } of errors) {
      if (path === MCP_PATH) setup.log("MCP: extension failed to load");
      else if (path !== bridgePath) disk?.report("load_error", path, error);
    }
    if (!bridgePath || bridgeBindingFailed) return false;
    if (errors.some(({ path }) => path === bridgePath) || !extensions.some(({ path }) => path === bridgePath)) {
      setup.log("Claude bridge: could not load the deployment extension; check the mount and pinned versions");
      return false;
    }
    if (bridgeModels(modelRuntime.getModels(CLAUDE_BRIDGE_PROVIDER)).length) return true;
    setup.log("Claude bridge: the deployment extension did not register any eligible Opus or Sonnet model");
    return false;
  }
  await resourceLoader.reload();
  let model;
  if (config.model) {
    model = modelRuntime.getModel(config.model.provider, config.model.id);
    if (!model) throw new Error(`Pi has no model ${config.model.provider}/${config.model.id}`);
  }
  const { session } = await createAgentSession({
    cwd,
    agentDir: config.agentDir,
    modelRuntime,
    ...(model ? { model } : {}),
    ...(config.thinkingLevel ? { thinkingLevel: config.thinkingLevel } : {}),
    settingsManager,
    resourceLoader,
    sessionManager,
    ...(fileOnly
      ? { noTools: "all" as const, tools: setup.tools.map((tool) => tool.name) }
      : { tools: ["+codemode"] }),
    customTools: setup.tools,
  });
  if (disk || bridgePath || mcp) {
    await session.bindExtensions({
      onError: ({ extensionPath, event, error }) => {
        if (extensionPath === MCP_PATH) {
          setup.log("MCP: extension handler failed");
        } else if (extensionPath === bridgePath) {
          if (event === "session_start" || event === "register_provider") bridgeBindingFailed = true;
          setup.log("Claude bridge: a deployment extension handler failed; check the configuration and pinned versions");
        } else {
          disk?.report("handler_error", extensionPath, `${event}: ${error}`);
        }
      },
    });
  }
  let bridgeReady = checkExtensions();
  setup.turnModels?.remember(session, diskExtensions?.trials !== undefined, () => bridgeReady);
  if (setup.promptGuidance?.size) guardToolLoops(session, setup.promptGuidance, () => loop);
  let closing: Promise<void> | undefined;
  async function closeSession(): Promise<void> {
    try {
      // Pi sends session_shutdown on reload, but dispose() does not. Only MCP needs it on close.
      const extension = mcp && resourceLoader.getExtensions().extensions.find(({ path }) => path === MCP_PATH);
      for (const shutdown of extension?.handlers.get("session_shutdown") ?? []) {
        await shutdown({ type: "session_shutdown", reason: "quit" }, session.extensionRunner.createContext());
      }
    } catch {
      setup.log("MCP: shutdown failed");
    } finally {
      try {
        session.dispose();
      } catch {
        setup.log("Pi: session disposal failed");
      }
    }
  }
  return {
    session,
    events,
    modelGuards,
    bridgeReady: () => bridgeReady,
    getPendingNamespaces: () => getPendingNamespaces(),
    close: () => closing ??= closeSession(),
    async beforeTurn() {
      if (!disk) return [];
      const key = await disk.prepare();
      if (key !== loaded) {
        // The loader retains the paths arrays and resolves them again on reload.
        loaded = undefined;
        extensionPaths.splice(bridgePath ? 1 : 0, extensionPaths.length, ...disk.paths);
        try {
          await refreshSkillPaths();
          await session.waitForIdle();
          bridgeBindingFailed = false;
          await session.reload();
          bridgeReady = checkExtensions();
          loaded = key;
        } catch (error) {
          bridgeReady = false;
          throw error;
        }
      }
      return disk.takeNotes();
    },
    beginTurn() {
      loop = new ToolLoop(setup.diskExtensions?.log ?? setup.log);
      return loop;
    },
    async finishTurn(result) {
      loop = undefined;
      await disk?.finish(result);
    },
  };
}

type Message = AgentSession["messages"][number];
export type Assistant = Extract<Message, { role: "assistant" }>;

export function modelError(message: Assistant, fallback = "The provider did not give a reason."): string {
  return message.provider === CLAUDE_BRIDGE_PROVIDER
    ? bridgeFailure(modelRef({ provider: message.provider, id: message.model }), message.errorMessage)
    : message.errorMessage ?? fallback;
}

export function requestError(model: AgentSession["model"], error: unknown): string {
  if (error instanceof ClaudeBridgeUnavailable) return error.message;
  return model?.provider === CLAUDE_BRIDGE_PROVIDER ? bridgeFailure(modelRef(model), errorMessage(error)) : errorMessage(error);
}

/** The last answer of the model in the session. */
export function lastAssistant(messages: readonly Message[]): Assistant | undefined {
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.role === "assistant") return messages[i] as Assistant;
  return undefined;
}

export function openFile(config: Config, file: string): SessionManager {
  return SessionManager.open(file, config.sessionDir, config.home);
}

/** The nightly workers' transcripts are kept beside hers. */
export function nightManager(config: Config, role: Exclude<NightTurnStage, "reflection">): SessionManager {
  return SessionManager.create(config.memoryDir, join(config.sessionDir, role));
}
