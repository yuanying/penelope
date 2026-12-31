// The backend put together: one SQLite file, /sources and /memory, and the HTTP servers (docs/pod.md).
import { mkdirSync } from "node:fs";
import type http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

import { GatedAssertion, TokenReview, type SenderCheck } from "@penelope/service-account-auth";

import { a2aHandler } from "./a2a/endpoint.ts";
import { Inbox } from "./a2a/inbox.ts";
import { Senders } from "./a2a/senders.ts";
import { AccessRequests } from "./access.ts";
import { SubAgents } from "./agents.ts";
import { Assets } from "./assets.ts";
import { AgentAvatar, seedAvatar } from "./avatar.ts";
import { batchTiming } from "./batch.ts";
import type { Config, SenderSettings } from "./config.ts";
import { consoleHandler } from "./console-api.ts";
import { ConsoleStream } from "./console-stream.ts";
import { Conversation } from "./conversation.ts";
import { openDatabase } from "./db.ts";
import { Drawer } from "./drawer.ts";
import { Heartbeat } from "./heartbeat.ts";
import { close, listenTcp, listenUnix } from "./http.ts";
import { intakeHandler } from "./intake.ts";
import { type GitHubEndpoints, GitHubLogin } from "./login/github.ts";
import { LoginSessions } from "./login/sessions.ts";
import { MemoryView } from "./memory-view.ts";
import { Memory } from "./memory.ts";
import { metricsHandler } from "./metrics.ts";
import { ModelSettings } from "./model-settings.ts";
import { PluginNotes } from "./plugin-notes.ts";
import { Queue } from "./queue.ts";
import { ActivityRecord } from "./record.ts";
import { sandboxHandler } from "./sandbox-api.ts";
import { Scheduler, Schedules } from "./schedules.ts";
import { Sleep } from "./sleep.ts";
import { Sleepiness } from "./sleepiness.ts";
import { Sources } from "./sources.ts";
import { uiHandler } from "./ui-api.ts";
import { Usage } from "./usage.ts";
import { Wardrobe } from "./wardrobe.ts";
import { wardrobeGiftsHandler } from "./wardrobe-gifts.ts";
import { WardrobeStore } from "./wardrobe-store.ts";
import { webHandler } from "./web.ts";

export type Backend = { port: number; metricsPort: number | undefined; close: () => Promise<void> };

export async function startBackend(
  config: Config,
  {
    log = console.error,
    now = Date.now,
    githubEndpoints,
  }: { log?: (line: string) => void; now?: () => number; githubEndpoints?: GitHubEndpoints } = {},
): Promise<Backend> {
  for (const dir of [path.dirname(config.databasePath), config.assetsDir, config.sourcesDir, config.memoryDir, path.dirname(config.intakeSocket), path.dirname(config.sandboxSocket)]) {
    mkdirSync(dir, { recursive: true });
  }
  const batch = batchTiming(config);
  const memory = new Memory(config.memoryDir, config.gitAuthor);
  await memory.recoverOwnerSave().catch(() => log("memory: could not finish an owner save"));
  const avatar = new AgentAvatar(await seedAvatar(config.avatar, config.memoryDir, memory, log), config.avatar.name, log);
  // What she changed in her avatar is shown once it is committed, at the end of the turn.
  memory.afterCommit(() => avatar.reload());
  const agent = avatar.settings();
  const db = openDatabase(config.databasePath);
  const wardrobe = new Wardrobe(memory, config.memoryDir, new WardrobeStore(db, config.assetsDir, now, log), config.avatar.from, log);
  await wardrobe.start();
  const memoryView = new MemoryView(config.memoryDir, db, { ...config.memoryView, now, timeZone: config.timeZone, backendEmail: config.gitAuthor.email });
  const warmMemory = () => { void memoryView.warmLastChanges().catch(() => log("memory: last changes could not be prepared")); };
  memory.afterCommit(warmMemory);
  const modelSettings = new ModelSettings(db, now);
  const usage = new Usage(db, now, config.timeZone);
  const sleepiness = new Sleepiness(db, now, config.timeZone, () => wardrobe.status());
  const drawer = new Drawer(config.assetsDir, wardrobe, () => sleepiness.moodFace(), now);
  const wardrobePorts = { wardrobe, drawer };
  const queue = new Queue(db, new Sources(config.sourcesDir, config.timeZone), {
    now,
    inline: config.inline,
    builtinDelivery: config.builtinDelivery,
    batch,
    timeZone: config.timeZone,
    redeliverMs: config.redeliverMs,
  });
  const assets = new Assets(config.assetsDir);
  const conversation = new Conversation(db);
  const agents = new SubAgents(db, { now });
  const schedules = new Schedules(db, { now, timeZone: config.timeZone });
  const scheduler = new Scheduler(schedules, queue, { now, log });
  const record = new ActivityRecord(db, {
    now,
    timeZone: config.timeZone,
    sleepReportTimeoutMs: config.sleep.reportTimeoutMs,
    ...(config.github === undefined ? {} : { owner: config.github.ownerId }),
    log,
  });
  const sessions = new LoginSessions(db, { now });
  const inbox = new Inbox(db, queue, { assets, now, limits: config.a2a?.limits ?? { deadlineMs: 24 * 3_600_000, maxOpenTasks: 3 } });
  const pluginNotes = new PluginNotes();
  const heartbeat = new Heartbeat(queue, conversation, { now, random: Math.random, timing: config.heartbeat, inbox, record, sleepiness, pluginNotes, log });
  const readStatus = () => sleepiness.status();
  const listAgents = () => agents.list(conversation);
  const access: AccessRequests | undefined = config.accessAgent ? new AccessRequests(db, queue, {
    agent: config.accessAgent, now, log, changed: () => stream?.approvalsChanged(),
  }) : undefined;
  const stream = config.consoleSocket ? new ConsoleStream({ db, record, access, name: () => avatar.settings().name, status: readStatus, agents: listAgents }) : undefined;
  wardrobe.onChange(() => {
    drawer.changed();
    stream?.statusChanged();
  });
  const sleep = new Sleep(db, queue, sleepiness, {
    changed: () => stream?.statusChanged(),
    now, timeZone: config.timeZone, limits: config.sleep, notes: (at, since) => heartbeat.notes(at, since), log,
  });
  const login = new GitHubLogin({ settings: config.github, ...(githubEndpoints ? { endpoints: githubEndpoints } : {}), sessions, now, log });
  // A start that fails part way closes what it had opened, and the database.
  const opened: http.Server[] = [];
  const opening = async (listening: Promise<http.Server>): Promise<http.Server> => {
    const server = await listening;
    opened.push(server);
    return server;
  };
  let ui: http.Server;
  let metricsPort: number | undefined;
  const stopAccess = access?.start();
  try {
    if (config.metricsListen) usage.startTotals();
    const { a2a, wardrobeGifts } = config;
    const checks = senderChecks(a2a ?? wardrobeGifts, now, log);
    await opening(listenUnix(intakeHandler(queue, {
      log, plugins: {
        now, notes: pluginNotes, wardrobe, access,
        readStatus: (snapshot) => ({ ...sleepiness.status(now(), snapshot), activity: conversation.activityOfMain() }),
        sleepByOwner: (request) => sleep.requestByOwner(request),
        wakeByOwner: (wakeMs) => sleep.wakeByOwner(wakeMs),
        setPaused: (paused) => {
          // A deadline that passed while paused must not produce an event on resume.
          if (!paused && queue.pause.paused_ms !== null) access?.expire();
          sleep.setPaused(paused, schedules);
        },
      },
    }), config.intakeSocket, log));
    if (config.consoleSocket && stream) {
      mkdirSync(path.dirname(config.consoleSocket), { recursive: true });
      await opening(listenUnix(consoleHandler(stream, queue, sleep, modelSettings, readStatus, now, access), config.consoleSocket, log, 0o600));
    }
    await opening(
      listenUnix(
        sandboxHandler({ access, consoleStream: stream, token: config.sandboxToken, queue, conversation, agents, schedules, memory, memoryView, inbox, record, usage, modelSettings, sleepiness, sleep, now, log, wardrobePorts }),
        config.sandboxSocket,
        log,
      ),
    );
    ui = await opening(
      listenTcp(
        uiHandler({
          record,
          usage,
          memory,
          memoryView,
          login,
          sessions,
          modelSettings,
          wardrobePorts,
          schedules,
          sleep,
          readStatus,
          listAgents,
          ownerId: config.github?.ownerId,
          publicUrl: config.publicUrl,
          conversationUrl: config.conversationUrl,
          agent: () => avatar.settings(),
          web: webHandler({ dir: config.webDir, agent: () => avatar.settings() }),
          ...(a2a && { a2a: a2aHandler({
            inbox, checks, senders: new Senders(a2a.senders),
            card: { name: agent.name, description: a2a.description, url: a2a.url }, log,
          }) }),
          ...(wardrobeGifts && { wardrobeGifts: wardrobeGiftsHandler({
            wardrobe, queue, checks, senders: new Senders(wardrobeGifts.senders), log,
          }) }),
          now,
        }),
        config.listen.host,
        config.listen.port,
        log,
      ),
    );
    if (config.metricsListen !== undefined) {
      const { host, port } = config.metricsListen;
      const metrics = await opening(listenTcp(metricsHandler(db, sleepiness, usage, now), host, port, log));
      metricsPort = (metrics.address() as AddressInfo).port;
      log(`backend: metrics on ${host}:${metricsPort}`);
    }
  } catch (error) {
    stopAccess?.();
    drawer.close();
    await Promise.all(opened.map(close));
    db.close();
    throw error;
  }
  warmMemory();
  const stopSleep = sleep.start();
  const stopScheduler = scheduler.start();
  const stopRecord = record.start();
  const stopUsage = usage.start(log);
  const stopHeartbeat = heartbeat.start();

  if (config.sandboxToken === undefined) log("backend: no PENELOPE_SANDBOX_TOKEN_FILE; the sandbox's API refuses every request");
  if (config.github === undefined) log("backend: no GitHub login set up; no one can sign in to the UI");
  if (config.a2a === undefined) log("backend: no A2A senders; /a2a/ is closed");
  const port = (ui.address() as AddressInfo).port;
  log(`backend: intake on ${config.intakeSocket}, sandbox's API on ${config.sandboxSocket}, UI on ${config.listen.host}:${port}`);

  return {
    port,
    metricsPort,
    close: async () => {
      stopAccess?.();
      stopSleep();
      stopScheduler();
      stopRecord();
      stopUsage();
      stopHeartbeat();
      drawer.close();
      await Promise.all(opened.map(close));
      db.close();
    },
  };
}

function senderChecks(settings: SenderSettings | undefined, now: () => number, log: (line: string) => void): SenderCheck[] {
  const checks: SenderCheck[] = [];
  if (settings?.gated) checks.push(new GatedAssertion({ ...settings.gated, now, log: (line) => log(`sender auth: ${line}`) }));
  if (settings?.tokenReview) checks.push(new TokenReview(settings.tokenReview.kubernetes, settings.tokenReview.audiences));
  return checks;
}
