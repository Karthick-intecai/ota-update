-- Phase 3.1 goal 4: session updates. The highest seq of a session wins (ReplacingMergeTree(seq)).
CREATE TABLE IF NOT EXISTS sessions
(
    org_id          UUID,
    project_id      UUID,
    app_id          UUID,
    session_id      String,
    seq             UInt32,
    status          LowCardinality(String),
    started_at      DateTime64(3, 'UTC'),
    duration_ms     UInt64,
    errors          UInt32,
    received_at     DateTime64(3, 'UTC'),
    platform        LowCardinality(String),
    native_version  String,
    native_build    String,
    runtime_version String,
    update_id       String,
    channel         String,
    install_id      String,
    identity_source LowCardinality(String)
)
ENGINE = ReplacingMergeTree(seq)
PARTITION BY toYYYYMM(started_at)
ORDER BY (org_id, app_id, session_id)
TTL toDateTime(started_at) + INTERVAL 30 DAY
