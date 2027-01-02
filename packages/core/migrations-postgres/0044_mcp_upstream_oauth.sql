SET search_path TO octafuse_gateway;

ALTER TABLE mcp_servers
	ADD COLUMN upstream_oauth TEXT,
	ADD COLUMN upstream_oauth_revision TEXT;
