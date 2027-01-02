ALTER TABLE mcp_servers
	ADD COLUMN upstream_oauth LONGTEXT NULL,
	ADD COLUMN upstream_oauth_revision VARCHAR(48) NULL;
