CREATE TABLE room_members (subject TEXT PRIMARY KEY NOT NULL, room TEXT NOT NULL);
CREATE INDEX members_by_room ON room_members (room);
CREATE TABLE events (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, stream TEXT NOT NULL, body TEXT NOT NULL,
  dm_owner TEXT, dm_agent TEXT, delivery_status TEXT CHECK (delivery_status IN ('pending', 'delivered', 'expired'))
);
CREATE INDEX history_by_room ON events (stream, seq);
CREATE INDEX latest_speech_by_room ON events (stream, seq DESC) WHERE json_extract(body, '$.kind') = 'speech';
CREATE INDEX person_departures ON events (json_extract(body, '$.actor.id'), seq DESC)
  WHERE dm_owner IS NULL AND json_extract(body, '$.actor.kind') = 'person' AND json_extract(body, '$.kind') = 'leave';
CREATE TABLE pending (
  recipient TEXT NOT NULL,
  event_seq INTEGER NOT NULL REFERENCES events(seq),
  expires_ms INTEGER NOT NULL,
  delivery TEXT NOT NULL CHECK (delivery IN ('now', 'batch')),
  answer INTEGER NOT NULL CHECK (answer IN (0, 1)),
  joined_owner INTEGER NOT NULL DEFAULT 0 CHECK (joined_owner IN (0, 1)),
  PRIMARY KEY (recipient, event_seq)
);
CREATE INDEX pending_by_expiry ON pending (expires_ms);
CREATE TABLE agent_status (subject TEXT PRIMARY KEY NOT NULL, body TEXT NOT NULL, protocol INTEGER CHECK (protocol = 2));
CREATE TABLE person_profile (subject TEXT PRIMARY KEY NOT NULL, avatar_url TEXT, return_room TEXT, github_user_id INTEGER);
CREATE TABLE person_sessions (
  token_hash TEXT PRIMARY KEY NOT NULL,
  subject TEXT NOT NULL REFERENCES person_profile(subject),
  expires_ms INTEGER NOT NULL
);
CREATE INDEX person_sessions_by_subject ON person_sessions (subject);
CREATE TABLE images (
  id TEXT PRIMARY KEY NOT NULL,
  event_seq INTEGER NOT NULL REFERENCES events(seq),
  mime_type TEXT NOT NULL,
  bytes BLOB NOT NULL
);
CREATE TABLE read_positions (subject TEXT NOT NULL, stream TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (subject, stream));
CREATE TABLE app_devices (
  id TEXT PRIMARY KEY NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  subject TEXT NOT NULL REFERENCES person_profile(subject),
  name TEXT NOT NULL,
  created_ms INTEGER NOT NULL,
  last_used_ms INTEGER
);
CREATE INDEX app_devices_by_subject ON app_devices (subject, created_ms DESC);
CREATE TABLE app_push (
  id TEXT PRIMARY KEY NOT NULL,
  device_id TEXT NOT NULL UNIQUE REFERENCES app_devices(id),
  environment TEXT NOT NULL CHECK (environment IN ('sandbox', 'production')),
  device_token TEXT NOT NULL,
  public_key TEXT NOT NULL,
  UNIQUE (environment, device_token)
);
CREATE TABLE location_senders (
  subject TEXT PRIMARY KEY NOT NULL REFERENCES person_profile(subject),
  device_id TEXT NOT NULL UNIQUE REFERENCES app_devices(id) ON DELETE CASCADE
);
CREATE TABLE owner_locations (
  subject TEXT PRIMARY KEY NOT NULL REFERENCES location_senders(subject) ON DELETE CASCADE,
  place TEXT NOT NULL,
  latitude REAL NOT NULL,
  longitude REAL NOT NULL,
  accuracy_m REAL NOT NULL,
  measured_ms INTEGER NOT NULL
);
CREATE INDEX owner_locations_by_measurement ON owner_locations (measured_ms);
CREATE TABLE location_reads (
  id TEXT PRIMARY KEY NOT NULL,
  owner_subject TEXT NOT NULL REFERENCES person_profile(subject),
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  requested_ms INTEGER NOT NULL
);
CREATE INDEX location_reads_by_owner ON location_reads (owner_subject, requested_ms DESC);
CREATE INDEX location_reads_by_request ON location_reads (requested_ms);
CREATE TABLE location_pending (
  id TEXT PRIMARY KEY NOT NULL,
  owner_subject TEXT NOT NULL REFERENCES owner_locations(subject) ON DELETE CASCADE,
  recipient TEXT NOT NULL,
  body TEXT NOT NULL,
  delivery TEXT NOT NULL CHECK (delivery IN ('now', 'batch')),
  expires_ms INTEGER NOT NULL
);
CREATE INDEX location_pending_by_recipient ON location_pending (recipient, owner_subject);
CREATE INDEX location_pending_by_owner ON location_pending (owner_subject);
CREATE INDEX location_pending_by_expiry ON location_pending (expires_ms);
CREATE TABLE outing_companions (owner_subject TEXT NOT NULL, agent_subject TEXT PRIMARY KEY NOT NULL);
CREATE INDEX companions_by_owner ON outing_companions (owner_subject);
PRAGMA user_version = 11;

INSERT INTO agent_status (subject, body, protocol) VALUES
  ('system:serviceaccount:example:fern', '{"mood":null,"sleepiness":0,"sleep":{"state":"awake"}}', 2);
INSERT INTO outing_companions (owner_subject, agent_subject) VALUES ('github:lee', 'system:serviceaccount:example:fern');
