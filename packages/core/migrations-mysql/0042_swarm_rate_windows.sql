CREATE TABLE IF NOT EXISTS swarm_rate_windows (
    subject varchar(256) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    times_json longtext NOT NULL,
    touched_at datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX swarm_rate_windows_touched_idx (touched_at)
) ENGINE=InnoDB;
