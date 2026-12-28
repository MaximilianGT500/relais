export type Dialect = 'sqlite' | 'postgres'

export const SCHEMA_VERSION = 4

const SCHEMA = `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INT NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE users (
    id ID,
    name TEXT NOT NULL UNIQUE NOCASE,
    role TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
    password TEXT NOT NULL,
    totp TEXT,
    totp_step INT NOT NULL DEFAULT 0,
    language TEXT,
    created_at INT NOT NULL,
    last_login_at INT
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    account INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INT NOT NULL,
    seen_at INT NOT NULL,
    expires_at INT NOT NULL,
    ip TEXT,
    agent TEXT
  ) WITHOUT ROWID;

  CREATE TABLE tokens (
    id ID,
    name TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    hint TEXT NOT NULL,
    created_at INT NOT NULL,
    used_at INT
  );

  CREATE TABLE audit (
    id ID,
    at INT NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL,
    ip TEXT
  );
  CREATE INDEX audit_at ON audit (at DESC);

  CREATE TABLE messages (
    id ID,
    source TEXT NOT NULL,
    qid TEXT,
    via TEXT,
    remote_id TEXT,
    message_id TEXT,
    direction TEXT NOT NULL,
    status TEXT NOT NULL,
    sender TEXT,
    sender_domain TEXT,
    from_header TEXT,
    subject TEXT,
    size INT,
    nrcpt INT,
    service TEXT,
    client_host TEXT,
    client_ip TEXT,
    helo TEXT,
    login TEXT,
    tls TEXT,
    action TEXT,
    score NUM,
    required NUM,
    scan INT,
    parent INT,
    first_at INT NOT NULL,
    last_at INT NOT NULL,
    closed_at INT
  );
  CREATE INDEX messages_qid ON messages (qid, first_at DESC) WHERE qid IS NOT NULL;
  CREATE INDEX messages_mid ON messages (message_id) WHERE message_id IS NOT NULL;
  CREATE INDEX messages_remote ON messages (remote_id) WHERE remote_id IS NOT NULL;
  CREATE INDEX messages_first ON messages (first_at DESC);
  CREATE INDEX messages_login ON messages (login, first_at) WHERE login IS NOT NULL;

  CREATE TABLE deliveries (
    id ID,
    message INT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    direction TEXT NOT NULL,
    status TEXT NOT NULL,
    own_domain TEXT,
    rcpt TEXT NOT NULL,
    rcpt_domain TEXT,
    orig_to TEXT,
    provider TEXT NOT NULL,
    relay_host TEXT,
    relay_ip TEXT,
    relay_port INT,
    dsn TEXT,
    code INT,
    response TEXT,
    category TEXT,
    kind TEXT,
    delay NUM,
    delay_a NUM,
    delay_b NUM,
    delay_c NUM,
    delay_d NUM,
    attempts INT NOT NULL DEFAULT 0,
    tls_protocol TEXT,
    tls_cipher TEXT,
    tls_trust TEXT,
    via TEXT,
    account INT,
    remote_id TEXT,
    complaint_at INT,
    opened_at INT,
    clicked_at INT,
    ack_at INT,
    ack_by TEXT,
    first_at INT NOT NULL,
    last_at INT NOT NULL
  );
  CREATE INDEX deliveries_message ON deliveries (message);
  CREATE INDEX deliveries_last ON deliveries (last_at DESC, id DESC);
  CREATE INDEX deliveries_status ON deliveries (status, last_at DESC);
  CREATE INDEX deliveries_direction ON deliveries (direction, last_at DESC);
  CREATE INDEX deliveries_rcpt ON deliveries (rcpt, last_at DESC);
  CREATE INDEX deliveries_open_bounces ON deliveries (last_at DESC) WHERE status IN ('bounced', 'expired') AND ack_at IS NULL;
  CREATE INDEX deliveries_via ON deliveries (via, last_at DESC) WHERE via IS NOT NULL;
  CREATE INDEX deliveries_remote ON deliveries (remote_id) WHERE remote_id IS NOT NULL;

  CREATE TABLE events (
    id ID,
    message INT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    delivery INT,
    at INT NOT NULL,
    type TEXT NOT NULL,
    text TEXT,
    data TEXT
  );
  CREATE INDEX events_message ON events (message, at);

  CREATE TABLE stats (
    ts INT NOT NULL,
    direction TEXT NOT NULL,
    source TEXT NOT NULL,
    provider TEXT NOT NULL,
    domain TEXT NOT NULL,
    status TEXT NOT NULL,
    category TEXT NOT NULL,
    n INT NOT NULL,
    delay_sum NUM NOT NULL DEFAULT 0,
    PRIMARY KEY (ts, direction, source, provider, domain, status, category)
  ) WITHOUT ROWID;

  CREATE TABLE scans (
    id ID,
    hash TEXT NOT NULL UNIQUE,
    message INT,
    message_id TEXT,
    at INT NOT NULL,
    action TEXT NOT NULL,
    score NUM NOT NULL,
    required NUM,
    sender TEXT,
    sender_domain TEXT,
    from_header TEXT,
    rcpt TEXT,
    ip TEXT,
    login TEXT,
    subject TEXT,
    size INT,
    duration NUM,
    symbols TEXT NOT NULL
  );
  CREATE INDEX scans_at ON scans (at DESC);
  CREATE INDEX scans_action ON scans (action, at DESC);
  CREATE INDEX scans_mid ON scans (message_id) WHERE message IS NULL;

  CREATE TABLE scan_stats (
    ts INT NOT NULL,
    action TEXT NOT NULL,
    outbound INT NOT NULL,
    n INT NOT NULL,
    score_sum NUM NOT NULL,
    duration_sum NUM NOT NULL,
    PRIMARY KEY (ts, action, outbound)
  ) WITHOUT ROWID;

  CREATE TABLE symbol_stats (
    ts INT NOT NULL,
    symbol TEXT NOT NULL,
    n INT NOT NULL,
    score_sum NUM NOT NULL,
    spam INT NOT NULL,
    PRIMARY KEY (ts, symbol)
  ) WITHOUT ROWID;

  CREATE TABLE auth_failures (
    id ID,
    at INT NOT NULL,
    service TEXT NOT NULL,
    ip TEXT NOT NULL,
    host TEXT,
    method TEXT,
    login TEXT
  );
  CREATE INDEX auth_failures_at ON auth_failures (at DESC);

  CREATE TABLE gauges (
    metric TEXT NOT NULL,
    dim TEXT NOT NULL,
    ts INT NOT NULL,
    value NUM NOT NULL,
    PRIMARY KEY (metric, dim, ts)
  ) WITHOUT ROWID;

  CREATE TABLE snapshots (
    key TEXT PRIMARY KEY,
    at INT NOT NULL,
    data TEXT NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE cursors (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    at INT NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE logs (
    id ID,
    at INT NOT NULL,
    service TEXT NOT NULL,
    program TEXT NOT NULL,
    priority TEXT NOT NULL,
    qid TEXT,
    message TEXT NOT NULL
  );
  CREATE INDEX logs_service ON logs (service, at DESC, id DESC);
  CREATE INDEX logs_at ON logs (at DESC, id DESC);
  CREATE INDEX logs_qid ON logs (qid, id) WHERE qid IS NOT NULL;

  CREATE TABLE listings (
    id ID,
    target TEXT NOT NULL,
    list TEXT NOT NULL,
    code TEXT NOT NULL,
    reason TEXT,
    first_at INT NOT NULL,
    last_at INT NOT NULL,
    cleared_at INT
  );
  CREATE INDEX listings_open ON listings (target, list) WHERE cleared_at IS NULL;

  CREATE TABLE domain_changes (
    id ID,
    domain TEXT NOT NULL,
    at INT NOT NULL,
    record TEXT NOT NULL,
    before TEXT,
    after TEXT
  );
  CREATE INDEX domain_changes_domain ON domain_changes (domain, at DESC);

  CREATE TABLE dmarc_reports (
    id ID,
    hash TEXT NOT NULL UNIQUE,
    org TEXT NOT NULL,
    report_id TEXT NOT NULL,
    domain TEXT NOT NULL,
    begin_at INT NOT NULL,
    end_at INT NOT NULL,
    policy TEXT NOT NULL,
    received_at INT NOT NULL
  );
  CREATE INDEX dmarc_reports_domain ON dmarc_reports (domain, end_at DESC);

  CREATE TABLE dmarc_rows (
    id ID,
    report INT NOT NULL REFERENCES dmarc_reports(id) ON DELETE CASCADE,
    ip TEXT NOT NULL,
    n INT NOT NULL,
    disposition TEXT NOT NULL,
    dkim TEXT NOT NULL,
    spf TEXT NOT NULL,
    header_from TEXT,
    envelope_from TEXT,
    dkim_domain TEXT,
    dkim_selector TEXT,
    spf_domain TEXT,
    host TEXT
  );
  CREATE INDEX dmarc_rows_report ON dmarc_rows (report);
  CREATE INDEX dmarc_rows_ip ON dmarc_rows (ip);

  CREATE TABLE tls_reports (
    id ID,
    hash TEXT NOT NULL UNIQUE,
    org TEXT NOT NULL,
    report_id TEXT NOT NULL,
    domain TEXT NOT NULL,
    begin_at INT NOT NULL,
    end_at INT NOT NULL,
    policy_type TEXT NOT NULL,
    success INT NOT NULL,
    failure INT NOT NULL,
    failures TEXT NOT NULL,
    received_at INT NOT NULL
  );
  CREATE INDEX tls_reports_domain ON tls_reports (domain, end_at DESC);

  CREATE TABLE channels (
    id ID,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    enabled INT NOT NULL DEFAULT 1,
    digest INT NOT NULL DEFAULT 0,
    created_at INT NOT NULL,
    last_ok_at INT,
    last_error TEXT,
    last_error_at INT
  );

  CREATE TABLE rules (
    type TEXT PRIMARY KEY,
    enabled INT NOT NULL,
    severity TEXT NOT NULL,
    params TEXT NOT NULL,
    channels TEXT NOT NULL,
    muted_until INT
  ) WITHOUT ROWID;

  CREATE TABLE incidents (
    id ID,
    rule TEXT NOT NULL,
    subject TEXT NOT NULL,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    link TEXT,
    opened_at INT NOT NULL,
    updated_at INT NOT NULL,
    calm_since INT,
    resolved_at INT,
    ack_at INT,
    ack_by TEXT
  );
  CREATE INDEX incidents_open ON incidents (rule, subject) WHERE resolved_at IS NULL;
  CREATE INDEX incidents_opened ON incidents (opened_at DESC);

  CREATE TABLE notifications (
    id ID,
    at INT NOT NULL,
    channel INT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    incident INT,
    title TEXT NOT NULL,
    ok INT NOT NULL,
    error TEXT
  );
  CREATE INDEX notifications_at ON notifications (at DESC);
  CREATE TABLE dns_accounts (
    id ID,
    provider TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    zones TEXT NOT NULL DEFAULT '[]',
    created_at INT NOT NULL,
    last_ok_at INT,
    last_error TEXT,
    last_error_at INT
  );

  CREATE TABLE dns_edits (
    id ID,
    at INT NOT NULL,
    actor TEXT NOT NULL,
    account INT,
    zone TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    before TEXT NOT NULL,
    after TEXT NOT NULL,
    ttl_before INT,
    ttl INT,
    proxied_before INT,
    proxied INT
  );
  CREATE INDEX dns_edits_at ON dns_edits (at DESC);
  CREATE INDEX dns_edits_name ON dns_edits (name, type, at DESC);

  CREATE INDEX deliveries_relay ON deliveries (relay_host, last_at DESC) WHERE relay_host IS NOT NULL;

  CREATE TABLE services (
    id ID,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    enabled INT NOT NULL DEFAULT 1,
    hook TEXT NOT NULL UNIQUE,
    created_at INT NOT NULL
  );

  CREATE TABLE seen (
    ref TEXT PRIMARY KEY,
    at INT NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX seen_at ON seen (at);

  CREATE TABLE roundtrips (
    id ID,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    enabled INT NOT NULL DEFAULT 1,
    created_at INT NOT NULL
  );

  CREATE TABLE fallbacks (
    id ID,
    server TEXT NOT NULL,
    route INT NOT NULL,
    target INT NOT NULL,
    config TEXT NOT NULL,
    move TEXT,
    since INT NOT NULL,
    created_at INT NOT NULL,
    UNIQUE (server, route)
  );
`

const SQLITE_TYPES: Record<string, string> = {
  ID: 'INTEGER PRIMARY KEY',
  INT: 'INTEGER',
  NUM: 'REAL',
  NOCASE: 'COLLATE NOCASE',
}

const POSTGRES_TYPES: Record<string, string> = {
  ID: 'BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY',
  INT: 'BIGINT',
  NUM: 'DOUBLE PRECISION',
  NOCASE: '',
}

export interface Table {
  name: string
  key: string[]
}

export const TABLES: Table[] = [
  { name: 'settings', key: ['key'] },
  { name: 'users', key: ['id'] },
  { name: 'sessions', key: ['id'] },
  { name: 'tokens', key: ['id'] },
  { name: 'audit', key: ['id'] },
  { name: 'services', key: ['id'] },
  { name: 'messages', key: ['id'] },
  { name: 'deliveries', key: ['id'] },
  { name: 'events', key: ['id'] },
  { name: 'stats', key: ['ts', 'direction', 'source', 'provider', 'domain', 'status', 'category'] },
  { name: 'scans', key: ['id'] },
  { name: 'scan_stats', key: ['ts', 'action', 'outbound'] },
  { name: 'symbol_stats', key: ['ts', 'symbol'] },
  { name: 'auth_failures', key: ['id'] },
  { name: 'gauges', key: ['metric', 'dim', 'ts'] },
  { name: 'snapshots', key: ['key'] },
  { name: 'cursors', key: ['key'] },
  { name: 'logs', key: ['id'] },
  { name: 'listings', key: ['id'] },
  { name: 'domain_changes', key: ['id'] },
  { name: 'dmarc_reports', key: ['id'] },
  { name: 'dmarc_rows', key: ['id'] },
  { name: 'tls_reports', key: ['id'] },
  { name: 'channels', key: ['id'] },
  { name: 'rules', key: ['type'] },
  { name: 'incidents', key: ['id'] },
  { name: 'notifications', key: ['id'] },
  { name: 'dns_accounts', key: ['id'] },
  { name: 'dns_edits', key: ['id'] },
  { name: 'seen', key: ['ref'] },
  { name: 'roundtrips', key: ['id'] },
  { name: 'fallbacks', key: ['id'] },
]

export function schemaFor(dialect: Dialect): string {
  const types = dialect === 'sqlite' ? SQLITE_TYPES : POSTGRES_TYPES
  const text = SCHEMA.replace(/\b(ID|INT|NUM|NOCASE)\b/g, (word) => types[word]!)
  if (dialect === 'sqlite') return text
  return `${text.replaceAll(' WITHOUT ROWID', '')}\n  CREATE UNIQUE INDEX users_name ON users (lower(name));\n`
}

export const SQLITE_UPGRADES: string[] = [
  `
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    role TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
    password TEXT NOT NULL,
    totp TEXT,
    totp_step INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER
  );

  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ip TEXT,
    agent TEXT
  ) WITHOUT ROWID;

  CREATE TABLE tokens (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    hint TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    used_at INTEGER
  );

  CREATE TABLE audit (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL,
    ip TEXT
  );
  CREATE INDEX audit_at ON audit (at DESC);

  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    qid TEXT,
    ses_id TEXT,
    message_id TEXT,
    direction TEXT NOT NULL,
    status TEXT NOT NULL,
    sender TEXT,
    sender_domain TEXT,
    from_header TEXT,
    subject TEXT,
    size INTEGER,
    nrcpt INTEGER,
    service TEXT,
    client_host TEXT,
    client_ip TEXT,
    helo TEXT,
    user TEXT,
    tls TEXT,
    action TEXT,
    score REAL,
    required REAL,
    scan INTEGER,
    parent INTEGER,
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL,
    closed_at INTEGER
  );
  CREATE INDEX messages_qid ON messages (qid, first_at DESC) WHERE qid IS NOT NULL;
  CREATE INDEX messages_mid ON messages (message_id) WHERE message_id IS NOT NULL;
  CREATE INDEX messages_ses ON messages (ses_id) WHERE ses_id IS NOT NULL;
  CREATE INDEX messages_first ON messages (first_at DESC);
  CREATE INDEX messages_user ON messages (user, first_at) WHERE user IS NOT NULL;

  CREATE TABLE deliveries (
    id INTEGER PRIMARY KEY,
    message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    source TEXT NOT NULL,
    direction TEXT NOT NULL,
    status TEXT NOT NULL,
    own_domain TEXT,
    rcpt TEXT NOT NULL,
    rcpt_domain TEXT,
    orig_to TEXT,
    provider TEXT NOT NULL,
    relay_host TEXT,
    relay_ip TEXT,
    relay_port INTEGER,
    dsn TEXT,
    code INTEGER,
    response TEXT,
    category TEXT,
    kind TEXT,
    delay REAL,
    delay_a REAL,
    delay_b REAL,
    delay_c REAL,
    delay_d REAL,
    attempts INTEGER NOT NULL DEFAULT 0,
    tls_protocol TEXT,
    tls_cipher TEXT,
    tls_trust TEXT,
    ses_id TEXT,
    complaint_at INTEGER,
    opened_at INTEGER,
    clicked_at INTEGER,
    ack_at INTEGER,
    ack_by TEXT,
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL
  );
  CREATE INDEX deliveries_message ON deliveries (message);
  CREATE INDEX deliveries_last ON deliveries (last_at DESC, id DESC);
  CREATE INDEX deliveries_status ON deliveries (status, last_at DESC);
  CREATE INDEX deliveries_direction ON deliveries (direction, last_at DESC);
  CREATE INDEX deliveries_rcpt ON deliveries (rcpt, last_at DESC);
  CREATE INDEX deliveries_open_bounces ON deliveries (last_at DESC) WHERE status IN ('bounced', 'expired') AND ack_at IS NULL;
  CREATE INDEX deliveries_ses ON deliveries (ses_id) WHERE ses_id IS NOT NULL;

  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    message INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    delivery INTEGER,
    at INTEGER NOT NULL,
    type TEXT NOT NULL,
    text TEXT,
    data TEXT
  );
  CREATE INDEX events_message ON events (message, at);

  CREATE TABLE stats (
    ts INTEGER NOT NULL,
    direction TEXT NOT NULL,
    source TEXT NOT NULL,
    provider TEXT NOT NULL,
    domain TEXT NOT NULL,
    status TEXT NOT NULL,
    category TEXT NOT NULL,
    n INTEGER NOT NULL,
    delay_sum REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (ts, direction, source, provider, domain, status, category)
  ) WITHOUT ROWID;

  CREATE TABLE scans (
    id INTEGER PRIMARY KEY,
    hash TEXT NOT NULL UNIQUE,
    message INTEGER,
    message_id TEXT,
    at INTEGER NOT NULL,
    action TEXT NOT NULL,
    score REAL NOT NULL,
    required REAL,
    sender TEXT,
    from_header TEXT,
    rcpt TEXT,
    ip TEXT,
    user TEXT,
    subject TEXT,
    size INTEGER,
    duration REAL,
    symbols TEXT NOT NULL
  );
  CREATE INDEX scans_at ON scans (at DESC);
  CREATE INDEX scans_action ON scans (action, at DESC);
  CREATE INDEX scans_mid ON scans (message_id) WHERE message IS NULL;

  CREATE TABLE scan_stats (
    ts INTEGER NOT NULL,
    action TEXT NOT NULL,
    outbound INTEGER NOT NULL,
    n INTEGER NOT NULL,
    score_sum REAL NOT NULL,
    duration_sum REAL NOT NULL,
    PRIMARY KEY (ts, action, outbound)
  ) WITHOUT ROWID;

  CREATE TABLE symbol_stats (
    ts INTEGER NOT NULL,
    symbol TEXT NOT NULL,
    n INTEGER NOT NULL,
    score_sum REAL NOT NULL,
    spam INTEGER NOT NULL,
    PRIMARY KEY (ts, symbol)
  ) WITHOUT ROWID;

  CREATE TABLE auth_failures (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    service TEXT NOT NULL,
    ip TEXT NOT NULL,
    host TEXT,
    method TEXT,
    user TEXT
  );
  CREATE INDEX auth_failures_at ON auth_failures (at DESC);

  CREATE TABLE gauges (
    metric TEXT NOT NULL,
    dim TEXT NOT NULL,
    ts INTEGER NOT NULL,
    value REAL NOT NULL,
    PRIMARY KEY (metric, dim, ts)
  ) WITHOUT ROWID;

  CREATE TABLE snapshots (
    key TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    data TEXT NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE cursors (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    at INTEGER NOT NULL
  ) WITHOUT ROWID;

  CREATE TABLE logs (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    service TEXT NOT NULL,
    program TEXT NOT NULL,
    priority TEXT NOT NULL,
    qid TEXT,
    message TEXT NOT NULL
  );
  CREATE INDEX logs_service ON logs (service, at DESC, id DESC);
  CREATE INDEX logs_at ON logs (at DESC, id DESC);
  CREATE INDEX logs_qid ON logs (qid, id) WHERE qid IS NOT NULL;

  CREATE TABLE listings (
    id INTEGER PRIMARY KEY,
    target TEXT NOT NULL,
    list TEXT NOT NULL,
    code TEXT NOT NULL,
    reason TEXT,
    first_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL,
    cleared_at INTEGER
  );
  CREATE INDEX listings_open ON listings (target, list) WHERE cleared_at IS NULL;

  CREATE TABLE domain_changes (
    id INTEGER PRIMARY KEY,
    domain TEXT NOT NULL,
    at INTEGER NOT NULL,
    record TEXT NOT NULL,
    before TEXT,
    after TEXT
  );
  CREATE INDEX domain_changes_domain ON domain_changes (domain, at DESC);

  CREATE TABLE dmarc_reports (
    id INTEGER PRIMARY KEY,
    hash TEXT NOT NULL UNIQUE,
    org TEXT NOT NULL,
    report_id TEXT NOT NULL,
    domain TEXT NOT NULL,
    begin_at INTEGER NOT NULL,
    end_at INTEGER NOT NULL,
    policy TEXT NOT NULL,
    received_at INTEGER NOT NULL
  );
  CREATE INDEX dmarc_reports_domain ON dmarc_reports (domain, end_at DESC);

  CREATE TABLE dmarc_rows (
    id INTEGER PRIMARY KEY,
    report INTEGER NOT NULL REFERENCES dmarc_reports(id) ON DELETE CASCADE,
    ip TEXT NOT NULL,
    n INTEGER NOT NULL,
    disposition TEXT NOT NULL,
    dkim TEXT NOT NULL,
    spf TEXT NOT NULL,
    header_from TEXT,
    envelope_from TEXT,
    dkim_domain TEXT,
    dkim_selector TEXT,
    spf_domain TEXT,
    host TEXT
  );
  CREATE INDEX dmarc_rows_report ON dmarc_rows (report);
  CREATE INDEX dmarc_rows_ip ON dmarc_rows (ip);

  CREATE TABLE tls_reports (
    id INTEGER PRIMARY KEY,
    hash TEXT NOT NULL UNIQUE,
    org TEXT NOT NULL,
    report_id TEXT NOT NULL,
    domain TEXT NOT NULL,
    begin_at INTEGER NOT NULL,
    end_at INTEGER NOT NULL,
    policy_type TEXT NOT NULL,
    success INTEGER NOT NULL,
    failure INTEGER NOT NULL,
    failures TEXT NOT NULL,
    received_at INTEGER NOT NULL
  );
  CREATE INDEX tls_reports_domain ON tls_reports (domain, end_at DESC);

  CREATE TABLE channels (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    digest INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_ok_at INTEGER,
    last_error TEXT,
    last_error_at INTEGER
  );

  CREATE TABLE rules (
    type TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL,
    severity TEXT NOT NULL,
    params TEXT NOT NULL,
    channels TEXT NOT NULL,
    muted_until INTEGER
  ) WITHOUT ROWID;

  CREATE TABLE incidents (
    id INTEGER PRIMARY KEY,
    rule TEXT NOT NULL,
    subject TEXT NOT NULL,
    severity TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    link TEXT,
    opened_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    calm_since INTEGER,
    resolved_at INTEGER,
    ack_at INTEGER,
    ack_by TEXT
  );
  CREATE INDEX incidents_open ON incidents (rule, subject) WHERE resolved_at IS NULL;
  CREATE INDEX incidents_opened ON incidents (opened_at DESC);

  CREATE TABLE notifications (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    channel INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
    incident INTEGER,
    title TEXT NOT NULL,
    ok INTEGER NOT NULL,
    error TEXT
  );
  CREATE INDEX notifications_at ON notifications (at DESC);
  `,
  `
  CREATE TABLE dns_accounts (
    id INTEGER PRIMARY KEY,
    provider TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    zones TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    last_ok_at INTEGER,
    last_error TEXT,
    last_error_at INTEGER
  );

  CREATE TABLE dns_edits (
    id INTEGER PRIMARY KEY,
    at INTEGER NOT NULL,
    actor TEXT NOT NULL,
    account INTEGER,
    zone TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    before TEXT NOT NULL,
    after TEXT NOT NULL,
    ttl_before INTEGER,
    ttl INTEGER,
    proxied_before INTEGER,
    proxied INTEGER
  );
  CREATE INDEX dns_edits_at ON dns_edits (at DESC);
  CREATE INDEX dns_edits_name ON dns_edits (name, type, at DESC);

  CREATE INDEX deliveries_relay ON deliveries (relay_host, last_at DESC) WHERE relay_host IS NOT NULL;

  DELETE FROM snapshots WHERE key IN ('domains', 'mailboxes', 'server') OR key LIKE 'domain.%';
  `,
  `
  DROP INDEX messages_ses;
  DROP INDEX messages_user;
  DROP INDEX deliveries_ses;

  ALTER TABLE users ADD COLUMN language TEXT;
  ALTER TABLE sessions RENAME COLUMN user TO account;
  ALTER TABLE messages RENAME COLUMN ses_id TO remote_id;
  ALTER TABLE messages RENAME COLUMN user TO login;
  ALTER TABLE messages ADD COLUMN via TEXT;
  ALTER TABLE deliveries RENAME COLUMN ses_id TO remote_id;
  ALTER TABLE deliveries ADD COLUMN via TEXT;
  ALTER TABLE deliveries ADD COLUMN account INTEGER;
  ALTER TABLE scans RENAME COLUMN user TO login;
  ALTER TABLE scans ADD COLUMN sender_domain TEXT;
  ALTER TABLE auth_failures RENAME COLUMN user TO login;

  UPDATE messages SET source = 'server' WHERE source = 'mailcow';
  UPDATE messages SET via = 'ses' WHERE remote_id IS NOT NULL;
  UPDATE deliveries SET source = 'server' WHERE source = 'mailcow';
  UPDATE deliveries SET via = 'ses', account = 1 WHERE remote_id IS NOT NULL;
  UPDATE cursors SET key = 'service.1.event' WHERE key = 'ses.last_event';
  UPDATE stats SET source = 'server' WHERE source = 'mailcow';
  UPDATE scans SET sender_domain = lower(substr(sender, instr(sender, '@') + 1)) WHERE sender LIKE '%@%';
  DELETE FROM snapshots WHERE key LIKE 'domain.%' OR key LIKE 'ses.%' OR key IN ('server', 'mailcow.writable', 'mailcow.policy');
  UPDATE gauges SET metric = 'service.used', dim = '1' WHERE metric = 'ses.sent24h';
  UPDATE gauges SET metric = 'service.bounce_rate', dim = '1' WHERE metric = 'ses.bounce_rate';
  UPDATE gauges SET metric = 'service.complaint_rate', dim = '1' WHERE metric = 'ses.complaint_rate';
  UPDATE rules SET type = 'service' || substr(type, 4) WHERE type LIKE 'ses\\_%' ESCAPE '\\';
  UPDATE incidents SET resolved_at = updated_at WHERE rule LIKE 'ses\\_%' ESCAPE '\\' AND resolved_at IS NULL;
  UPDATE incidents SET rule = 'service' || substr(rule, 4) WHERE rule LIKE 'ses\\_%' ESCAPE '\\';

  CREATE INDEX messages_remote ON messages (remote_id) WHERE remote_id IS NOT NULL;
  CREATE INDEX messages_login ON messages (login, first_at) WHERE login IS NOT NULL;
  CREATE INDEX deliveries_via ON deliveries (via, last_at DESC) WHERE via IS NOT NULL;
  CREATE INDEX deliveries_remote ON deliveries (remote_id) WHERE remote_id IS NOT NULL;

  CREATE TABLE services (
    id INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    hook TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE seen (
    ref TEXT PRIMARY KEY,
    at INTEGER NOT NULL
  ) WITHOUT ROWID;
  CREATE INDEX seen_at ON seen (at);
  `,
  `
  CREATE TABLE roundtrips (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE fallbacks (
    id INTEGER PRIMARY KEY,
    server TEXT NOT NULL,
    route INTEGER NOT NULL,
    target INTEGER NOT NULL,
    config TEXT NOT NULL,
    move TEXT,
    since INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (server, route)
  );
  `,
]

export const POSTGRES_UPGRADES: Record<number, string> = {
  4: `
  CREATE TABLE roundtrips (
    id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    name TEXT NOT NULL,
    config TEXT NOT NULL,
    enabled BIGINT NOT NULL DEFAULT 1,
    created_at BIGINT NOT NULL
  );

  CREATE TABLE fallbacks (
    id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    server TEXT NOT NULL,
    route BIGINT NOT NULL,
    target BIGINT NOT NULL,
    config TEXT NOT NULL,
    move TEXT,
    since BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    UNIQUE (server, route)
  );
  `,
}
