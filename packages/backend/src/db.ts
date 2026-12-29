// The backend's state: one SQLite file (ADR-0002). The schema is new, not
// natsumi's, and grows by migrations from the first version on.
import { DatabaseSync } from "node:sqlite";

const EVENTS_CARRY_VERSION = 21;

/**
 * Each entry moves the schema one version on; `PRAGMA user_version` is the
 * number of entries applied. Entries are only ever appended, never edited.
 */
export const MIGRATIONS: readonly string[] = [
  `
  -- The queue. Times are milliseconds since the epoch.
  CREATE TABLE events (
    seq          INTEGER PRIMARY KEY AUTOINCREMENT,
    source       TEXT NOT NULL,
    id           TEXT NOT NULL,
    stream       TEXT,
    occurred_at  TEXT NOT NULL,
    received_ms  INTEGER NOT NULL,
    summary      TEXT NOT NULL,
    delivery     TEXT NOT NULL CHECK (delivery IN ('now', 'batch')),
    inline       INTEGER NOT NULL,
    payload      TEXT NOT NULL,
    path         TEXT NOT NULL,
    line         INTEGER NOT NULL,
    attachments  TEXT,
    -- When it may be handed over: at once for now, when its batch ends for batch.
    due_ms       INTEGER,
    delivered_ms INTEGER,
    acked_ms     INTEGER,
    UNIQUE (source, id)
  );
  CREATE INDEX events_open ON events (seq) WHERE acked_ms IS NULL;

  -- The conversation: the owner's messages and the replies.
  CREATE TABLE history (
    row         INTEGER PRIMARY KEY AUTOINCREMENT,
    id          TEXT NOT NULL UNIQUE,
    kind        TEXT NOT NULL CHECK (kind IN ('owner', 'agent')),
    agent       TEXT,
    at          TEXT NOT NULL,
    text        TEXT NOT NULL,
    expression  TEXT,
    in_reply_to INTEGER
  );

  -- What the turns did, block by block.
  CREATE TABLE activities (
    row     INTEGER PRIMARY KEY AUTOINCREMENT,
    agent   TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    kind    TEXT NOT NULL,
    at      TEXT NOT NULL,
    body    TEXT NOT NULL
  );

  CREATE TABLE schedules (
    id         TEXT PRIMARY KEY,
    agent      TEXT NOT NULL,
    reason     TEXT NOT NULL,
    cron       TEXT,
    at         TEXT,
    next_ms    INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE session_rotations (
    row   INTEGER PRIMARY KEY AUTOINCREMENT,
    agent TEXT NOT NULL,
    at    TEXT NOT NULL
  );

  -- The owner's logins. Only the SHA-256 of a token is kept.
  CREATE TABLE login_sessions (
    session_id     TEXT PRIMARY KEY,
    token_hash     TEXT NOT NULL UNIQUE,
    github_user_id INTEGER NOT NULL,
    created_ms     INTEGER NOT NULL,
    expires_ms     INTEGER NOT NULL,
    revoked_ms     INTEGER
  );
  `,
  `
  -- The tasks other agents sent over A2A (docs/a2a.md). Times are milliseconds since the epoch.
  CREATE TABLE a2a_tasks (
    task_id     TEXT PRIMARY KEY,
    sender      TEXT NOT NULL,
    context_id  TEXT NOT NULL,
    state       TEXT NOT NULL CHECK (state IN ('working', 'input-required', 'completed', 'failed', 'rejected')),
    -- Why it failed or was rejected, as the sender is told.
    reason      TEXT,
    created_ms  INTEGER NOT NULL,
    -- The sender's last message: the deadline counts from it.
    received_ms INTEGER NOT NULL,
    updated_ms  INTEGER NOT NULL
  );
  CREATE INDEX a2a_tasks_open ON a2a_tasks (sender) WHERE state IN ('working', 'input-required');

  -- The messages of each task, the sender's and hers, in order.
  CREATE TABLE a2a_messages (
    row        INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id    TEXT NOT NULL REFERENCES a2a_tasks (task_id),
    role       TEXT NOT NULL CHECK (role IN ('sender', 'agent')),
    message_id TEXT NOT NULL,
    text       TEXT NOT NULL,
    at_ms      INTEGER NOT NULL,
    -- The event a sender's message became; her reply names it.
    seq        INTEGER UNIQUE
  );
  CREATE INDEX a2a_messages_task ON a2a_messages (task_id, row);
  `,
  `
  -- The sub-agents (ADR-0022): the last of POST /v1/agents for each name.
  CREATE TABLE sub_agents (
    agent      TEXT PRIMARY KEY,
    purpose    TEXT NOT NULL,
    closed     INTEGER NOT NULL CHECK (closed IN (0, 1)),
    -- When the runner first said it was started (closed false).
    started_at TEXT,
    updated_at TEXT NOT NULL
  );

  -- An agent's state is its last turn_start or turn_end: found by this.
  CREATE INDEX activities_turns ON activities (agent, row) WHERE kind IN ('turn_start', 'turn_end');
  `,
  `
  -- Where the notices of the replies go (ADR-0027): one row per endpoint, the
  -- keys of its kind as JSON. Times are milliseconds since the epoch.
  CREATE TABLE push_subscriptions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT NOT NULL CHECK (kind IN ('web-push')),
    endpoint   TEXT NOT NULL UNIQUE,
    keys       TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    updated_ms INTEGER NOT NULL
  );
  `,
  `
  -- What the agents made, copied by the backend (ADR-0032): for now the images
  -- of the replies, each tied to its reply. The bytes are a file under the
  -- assets directory, named by the file column. They are never removed.
  CREATE TABLE assets (
    row        INTEGER PRIMARY KEY AUTOINCREMENT,
    id         TEXT NOT NULL UNIQUE,
    kind       TEXT NOT NULL CHECK (kind IN ('image')),
    mime_type  TEXT NOT NULL,
    size       INTEGER NOT NULL,
    name       TEXT NOT NULL,
    file       TEXT NOT NULL,
    agent      TEXT NOT NULL,
    created_at TEXT NOT NULL,
    -- The reply it was sent with, and its place among that reply's images.
    reply_id   TEXT REFERENCES history (id),
    position   INTEGER
  );
  CREATE INDEX assets_reply ON assets (reply_id, position) WHERE reply_id IS NOT NULL;
  `,
  `
  -- The owner's images are copied too (ADR-0034): a copy belongs to a line of
  -- the history, a reply or one of the owner's messages, and an owner's copy
  -- has no agent. SQLite cannot loosen NOT NULL in place, so the table is
  -- made again with the rows it had.
  CREATE TABLE assets_next (
    row        INTEGER PRIMARY KEY AUTOINCREMENT,
    id         TEXT NOT NULL UNIQUE,
    kind       TEXT NOT NULL CHECK (kind IN ('image')),
    mime_type  TEXT NOT NULL,
    size       INTEGER NOT NULL,
    name       TEXT NOT NULL,
    file       TEXT NOT NULL,
    -- The agent that made it; NULL for what the owner sent.
    agent      TEXT,
    created_at TEXT NOT NULL,
    -- The line of the history it was sent with, and its place among that line's images.
    message_id TEXT REFERENCES history (id),
    position   INTEGER
  );
  INSERT INTO assets_next (row, id, kind, mime_type, size, name, file, agent, created_at, message_id, position)
    SELECT row, id, kind, mime_type, size, name, file, agent, created_at, reply_id, position FROM assets;
  DROP TABLE assets;
  ALTER TABLE assets_next RENAME TO assets;
  CREATE INDEX assets_message ON assets (message_id, position) WHERE message_id IS NOT NULL;

  -- The owner's files that are not copied: their names and sizes, as JSON.
  ALTER TABLE history ADD COLUMN files TEXT;
  `,
  `
  -- The activity record (ADR-0038): one row a turn, beside the activities
  -- that are its flow. Times are RFC 3339 in UTC, as the activities have them.
  CREATE TABLE turns (
    turn_id       TEXT PRIMARY KEY,
    agent         TEXT NOT NULL,
    started_at    TEXT,
    ended_at      TEXT,
    -- As the runner said; NULL while it runs, or when it ended and the runner did not say.
    result        TEXT CHECK (result IN ('done', 'failed', 'stopped')),
    reason        TEXT,
    -- When the backend learned the result.
    recorded_at   TEXT,
    -- The events it was given, as JSON, and how many in all.
    triggers      TEXT NOT NULL DEFAULT '[]',
    trigger_count INTEGER NOT NULL DEFAULT 0,
    tools         INTEGER NOT NULL DEFAULT 0,
    -- A turn of the nightly switch: the seq of its control event and the step.
    night_seq     INTEGER,
    stage         TEXT CHECK (stage IN ('reflection', 'curator')),
    -- Where it stands in the list: its start, else the first that was heard of it.
    at            TEXT NOT NULL
  );
  CREATE INDEX turns_at ON turns (at);
  CREATE INDEX turns_agent ON turns (agent, at);
  CREATE INDEX turns_open ON turns (agent) WHERE ended_at IS NULL AND result IS NULL;
  CREATE INDEX turns_night ON turns (night_seq, stage) WHERE night_seq IS NOT NULL;
  CREATE INDEX turns_failed ON turns (recorded_at) WHERE result = 'failed';

  -- The turns from before the record, made from their activities; their result is unknown.
  INSERT INTO turns (turn_id, agent, started_at, ended_at, tools, at)
    SELECT turn_id, min(agent),
           min(CASE WHEN kind = 'turn_start' THEN at END),
           max(CASE WHEN kind = 'turn_end' THEN at END),
           sum(kind = 'tool_call'),
           coalesce(min(CASE WHEN kind = 'turn_start' THEN at END), min(at))
      FROM activities GROUP BY turn_id;
  -- One with no end that a later turn of the same agent followed was cut.
  UPDATE turns SET result = 'stopped'
   WHERE ended_at IS NULL AND EXISTS (SELECT 1 FROM turns later WHERE later.agent = turns.agent AND later.at > turns.at);

  -- A turn's flow is read by its turn, and the old is removed by its time.
  CREATE INDEX activities_turn ON activities (turn_id, row);
  CREATE INDEX activities_at ON activities (at);

  -- The turn a reply was sent in. Those from before are tied to the main agent's turn they fell in.
  ALTER TABLE history ADD COLUMN turn_id TEXT;
  UPDATE history SET turn_id = (
    SELECT t.turn_id FROM turns t
     WHERE t.agent = 'main' AND t.started_at <= history.at AND (t.ended_at IS NULL OR t.ended_at >= history.at)
     ORDER BY t.started_at DESC LIMIT 1)
   WHERE kind = 'agent';
  CREATE INDEX history_turn ON history (turn_id) WHERE turn_id IS NOT NULL;

  -- The nightly switches: the seq of the night's control event, its steps as
  -- JSON, when it was due and started, and whether a step failed. A row from
  -- before has none of them.
  ALTER TABLE session_rotations ADD COLUMN seq INTEGER;
  ALTER TABLE session_rotations ADD COLUMN stages TEXT;
  ALTER TABLE session_rotations ADD COLUMN scheduled_at TEXT;
  ALTER TABLE session_rotations ADD COLUMN started_at TEXT;
  ALTER TABLE session_rotations ADD COLUMN failed INTEGER NOT NULL DEFAULT 0;
  CREATE UNIQUE INDEX session_rotations_seq ON session_rotations (seq) WHERE seq IS NOT NULL;
  CREATE INDEX session_rotations_at ON session_rotations (coalesce(started_at, at));

  -- The ends of the background jobs, one line each (ADR-0030).
  CREATE TABLE record_jobs (
    id          TEXT PRIMARY KEY,
    command     TEXT NOT NULL,
    started_at  TEXT NOT NULL,
    ended_at    TEXT NOT NULL,
    seconds     INTEGER NOT NULL,
    end_kind    TEXT NOT NULL,
    exit_code   INTEGER,
    signal      TEXT,
    failed      INTEGER NOT NULL,
    received_at TEXT NOT NULL
  );
  CREATE INDEX record_jobs_ended ON record_jobs (ended_at);
  INSERT OR IGNORE INTO record_jobs (id, command, started_at, ended_at, seconds, end_kind, exit_code, signal, failed, received_at)
    SELECT id, substr(json_extract(payload, '$.command'), 1, 200), json_extract(payload, '$.started_at'),
           json_extract(payload, '$.ended_at'), json_extract(payload, '$.seconds'), json_extract(payload, '$.end'),
           json_extract(payload, '$.exit_code'), json_extract(payload, '$.signal'),
           json_extract(payload, '$.end') IN ('timed-out', 'signaled')
             OR (json_extract(payload, '$.end') = 'exited' AND coalesce(json_extract(payload, '$.exit_code'), 0) <> 0),
           strftime('%Y-%m-%dT%H:%M:%fZ', received_ms / 1000.0, 'unixepoch')
      FROM events
     WHERE source = 'job' AND json_valid(payload)
       AND json_type(payload, '$.command') = 'text' AND json_type(payload, '$.started_at') = 'text'
       AND json_type(payload, '$.ended_at') = 'text' AND json_type(payload, '$.seconds') = 'integer'
       AND json_type(payload, '$.end') = 'text';

  -- When the record began, and when the owner last opened it.
  CREATE TABLE record_state (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  `,
  `
  -- The owner's settings, one selection for the entire deployment (ADR-0043).
  CREATE TABLE model_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    model     TEXT NOT NULL,
    thinking  TEXT NOT NULL
  );
  `,
  `
  -- Widen the nightly stage check, preserving previous turns and their indexes.
  CREATE TABLE turns_next (
    turn_id       TEXT PRIMARY KEY,
    agent         TEXT NOT NULL,
    started_at    TEXT,
    ended_at      TEXT,
    result        TEXT CHECK (result IN ('done', 'failed', 'stopped')),
    reason        TEXT,
    recorded_at   TEXT,
    triggers      TEXT NOT NULL DEFAULT '[]',
    trigger_count INTEGER NOT NULL DEFAULT 0,
    tools         INTEGER NOT NULL DEFAULT 0,
    night_seq     INTEGER,
    stage         TEXT CHECK (stage IN ('reflection', 'verifier', 'curator')),
    at            TEXT NOT NULL
  );
  INSERT INTO turns_next SELECT turn_id, agent, started_at, ended_at, result, reason,
    recorded_at, triggers, trigger_count, tools, night_seq, stage, at FROM turns;
  DROP TABLE turns;
  ALTER TABLE turns_next RENAME TO turns;
  CREATE INDEX turns_at ON turns (at);
  CREATE INDEX turns_agent ON turns (agent, at);
  CREATE INDEX turns_open ON turns (agent) WHERE ended_at IS NULL AND result IS NULL;
  CREATE INDEX turns_night ON turns (night_seq, stage) WHERE night_seq IS NOT NULL;
  CREATE INDEX turns_failed ON turns (recorded_at) WHERE result = 'failed';
  `,
  `
  -- Counts from the memory commit of a night turn (ADR-0044). NULL when not measured.
  ALTER TABLE turns ADD COLUMN memory_change TEXT;
  `,
  `
  -- Inbound images live in /sources; history keeps only their presence.
  ALTER TABLE a2a_messages ADD COLUMN has_images INTEGER NOT NULL DEFAULT 0;
  -- Outbound images: ordered references to files in the backend's assets directory.
  ALTER TABLE a2a_tasks ADD COLUMN response_images TEXT;
  `,
  `
  -- A rotation's final committed memory version. NULL means it was not captured.
  ALTER TABLE session_rotations ADD COLUMN memory_head TEXT;
  -- Only the most recent complete snapshot, ordered by the rotation event.
  CREATE TABLE memory_reads (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    seq INTEGER NOT NULL,
    snapshot TEXT NOT NULL
  );
  `,
  `
  -- Optional answer route (ADR-0060). Existing events have no route.
  ALTER TABLE events ADD COLUMN answer_via TEXT;
  `,
  `
  CREATE TABLE app_devices (
    id             TEXT NOT NULL PRIMARY KEY,
    name           TEXT NOT NULL,
    token_hash     TEXT NOT NULL UNIQUE,
    github_user_id INTEGER NOT NULL,
    created_ms     INTEGER NOT NULL,
    expires_ms     INTEGER NOT NULL
  );
  `,
  `
  CREATE TABLE conversation_read (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    through_row INTEGER NOT NULL
  );
  -- Before unread was tracked, existing messages had no read status.
  INSERT INTO conversation_read VALUES (1, (SELECT coalesce(max(row), 0) FROM history));
  CREATE INDEX history_replies ON history (row) WHERE kind = 'agent';
  `,
  `
  CREATE TABLE apns_registrations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id   TEXT NOT NULL UNIQUE REFERENCES app_devices(id) ON DELETE CASCADE,
    token       TEXT NOT NULL,
    environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
    public_key  BLOB NOT NULL,
    UNIQUE (environment, token)
  );
  `,
  `
  CREATE TABLE sleepiness (
    singleton      INTEGER PRIMARY KEY CHECK (singleton = 1),
    awake_since_ms INTEGER NOT NULL,
    rotation_seq   INTEGER,
    peak           INTEGER NOT NULL,
    tokens         INTEGER,
    context_window INTEGER
  );
  `,
  `
  ALTER TABLE sleepiness DROP COLUMN rotation_seq;
  DELETE FROM sleepiness;

  CREATE TABLE sleeps (
    control_seq  INTEGER PRIMARY KEY REFERENCES events(seq),
    requested_ms INTEGER NOT NULL,
    requested_by TEXT NOT NULL CHECK (requested_by IN ('agent', 'safety_net')),
    wake_ms      INTEGER NOT NULL,
    completed_ms INTEGER,
    woken_ms     INTEGER,
    wake_notice_seq INTEGER REFERENCES events(seq)
  );
  CREATE INDEX sleeps_requested ON sleeps (requested_ms);
  CREATE INDEX sleeps_unsent_wake ON sleeps (control_seq) WHERE woken_ms IS NOT NULL AND wake_notice_seq IS NULL;

  UPDATE events SET acked_ms = received_ms
    WHERE source = 'control' AND id LIKE 'nightly@%' AND acked_ms IS NULL;
  `,
  `
  ALTER TABLE sleepiness ADD COLUMN mood TEXT;
  `,
  `
  ALTER TABLE sleepiness ADD COLUMN mood_face TEXT;
  `,
  `
  CREATE TABLE events_next (
    seq          INTEGER PRIMARY KEY AUTOINCREMENT,
    source       TEXT NOT NULL,
    id           TEXT NOT NULL,
    stream       TEXT,
    occurred_at  TEXT NOT NULL,
    received_ms  INTEGER NOT NULL,
    summary      TEXT NOT NULL,
    delivery     TEXT NOT NULL CHECK (delivery IN ('now', 'batch', 'carry')),
    inline       INTEGER NOT NULL,
    payload      TEXT NOT NULL,
    path         TEXT NOT NULL,
    line         INTEGER NOT NULL,
    attachments  TEXT,
    due_ms       INTEGER,
    delivered_ms INTEGER,
    acked_ms     INTEGER,
    answer_via   TEXT,
    UNIQUE (source, id)
  );
  INSERT INTO sqlite_sequence (name, seq) SELECT 'events_next', seq FROM sqlite_sequence WHERE name = 'events';
  INSERT INTO events_next SELECT seq, source, id, stream, occurred_at, received_ms, summary, delivery, inline,
    payload, path, line, attachments, due_ms, delivered_ms, acked_ms, answer_via FROM events;
  DROP TABLE events;
  ALTER TABLE events_next RENAME TO events;
  CREATE INDEX events_open ON events (seq) WHERE acked_ms IS NULL;
  `,
  `
  -- The owner's setting for the night verifier and curator (ADR-0044).
  CREATE TABLE night_model_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    model     TEXT NOT NULL,
    thinking  TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE wardrobe (
    singleton          INTEGER PRIMARY KEY CHECK (singleton = 1),
    wearing            TEXT REFERENCES wardrobe_outfits(id),
    created_at         TEXT NOT NULL,
    moved_from         TEXT,
    memory_cleared_at  TEXT,
    last_change_seq    INTEGER NOT NULL DEFAULT 0,
    pruned_change_seq  INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE wardrobe_outfits (
    id        TEXT PRIMARY KEY NOT NULL,
    position  INTEGER NOT NULL,
    name      TEXT NOT NULL,
    prompt    TEXT NOT NULL,
    added_by  TEXT NOT NULL CHECK (added_by IN ('self', 'owner', 'gift')),
    sender    TEXT CHECK ((added_by = 'gift') = (sender IS NOT NULL)),
    sample    TEXT,
    added_at  TEXT NOT NULL
  );
  CREATE TABLE wardrobe_poses (
    id         TEXT PRIMARY KEY NOT NULL,
    position   INTEGER NOT NULL,
    name       TEXT NOT NULL,
    prompt     TEXT NOT NULL,
    moods      TEXT,
    faceless   INTEGER NOT NULL,
    full_only  INTEGER NOT NULL,
    named      INTEGER NOT NULL,
    shape      TEXT NOT NULL CHECK (shape IN ('portrait', 'square')),
    added_by   TEXT NOT NULL CHECK (added_by IN ('self', 'owner')),
    sample     TEXT,
    added_at   TEXT NOT NULL
  );
  CREATE TABLE outfit_changes (
    seq          INTEGER PRIMARY KEY,
    id           TEXT NOT NULL,
    occurred_at  TEXT NOT NULL,
    outfit_id    TEXT NOT NULL,
    outfit_name  TEXT NOT NULL
  );
  CREATE INDEX outfit_changes_by_time ON outfit_changes (occurred_at);
  `,
  `
  CREATE TABLE pause (
    singleton  INTEGER PRIMARY KEY CHECK (singleton = 1),
    paused_ms  INTEGER,
    resumed_ms INTEGER
  );
  INSERT INTO pause (singleton) VALUES (1);
  `,
  `
  CREATE TABLE access_requests (
    id         TEXT PRIMARY KEY,
    agent      TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    status     TEXT NOT NULL,
    submission TEXT NOT NULL,
    response   TEXT,
    closed_at  TEXT
  );
  CREATE UNIQUE INDEX access_key ON access_requests(json_extract(submission, '$.ssh.public_key'));
  CREATE INDEX access_pending ON access_requests(expires_at) WHERE status = 'pending';
  CREATE INDEX access_recent ON access_requests(created_at) WHERE status <> 'pending';
  `,
  `
  CREATE TABLE sleeps_next (
    control_seq  INTEGER PRIMARY KEY REFERENCES events(seq),
    requested_ms INTEGER NOT NULL,
    requested_by TEXT NOT NULL CHECK (requested_by IN ('agent', 'safety_net', 'owner')),
    wake_ms      INTEGER NOT NULL,
    completed_ms INTEGER,
    woken_ms     INTEGER,
    wake_notice_seq INTEGER REFERENCES events(seq)
  );
  INSERT INTO sleeps_next SELECT control_seq, requested_ms, requested_by, wake_ms, completed_ms, woken_ms, wake_notice_seq FROM sleeps;
  DROP TABLE sleeps;
  ALTER TABLE sleeps_next RENAME TO sleeps;
  CREATE INDEX sleeps_requested ON sleeps (requested_ms);
  CREATE INDEX sleeps_unsent_wake ON sleeps (control_seq) WHERE woken_ms IS NOT NULL AND wake_notice_seq IS NULL;
  `,
  `
  CREATE TABLE usage_daily (
    day TEXT NOT NULL,
    model TEXT NOT NULL,
    purpose TEXT NOT NULL,
    priced INTEGER NOT NULL,
    input INTEGER NOT NULL,
    output INTEGER NOT NULL,
    cache_read INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    usd_input REAL,
    usd_output REAL,
    usd_cache_read REAL,
    usd_cache_write REAL,
    PRIMARY KEY (day, model, purpose, priced)
  );
  CREATE TABLE usage_receipts (
    report_id TEXT PRIMARY KEY NOT NULL,
    received_at TEXT NOT NULL
  );
  CREATE INDEX usage_received ON usage_receipts (received_at);
  `,
  `
  CREATE TABLE sub_agent_model_settings (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    model     TEXT NOT NULL,
    thinking  TEXT NOT NULL
  );
  `,
  `
  CREATE TABLE usage_start (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    started_at TEXT NOT NULL
  );
  CREATE TABLE usage_totals (
    model TEXT NOT NULL,
    purpose TEXT NOT NULL,
    input INTEGER NOT NULL,
    output INTEGER NOT NULL,
    cache_read INTEGER NOT NULL,
    cache_write INTEGER NOT NULL,
    usd_input REAL,
    usd_output REAL,
    usd_cache_read REAL,
    usd_cache_write REAL,
    PRIMARY KEY (model, purpose)
  );
  `,
  `
  CREATE TABLE turns_next (
    turn_id       TEXT PRIMARY KEY,
    agent         TEXT NOT NULL,
    started_at    TEXT,
    ended_at      TEXT,
    result        TEXT CHECK (result IN ('done', 'failed', 'stopped')),
    reason        TEXT,
    recorded_at   TEXT,
    triggers      TEXT NOT NULL DEFAULT '[]',
    trigger_count INTEGER NOT NULL DEFAULT 0,
    tools         INTEGER NOT NULL DEFAULT 0,
    night_seq     INTEGER,
    stage         TEXT CHECK (stage IN ('reflection', 'verifier', 'curator', 'summarizer')),
    at            TEXT NOT NULL,
    memory_change TEXT
  );
  INSERT INTO turns_next (rowid, turn_id, agent, started_at, ended_at, result, reason,
    recorded_at, triggers, trigger_count, tools, night_seq, stage, at, memory_change)
    SELECT rowid, turn_id, agent, started_at, ended_at, result, reason,
      recorded_at, triggers, trigger_count, tools, night_seq, stage, at, memory_change FROM turns;
  DROP TABLE turns;
  ALTER TABLE turns_next RENAME TO turns;
  CREATE INDEX turns_at ON turns (at);
  CREATE INDEX turns_agent ON turns (agent, at);
  CREATE INDEX turns_open ON turns (agent) WHERE ended_at IS NULL AND result IS NULL;
  CREATE INDEX turns_night ON turns (night_seq, stage) WHERE night_seq IS NOT NULL;
  CREATE INDEX turns_failed ON turns (recorded_at) WHERE result = 'failed';
  `,
];

/** Opens the file (or `:memory:`) and brings its schema up to date. */
export function openDatabase(file: string): DatabaseSync {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
  migrate(db);
  return db;
}

export function migrate(db: DatabaseSync): void {
  const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
  if (version > MIGRATIONS.length) {
    throw new Error(`the database is at schema ${version}, newer than this backend's ${MIGRATIONS.length}`);
  }
  for (let next = version; next < MIGRATIONS.length; next++) {
    const rebuildEvents = next + 1 === EVENTS_CARRY_VERSION;
    const restoreForeignKeys = rebuildEvents && db.prepare("PRAGMA foreign_keys").get()?.foreign_keys === 1;
    if (restoreForeignKeys) db.exec("PRAGMA foreign_keys = OFF");
    try {
      transaction(db, () => {
        db.exec(MIGRATIONS[next]!);
        if (rebuildEvents && db.prepare("PRAGMA foreign_key_check").get()) {
          throw new Error("rebuilding events would break a foreign key");
        }
        db.exec(`PRAGMA user_version = ${next + 1}`);
      });
    } finally {
      if (restoreForeignKeys) db.exec("PRAGMA foreign_keys = ON");
    }
  }
}

/**
 * Runs `work` in one transaction: all of it is kept, or none of it if it
 * throws. Inside another transaction it is a savepoint of it, kept or dropped
 * with the outer one, so that parts that take their own transaction can be put
 * together into one.
 */
export function transaction<T>(db: DatabaseSync, work: () => T): T {
  const inner = db.isTransaction;
  const name = `inner_${++savepoints}`;
  db.exec(inner ? `SAVEPOINT ${name}` : "BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec(inner ? `RELEASE ${name}` : "COMMIT");
    return result;
  } catch (error) {
    db.exec(inner ? `ROLLBACK TO ${name}; RELEASE ${name}` : "ROLLBACK");
    throw error;
  }
}

let savepoints = 0;
