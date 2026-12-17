-- Shared trailing-window RPM counters for opt-in Swarm deployments only.
CREATE TABLE IF NOT EXISTS octafuse_gateway.swarm_rate_windows (
    subject text PRIMARY KEY,
    times bigint[] NOT NULL DEFAULT '{}',
    touched_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS swarm_rate_windows_touched_idx ON octafuse_gateway.swarm_rate_windows (touched_at);
