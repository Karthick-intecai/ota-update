-- Phase 3.1 §12: crash, error, ANR, hang and message events. One row per event id: retries
-- collapse (ReplacingMergeTree; reads use FINAL). Every row has org_id and every read filters on it.
CREATE TABLE IF NOT EXISTS events
(
    org_id          UUID,
    project_id      UUID,
    app_id          UUID,
    event_id        UUID,
    type            LowCardinality(String),
    level           LowCardinality(String),
    timestamp       DateTime64(3, 'UTC'),
    received_at     DateTime64(3, 'UTC'),
    platform        LowCardinality(String),
    native_version  String,
    native_build    String,
    runtime_version String,
    update_id       String,
    channel         String,
    install_id      String,
    identity_source LowCardinality(String),
    exception_type  String,
    exception_value String,
    mechanism       LowCardinality(String),
    handled         UInt8,
    message         String,
    payload         String CODEC(ZSTD(3))
)
ENGINE = ReplacingMergeTree(received_at)
PARTITION BY toYYYYMM(timestamp)
ORDER BY (org_id, app_id, timestamp, event_id)
TTL toDateTime(timestamp) + INTERVAL 30 DAY
