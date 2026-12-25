// GitHub's webhook contract is in ADR-0024, ADR-0124, ADR-0143, and
// docs/receivers.md ("GitHub のプラグイン").
import { createHmac, timingSafeEqual } from "node:crypto";

import {
  isObject,
  onlyKnown,
  type PluginEvent,
  readKey,
  SettingsError,
  type WebhookOutcome,
  type WebhookPlugin,
  type WebhookRequest,
} from "../plugin.ts";
import { streamOf, summaryLine } from "./text.ts";

const ROUTES = [
  { event: "pull_request", action: "review_requested", kind: "review" },
  { event: "pull_request_review", action: "dismissed", kind: "review" },
  { event: "pull_request", action: "synchronize", kind: "push" },
  { event: "pull_request_review", action: "submitted", kind: "feedback" },
  { event: "pull_request_review_comment", action: "created", kind: "feedback" },
  { event: "issue_comment", action: "created", kind: "feedback" },
  { event: "pull_request", action: "closed", kind: "feedback" },
] as const;
type Route = (typeof ROUTES)[number];

const REPOSITORY = /^[^/]+\/[^/]+$/;
const SIGNATURE = /^sha256=([0-9a-f]{64})$/i;
const FEEDBACK_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const BODY_MAX = 4000;

const badRequest = (reason: string): WebhookOutcome => ({ kind: "refuse", status: 400, reason });
const noEvent = (dropped = 0): WebhookOutcome => ({ kind: "accept", events: [], dropped, notes: [] });

export const github: WebhookPlugin = {
  name: "github",
  kind: "webhook",
  create(settings, env) {
    onlyKnown(settings, ["secret_file", "authors", "reviewers", "authored_pr_logins", "pushed_pr_repositories"]);
    const secret = readKey("secret_file", settings.secret_file, env);
    const authors = names("authors", settings.authors);
    const reviewers = names("reviewers", settings.reviewers);
    const authored = names("authored_pr_logins", settings.authored_pr_logins);
    const repositories = names("pushed_pr_repositories", settings.pushed_pr_repositories);
    if (authors.size === 0 && reviewers.size > 0) throw new SettingsError("authors", "is required with reviewers");
    if (reviewers.size === 0 && authors.size > 0) throw new SettingsError("reviewers", "is required with authors");
    const filters = { review: authors, push: repositories, feedback: authored };
    const routes = ROUTES.filter(({ kind }) => filters[kind].size > 0);
    if (routes.length === 0) {
      throw new SettingsError("authored_pr_logins", "is required unless authors and reviewers or pushed_pr_repositories are configured");
    }

    return (request: WebhookRequest): WebhookOutcome => {
      if (!signed(header(request, "x-hub-signature-256"), request.body, secret)) return { kind: "refuse", status: 401 };
      const event = header(request, "x-github-event");
      if (event === undefined) return badRequest("X-GitHub-Event is missing");
      if (!routes.some((route) => route.event === event)) return noEvent();

      const body = parseJson(request.body);
      if (!isObject(body)) return badRequest("the body is not a JSON object");
      if (typeof body.action !== "string") return badRequest("action: must be a string");
      const route = routes.find((route) => route.event === event && route.action === body.action);
      if (route === undefined) return noEvent();

      const delivery = header(request, "x-github-delivery");
      if (delivery === undefined) return badRequest("X-GitHub-Delivery is missing");
      const at = new Fields(body);
      if (route.event === "issue_comment") {
        const marker = at.optional("issue.pull_request", (value) => isObject(value) ? value : undefined, "must be an object or null");
        if (at.error !== undefined) return badRequest(at.error);
        if (marker === null) return noEvent(1);
      }

      const pull = readPull(at, route.event === "issue_comment");
      if (typeof pull === "string") return badRequest(pull);
      let detail: ReadDetail;
      if (route.kind === "review") detail = readReview(at, route.action, pull.author, authors, reviewers);
      else if (route.kind === "push") detail = readPush(at, pull.repository, repositories, authored);
      else detail = readFeedback(at, route, pull.author, authored);
      if (typeof detail === "string") return badRequest(detail);
      if (detail === undefined) return noEvent(1);
      return { kind: "accept", events: [eventOf(route, delivery, pull, detail, request.receivedAt)], dropped: 0, notes: [] };
    };
  },
};

function names(field: string, value: unknown): Set<string> {
  const seen = new Set<string>();
  if (value === undefined) return seen;
  if (!Array.isArray(value) || value.length === 0) throw new SettingsError(field, "must be a non-empty list");
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string" || item === "") throw new SettingsError(`${field}[${index}]`, "must be a non-empty string");
    if (field === "pushed_pr_repositories" && (!REPOSITORY.test(item) || /\s/.test(item))) {
      throw new SettingsError(`${field}[${index}]`, "must be <owner>/<name>");
    }
    const name = item.toLowerCase();
    if (seen.has(name)) throw new SettingsError(`${field}[${index}]`, "is given twice (names are matched in any case)");
    seen.add(name);
  }
  return seen;
}

/** A header's value, or nothing when it is missing or empty. */
function header(request: WebhookRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === "string" && value !== "" ? value : undefined;
}

/**
 * `sha256=<hex>` of the body's HMAC-SHA256 with the secret. The hex is turned
 * back into 32 bytes and compared in a time that does not depend on how much
 * of it matched; a missing or misshapen header is compared too, so that every
 * refusal costs the same.
 */
function signed(signature: string | undefined, body: Uint8Array, secret: string): boolean {
  const hex = signature === undefined ? undefined : SIGNATURE.exec(signature)?.[1];
  const expected = createHmac("sha256", secret).update(body).digest();
  const given = hex === undefined ? Buffer.alloc(expected.length) : Buffer.from(hex, "hex");
  return timingSafeEqual(given, expected) && hex !== undefined;
}

function parseJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

type Pull = { repository: string; number: number; title: string; url: string; author: string };

type Detail = { label: string; payload: Record<string, string | number | boolean> };
type ReadDetail = Detail | string | undefined;

function readPull(at: Fields, fromIssue: boolean): Pull | string {
  const path = fromIssue ? "issue" : "pull_request";
  const number = at.get(`${path}.number`, positiveInt, "must be a positive integer");
  const title = at.string(`${path}.title`);
  const url = at.string(`${path}.html_url`);
  const author = at.nonEmptyString(`${path}.user.login`);
  const repoPath = fromIssue ? "repository" : "pull_request.base.repo";
  const repository = at.get(`${repoPath}.full_name`, (value) => (typeof value === "string" && REPOSITORY.test(value) ? value : undefined), "must be <owner>/<name>");
  return at.error ?? { repository: repository!, number: number!, title: title!, url: url!, author: author! };
}

function readReview(at: Fields, action: Extract<Route, { kind: "review" }>["action"], author: string, authors: ReadonlySet<string>, reviewers: ReadonlySet<string>): ReadDetail {
  const head_sha = at.nonEmptyString("pull_request.head.sha");
  const head_ref = at.string("pull_request.head.ref");
  const base_ref = at.string("pull_request.base.ref");
  let reviewer: string | undefined;
  if (action === "review_requested") {
    // A request to a team has no requested_reviewer, or has it null.
    const requested = at.optional("requested_reviewer", (value) => isObject(value) ? value : undefined, "must be an object or null");
    if (requested) reviewer = at.nonEmptyString("requested_reviewer.login");
  } else {
    reviewer = at.nonEmptyString("review.user.login");
  }
  if (at.error !== undefined) return at.error;
  if (reviewer === undefined || !reviewers.has(reviewer.toLowerCase()) || !authors.has(author.toLowerCase())) return undefined;
  return {
    label: action === "review_requested" ? "review requested" : "review dismissed",
    payload: { head_sha: head_sha!, head_ref: head_ref!, base_ref: base_ref!, reviewer },
  };
}

function readPush(at: Fields, repository: string, repositories: ReadonlySet<string>, authored: ReadonlySet<string>): ReadDetail {
  const before = at.nonEmptyString("before");
  const after = at.nonEmptyString("after");
  const sender = at.nonEmptyString("sender.login");
  if (at.error !== undefined) return at.error;
  if (!repositories.has(repository.toLowerCase()) || authored.has(sender!.toLowerCase())) return undefined;
  return { label: "pushed", payload: { before: before!, after: after!, sender: sender! } };
}

function readFeedback(at: Fields, route: Extract<Route, { kind: "feedback" }>, author: string, authored: ReadonlySet<string>): ReadDetail {
  const sender = at.nonEmptyString("sender.login");
  const login = author.toLowerCase();
  const matchesAuthor = sender !== undefined && sender.toLowerCase() !== login && authored.has(login);
  if (route.action === "closed") {
    const merged = at.get("pull_request.merged", (value) => typeof value === "boolean" ? value : undefined, "must be a boolean");
    if (at.error !== undefined) return at.error;
    return matchesAuthor ? { label: merged ? "merged" : "closed", payload: { sender: sender!, merged: merged! } } : undefined;
  }

  const review = route.action === "submitted";
  const path = review ? "review" : "comment";
  const senderType = at.nonEmptyString("sender.type");
  const association = at.nonEmptyString(`${path}.author_association`);
  const state = review ? at.get("review.state", reviewState, "must be approved, changes_requested or commented") : undefined;
  const url = at.nonEmptyString(`${path}.html_url`);
  const body = review
    ? at.optional("review.body", (value) => typeof value === "string" ? value : undefined, "must be a string or null")
    : at.string("comment.body");
  const diff = route.event === "pull_request_review_comment";
  const location = diff ? readLocation(at) : {};
  if (at.error !== undefined) return at.error;
  if (!matchesAuthor || senderType !== "User" || !FEEDBACK_ASSOCIATIONS.has(association!)) return undefined;

  const payload = { sender: sender!, ...bodyPayload(body) };
  return state !== undefined
    ? { label: `review ${state.replaceAll("_", " ")}`, payload: { ...payload, review_state: state, review_url: url! } }
    : { label: diff ? "review comment" : "PR comment", payload: { ...payload, comment_url: url!, ...location } };
}

function readLocation(at: Fields): Detail["payload"] {
  const path = at.nonEmptyString("comment.path");
  const line = at.optional("comment.line", positiveInt, "must be a positive integer or null");
  const original_line = at.optional("comment.original_line", positiveInt, "must be a positive integer or null");
  const side = at.optional("comment.side", (value) => value === "LEFT" || value === "RIGHT" ? value : undefined, "must be LEFT, RIGHT or null");
  return { path: path!, ...(line == null ? {} : { line }), ...(original_line == null ? {} : { original_line }), ...(side == null ? {} : { side }) };
}

function reviewState(value: unknown): string | undefined {
  const state = typeof value === "string" ? value.toLowerCase() : undefined;
  return state === "approved" || state === "changes_requested" || state === "commented" ? state : undefined;
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function bodyPayload(body: string | null | undefined): Detail["payload"] {
  if (!body) return {};
  let count = 0;
  let end = 0;
  for (const char of body) {
    if (count === BODY_MAX) return { body: body.slice(0, end), body_truncated: true };
    count++;
    end += char.length;
  }
  return { body };
}

/** Reads fields by their dotted paths, keeping the first that is not of its shape. The reason names the field, never its value. */
class Fields {
  error: string | undefined;
  private readonly body: Record<string, unknown>;

  constructor(body: Record<string, unknown>) {
    this.body = body;
  }

  private fail(path: string, why: string): undefined {
    this.error ??= `${path}: ${why}`;
    return undefined;
  }

  get<T>(path: string, take: (value: unknown) => T | undefined, why: string): T | undefined {
    const keys = path.split(".");
    let at: Record<string, unknown> = this.body;
    for (const [index, key] of keys.slice(0, -1).entries()) {
      const next = at[key];
      if (!isObject(next)) return this.fail(keys.slice(0, index + 1).join("."), "must be an object");
      at = next;
    }
    const value = take(at[keys.at(-1)!]);
    return value === undefined ? this.fail(path, why) : value;
  }

  optional<T>(path: string, take: (value: unknown) => T | undefined, why: string): T | null | undefined {
    return this.get(path, (value) => value == null ? null : take(value), why);
  }

  string(path: string): string | undefined {
    return this.get(path, (value) => (typeof value === "string" ? value : undefined), "must be a string");
  }

  nonEmptyString(path: string): string | undefined {
    return this.get(path, (value) => (typeof value === "string" && value !== "" ? value : undefined), "must be a non-empty string");
  }
}

function eventOf(route: Route, delivery: string, pull: Pull, detail: Detail, receivedAt: Date): PluginEvent {
  return {
    id: delivery,
    occurred_at: receivedAt.toISOString(),
    summary: summaryLine(`[${detail.label}] ${pull.repository}#${pull.number}: ${pull.title}`),
    // A full name is `<owner>/<name>`, never empty, so there is always a stream.
    stream: streamOf(pull.repository.replace("/", "."))!,
    delivery: route.kind === "feedback" ? "now" : "batch",
    payload: { event: route.event, action: route.action, delivery, ...pull, ...detail.payload },
  };
}
