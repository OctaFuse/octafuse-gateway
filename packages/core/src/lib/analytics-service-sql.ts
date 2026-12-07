/** REST engines and MCP server slugs are recorded in provider_model_name.
 * For model traffic this column is an upstream model, not an account dimension. */
export const ANALYTICS_SERVICE_SQL =
	"CASE WHEN rl.provider_id IN ('octafuse-tools', 'octafuse-mcp') THEN COALESCE(rl.provider_model_name, '') END";
