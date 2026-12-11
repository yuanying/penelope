import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/compat";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { modelRef, type ModelCatalog, type ModelSelection, type ThinkingLevel } from "@penelope/contract";
import type { Backend } from "@penelope/sandbox-client";

import { errorMessage } from "./util.ts";

type Default = { model: Model<Api> | undefined; thinking: ThinkingLevel };
const current = (session: AgentSession): Default => ({ model: session.model, thinking: session.thinkingLevel });

type NightDefault = NonNullable<ModelCatalog["night_default"]>;

/**
 * The deployment settings, sampled once before each turn: the daytime one for
 * her, her sub-agents and the reflection, the night one for the verifier and
 * the curator (ADR-0044).
 */
export class TurnModels {
  private selection: ModelSelection | null = null;
  private nightSelection: ModelSelection | null = null;
  private defaults = new WeakMap<AgentSession, Default>();
  private nightSessions = new WeakSet<AgentSession>();
  private mainDefault: Default | undefined;

  private readonly runtime: ModelRuntime;
  private readonly backend: Backend;
  private readonly log: (line: string) => void;
  private readonly nightDefault: NightDefault;

  constructor(runtime: ModelRuntime, backend: Backend, log: (line: string) => void, nightDefault: NightDefault = {}) {
    this.runtime = runtime;
    this.backend = backend;
    this.log = log;
    this.nightDefault = nightDefault;
  }

  /** A verifier's or curator's session, which follows the night setting from its first turn. */
  night(session: AgentSession): void {
    this.nightSessions.add(session);
  }

  remember(session: AgentSession, main = false): void {
    const fallback = current(session);
    this.defaults.set(session, fallback);
    if (main) this.mainDefault = fallback;
  }

  /** Also refresh when idle, so the UI has a catalog before the first turn and after a backend restart. */
  async report(stop?: AbortSignal): Promise<ModelSelection | null> {
    const timeout = AbortSignal.timeout(5_000);
    const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
    try {
      const models = await this.runtime.getAvailable(undefined, { signal });
      const fallback = this.mainDefault;
      const { selection, night_selection: nightSelection } = await this.backend.reportModels({
        models: models.map((model) => ({
          provider: model.provider,
          id: model.id,
          name: model.name,
          context_window: model.contextWindow,
          thinking_levels: getSupportedThinkingLevels(model),
        })),
        default: fallback?.model ? { model: modelRef(fallback.model), thinking: fallback.thinking } : null,
        night_default: this.nightDefault.model || this.nightDefault.thinking ? this.nightDefault : null,
      }, signal);
      this.selection = selection;
      // compat(until: v0.40.0): a backend from before the night setting leaves night_selection out.
      this.nightSelection = nightSelection ?? null;
    } catch (error) {
      if (!stop?.aborted) this.log(`model settings not refreshed: ${errorMessage(error)}`);
    }
    return this.selection;
  }

  async prepare(session: AgentSession, stop?: AbortSignal): Promise<void> {
    const selection = await this.report(stop);
    if (stop?.aborted) return;
    if (this.nightSessions.has(session)) {
      await this.prepareNight(session, selection);
      return;
    }
    if (!selection) return;
    const daytime = this.daytime(session, selection);
    if (daytime?.model) await this.switchTo(session, daytime.model, daytime.thinking);
  }

  /** The saved daytime selection if Pi can use it, else the session's default. */
  private daytime(session: AgentSession, selection: ModelSelection | null): Default | undefined {
    const available = this.runtime.getAvailableSnapshot();
    if (selection) {
      const model = available.find((entry) => modelRef(entry) === selection.model);
      if (model) return { model, thinking: selection.thinking };
      this.log(`saved model ${selection.model} is no longer available; using the session default`);
    }
    const fallback = this.defaults.get(session);
    if (!fallback?.model) return fallback;
    const ref = modelRef(fallback.model);
    const model = available.find((entry) => modelRef(entry) === ref);
    return model ? { model, thinking: fallback.thinking } : undefined;
  }

  /**
   * The owner's night selection, or the daytime setting if it is no longer
   * offered. Without one, the daytime setting with each of PENELOPE_NIGHT_MODEL
   * and PENELOPE_NIGHT_THINKING in place of its part, or the daytime setting
   * as it is if PENELOPE_NIGHT_MODEL is not offered.
   */
  private async prepareNight(session: AgentSession, selection: ModelSelection | null): Promise<void> {
    const available = this.runtime.getAvailableSnapshot();
    const saved = this.nightSelection;
    if (saved) {
      const model = available.find((entry) => modelRef(entry) === saved.model);
      if (model) {
        await this.switchTo(session, model, saved.thinking);
        return;
      }
      this.log(`saved night model ${saved.model} is no longer available; using the daytime model setting`);
      const daytime = this.daytime(session, selection);
      if (daytime?.model) await this.switchTo(session, daytime.model, daytime.thinking);
      return;
    }
    const daytime = this.daytime(session, selection) ?? current(session);
    let model = daytime.model;
    const { model: nightRef, thinking: nightThinking } = this.nightDefault;
    if (nightRef) {
      const nightModel = available.find((entry) => modelRef(entry) === nightRef);
      if (nightModel) model = nightModel;
      else {
        this.log(`night model ${nightRef} is not available; using the daytime model setting`);
        if (daytime.model) await this.switchTo(session, daytime.model, daytime.thinking);
        else session.setThinkingLevel(daytime.thinking);
        return;
      }
    }
    const thinking = nightThinking ?? daytime.thinking;
    if (model) await this.switchTo(session, model, thinking);
    else session.setThinkingLevel(thinking);
  }

  private async switchTo(session: AgentSession, model: Model<Api>, thinking: ThinkingLevel): Promise<void> {
    const previous = session.model;
    if (!previous || modelRef(previous) !== modelRef(model)) {
      const tokens = session.getContextUsage()?.tokens;
      if (previous && model.contextWindow < previous.contextWindow && tokens != null && tokens > model.contextWindow - model.maxTokens) {
        try {
          // The old model is more likely to fit the history for the summary. Its quota
          // might be the reason for switching, so compaction failure must not block it.
          await session.compact();
        } catch (error) {
          this.log(`could not compact before switching to ${modelRef(model)}: ${errorMessage(error)}`);
        }
      }
      await session.setModel(model);
    }
    session.setThinkingLevel(thinking);
  }
}
