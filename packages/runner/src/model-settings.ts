import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/compat";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { modelRef, type ModelCatalog, type ModelSelection, type ThinkingLevel } from "@penelope/contract";
import type { Backend } from "@penelope/sandbox-client";

import { CLAUDE_BRIDGE_MODELS, CLAUDE_BRIDGE_PROVIDER, ClaudeBridgeUnavailable, isBridgeModel } from "./claude-bridge.ts";
import { requestError } from "./pi.ts";
import { errorMessage } from "./util.ts";

type Default = { model: Model<Api> | undefined; thinking: ThinkingLevel };
type SessionDefault = Default & { bridgeReady: () => boolean };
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
  private defaults = new WeakMap<AgentSession, SessionDefault>();
  private nightSessions = new WeakSet<AgentSession>();
  private mainDefault: SessionDefault | undefined;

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

  remember(session: AgentSession, main: boolean, bridgeReady: () => boolean): void {
    const fallback = { ...current(session), bridgeReady };
    this.defaults.set(session, fallback);
    if (main) this.mainDefault = fallback;
  }

  /** Also refresh when idle, so the UI has a catalog before the first turn and after a backend restart. */
  async report(stop?: AbortSignal): Promise<ModelSelection | null> {
    const timeout = AbortSignal.timeout(5_000);
    const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
    try {
      const available = await this.runtime.getAvailable(undefined, { signal });
      const fallback = this.mainDefault;
      const models = this.offered(available, fallback);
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
      this.nightSelection = nightSelection;
    } catch (error) {
      if (!stop?.aborted) this.log(`model settings not refreshed: ${errorMessage(error)}`);
    }
    return this.selection;
  }

  async prepare(session: AgentSession, stop?: AbortSignal): Promise<void> {
    const selection = await this.report(stop);
    if (stop?.aborted) return;
    const available = this.offered(this.runtime.getAvailableSnapshot(), this.defaults.get(session));
    if (this.nightSessions.has(session)) {
      await this.prepareNight(session, selection, available, stop);
      return;
    }
    if (!selection) return;
    const daytime = this.daytime(session, selection, available);
    if (daytime?.model) await this.switchTo(session, daytime.model, daytime.thinking, stop);
  }

  private offered(models: readonly Model<Api>[], fallback: SessionDefault | undefined): Model<Api>[] {
    const bridgeReady = fallback?.bridgeReady();
    return models.filter((model) => model.provider !== CLAUDE_BRIDGE_PROVIDER ||
      (bridgeReady && model.api === CLAUDE_BRIDGE_PROVIDER && CLAUDE_BRIDGE_MODELS.some((id) => id === model.id)));
  }

  /** An unavailable saved bridge selection never falls back to another model. */
  private daytime(session: AgentSession, selection: ModelSelection | null, available: Model<Api>[], onlyThinking = false): Default | undefined {
    if (selection) {
      const model = available.find((entry) => modelRef(entry) === selection.model);
      if (model) return { model, thinking: selection.thinking };
      if (isBridgeModel(selection.model)) {
        if (onlyThinking) return { model: undefined, thinking: selection.thinking };
        throw new ClaudeBridgeUnavailable(selection.model);
      }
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
  private async prepareNight(session: AgentSession, selection: ModelSelection | null, available: Model<Api>[], stop?: AbortSignal): Promise<void> {
    const saved = this.nightSelection;
    if (saved) {
      const model = available.find((entry) => modelRef(entry) === saved.model);
      if (model) {
        await this.switchTo(session, model, saved.thinking, stop);
        return;
      }
      if (isBridgeModel(saved.model)) throw new ClaudeBridgeUnavailable(saved.model);
      this.log(`saved night model ${saved.model} is no longer available; using the daytime model setting`);
      const daytime = this.daytime(session, selection, available);
      if (daytime?.model) await this.switchTo(session, daytime.model, daytime.thinking, stop);
      return;
    }
    const { model: nightRef, thinking: nightThinking } = this.nightDefault;
    const nightModel = nightRef ? available.find((entry) => modelRef(entry) === nightRef) : undefined;
    const onlyThinking = nightModel !== undefined;
    const daytime = this.daytime(session, selection, available, onlyThinking) ?? current(session);
    const model = nightModel ?? daytime.model;
    if (nightRef && !nightModel) this.log(`night model ${nightRef} is not available; using the daytime model setting`);
    const thinking = (nightRef && !nightModel ? undefined : nightThinking) ?? daytime.thinking;
    if (model) await this.switchTo(session, model, thinking, stop);
    else session.setThinkingLevel(thinking);
  }

  private async switchTo(session: AgentSession, model: Model<Api>, thinking: ThinkingLevel, stop?: AbortSignal): Promise<void> {
    if (stop?.aborted) return;
    const previous = session.model;
    if (!previous || modelRef(previous) !== modelRef(model)) {
      const tokens = session.getContextUsage()?.tokens;
      if (previous && (previous.provider !== CLAUDE_BRIDGE_PROVIDER || this.defaults.get(session)?.bridgeReady()) &&
          model.contextWindow < previous.contextWindow && tokens != null && tokens > model.contextWindow - model.maxTokens) {
        const cancel = () => session.abortCompaction();
        stop?.addEventListener("abort", cancel, { once: true });
        try {
          // The old model is more likely to fit the history for the summary. Its quota
          // might be the reason for switching, so compaction failure must not block it.
          await session.compact();
        } catch (error) {
          if (!stop?.aborted) this.log(`could not compact before switching to ${modelRef(model)}: ${requestError(previous, error)}`);
        } finally {
          stop?.removeEventListener("abort", cancel);
        }
        if (stop?.aborted) return;
      }
      try {
        await session.setModel(model);
      } catch (error) {
        if (model.provider === CLAUDE_BRIDGE_PROVIDER) throw new ClaudeBridgeUnavailable(modelRef(model));
        throw error;
      }
    }
    session.setThinkingLevel(thinking);
  }
}
