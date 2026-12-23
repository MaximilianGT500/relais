export const MIGRATIONS: string[] = [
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
]
