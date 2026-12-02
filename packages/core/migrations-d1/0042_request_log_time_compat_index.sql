-- Add an index for mixed legacy UTC/ISO reads without rewriting any log row.
CREATE INDEX IF NOT EXISTS idx_request_logs_utc_created_at
ON api_key_request_logs (strftime('%Y-%m-%dT%H:%M:%fZ', created_at));
