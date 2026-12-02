import { sql } from 'drizzle-orm';
import { pgTable, text, timestamp, integer, numeric, real, boolean, primaryKey, uniqueIndex, check } from 'drizzle-orm/pg-core';

export const usersTable = pgTable(
	'users',
	{
		id: text('id').primaryKey(),
		/**
		 * 在 `external_system` 命名空间内唯一（含 internal 用户，即 `external_system IS NULL`）；
		 * 由两条 partial unique index 落实，见表选项末尾。
		 */
		email: text('email').notNull(),
		budgetMax: numeric('budget_max', { precision: 18, scale: 6 }),
		budgetBase: numeric('budget_base', { precision: 18, scale: 6 }).notNull().default('0'),
		budgetSpent: numeric('budget_spent', { precision: 18, scale: 6 }).notNull().default('0'),
		budgetPeriod: text('budget_period').notNull().default('none'),
		budgetResetAt: timestamp('budget_reset_at', { withTimezone: true, mode: 'string' }),
		walletGranted: numeric('wallet_granted', { precision: 18, scale: 6 }).notNull().default('0'),
		walletSpent: numeric('wallet_spent', { precision: 18, scale: 6 }).notNull().default('0'),
		status: text('status').notNull().default('active'),
		metadata: text('metadata'),
		/** JSON：`{ rpm?: number }`；NULL = 该用户所有 Key 合计不限 */
		rateLimit: text('rate_limit'),
		/** `{ "<models.id>": factor }` JSON；NULL 表示无用户级 Charged 折扣 */
		chargedCostFactors: text('charged_cost_factors'),
		/** 上游命名空间（产品/租户），与 external_user_id 成对做幂等；纯网关用户二者皆空。 */
		externalSystem: text('external_system'),
		externalUserId: text('external_user_id'),
		createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
		updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
	},
	(t) => [
		uniqueIndex('uk_users_external_system_user_id').on(t.externalSystem, t.externalUserId),
		uniqueIndex('uk_users_external_system_email')
			.on(t.externalSystem, t.email)
			.where(sql`external_system IS NOT NULL`),
		uniqueIndex('uk_users_internal_email')
			.on(t.email)
			.where(sql`external_system IS NULL`),
		check(
			'users_external_pair_chk',
			sql`(external_system IS NULL AND external_user_id IS NULL) OR (external_system IS NOT NULL AND external_user_id IS NOT NULL)`
		),
		check(
			'users_external_system_nonempty_chk',
			sql`external_system IS NULL OR length(external_system) > 0`
		),
	]
);

export const apiKeysTable = pgTable('api_keys', {
	id: text('id').primaryKey(),
	key: text('key').notNull(),
	userId: text('user_id').notNull(),
	name: text('name'),
	status: text('status').notNull().default('active'),
	metadata: text('metadata'),
	lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'string' }),
	/** JSON：`{ rpm?: number }`；NULL = 不限 */
	rateLimit: text('rate_limit'),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
});

export const providersTable = pgTable(
	'providers',
	{
		id: text('id').primaryKey(),
		name: text('name').notNull(),
		/** 导入模板英文名、`__custom__`，或空字符串（尚未分类）。与 name 联合唯一。 */
		kind: text('kind').notNull().default(''),
		/** JSON: `{ openai?: { base?, endpoints? }, … }` */
		endpoints: text('endpoints'),
		/** 该上游账号唯一 API Key */
		apiKey: text('api_key').notNull().default(''),
		/** `active` | `disabled` */
		status: text('status').notNull().default('active'),
		/** Operator note. Catalog introductions are resolved from static presets. */
		note: text('note'),
		/** JSON: `{ "<protocol>": { headers?, body? } }`，按协议分组的默认 custom_params，无 force_override。 */
		customParams: text('custom_params'),
		createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
	},
	(t) => [uniqueIndex('uk_providers_name_kind').on(t.name, t.kind)]
);

export const modelsTable = pgTable('models', {
	id: text('id').primaryKey(),
	displayName: text('display_name'),
	vendor: text('vendor').notNull().default('other'),
	contextWindow: integer('context_window'),
	/** Chat completion max output tokens; NULL for image-generation models. */
	maxTokens: integer('max_tokens').default(8192),
	pricingProfile: text('pricing_profile'),
	/** Operator note. Catalog introductions are resolved from static presets. */
	note: text('note'),
	metadata: text('metadata'),
	inputModalities: text('input_modalities'),
	outputModalities: text('output_modalities'),
	releasedAt: text('released_at'),
	/** 路由策略配置 JSON；NULL=使用全局/代码默认 */
	routePolicy: text('route_policy'),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
});

export const routePoolsTable = pgTable('route_pools', {
	id: text('id').primaryKey(),
	modelId: text('model_id').notNull(),
	routeGroup: text('route_group').notNull().default('default'),
	name: text('name').notNull(),
	strategy: text('strategy'),
	/** JSON map: {"10":"hash_affinity","0":"weight_priority"} — per-priority-tier overrides */
	tierStrategies: text('tier_strategies'),
	stickyEnabled: boolean('sticky_enabled').notNull().default(false),
	stickyIdleTtlSeconds: integer('sticky_idle_ttl_seconds').notNull().default(3600),
	/** Bumped on sticky config change to invalidate existing bindings */
	stickyEpoch: integer('sticky_epoch').notNull().default(0),
	status: text('status').notNull().default('active'),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
});

export const routePoolStickyBindingsTable = pgTable('route_pool_sticky_bindings', {
	routePoolId: text('route_pool_id').notNull(),
	affinityHash: text('affinity_hash').notNull(),
	routeTargetId: text('route_target_id').notNull(),
	bindingToken: text('binding_token').notNull(),
	poolEpoch: integer('pool_epoch').notNull().default(0),
	expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
	affinityKey: text('affinity_key'),
});

export const modelSurfacesTable = pgTable('model_surfaces', {
	id: text('id').primaryKey(),
	modelId: text('model_id').notNull(),
	routeGroup: text('route_group').notNull().default('default'),
	requestProtocol: text('request_protocol').notNull(),
	requestOperation: text('request_operation').notNull().default('*'),
	routePoolId: text('route_pool_id').notNull(),
	status: text('status').notNull().default('active'),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
});

export const modelRoutesTable = pgTable('model_routes', {
	id: text('id').primaryKey(),
	modelId: text('model_id').notNull(),
	providerId: text('provider_id').notNull(),
	providerModelName: text('provider_model_name').notNull(),
	priority: integer('priority').notNull().default(0),
	status: text('status').notNull().default('active'),
	routeGroup: text('route_group').notNull().default('default'),
	/** 同 priority 层内权重 */
	weight: integer('weight').notNull().default(1),
	priceOverride: text('price_override'),
	customParams: text('custom_params'),
	upstreamProtocol: text('upstream_protocol').notNull().default('openai'),
	routePoolId: text('route_pool_id'),
	upstreamOperation: text('upstream_operation').notNull().default('*'),
	adapter: text('adapter').notNull().default('passthrough'),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
});

export const apiKeyRequestLogsTable = pgTable('api_key_request_logs', {
	id: text('id').primaryKey(),
	userId: text('user_id'),
	apiKeyId: text('api_key_id'),
	/** 访问令牌调用（OAuth）：此时 api_key_id 为空 */
	oauthAccessTokenId: text('oauth_access_token_id'),
	userEmail: text('user_email'),
	modelId: text('model_id'),
	providerId: text('provider_id'),
	providerModelName: text('provider_model_name'),
	modelName: text('model_name'),
	providerName: text('provider_name'),
	requestBody: text('request_body'),
	upstreamRequestBody: text('upstream_request_body'),
	requestProtocol: text('request_protocol'),
	requestOperation: text('request_operation'),
	upstreamProtocol: text('upstream_protocol').notNull().default('openai'),
	upstreamOperation: text('upstream_operation'),
	modelSurfaceId: text('model_surface_id'),
	routePoolId: text('route_pool_id'),
	routeTargetId: text('route_target_id'),
	adapter: text('adapter'),
	routeTrace: text('route_trace'),
	inputTokens: integer('input_tokens').notNull().default(0),
	outputTokens: integer('output_tokens').notNull().default(0),
	cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
	cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
	reasoningTokens: integer('reasoning_tokens').notNull().default(0),
	totalTokens: integer('total_tokens').notNull().default(0),
	meteredCost: numeric('metered_cost', { precision: 18, scale: 6 }).notNull().default('0'),
	standardCost: numeric('standard_cost', { precision: 18, scale: 6 }).notNull().default('0'),
	chargedCost: numeric('charged_cost', { precision: 18, scale: 6 }).notNull().default('0'),
	chargedWalletCost: numeric('charged_wallet_cost', { precision: 18, scale: 6 }).notNull().default('0'),
	routeGroup: text('route_group').notNull().default('default'),
	status: text('status').notNull().default('success'),
	latencyMs: integer('latency_ms'),
	gatewayOverheadMs: integer('gateway_overhead_ms'),
	upstreamResponseMs: integer('upstream_response_ms'),
	finalUpstreamHeadersMs: integer('final_upstream_headers_ms'),
	firstReasoningTokenMs: integer('first_reasoning_token_ms'),
	firstTokenMs: integer('first_token_ms'),
	streamDurationMs: integer('stream_duration_ms'),
	upstreamAttemptCount: integer('upstream_attempt_count'),
	upstreamFailoverCount: integer('upstream_failover_count'),
	timingMetadata: text('timing_metadata'),
	errorMessage: text('error_message'),
	rawUsage: text('raw_usage'),
	/** 计费审计 JSON 字符串；结构见 `db/pricing-audit.ts` */
	pricingAudit: text('pricing_audit'),
	providerKeyId: text('provider_key_id'),
	providerKeyLabel: text('provider_key_label'),
	providerKeyFingerprint: text('provider_key_fingerprint'),
	upstreamRequestId: text('upstream_request_id'),
	upstreamMessageId: text('upstream_message_id'),
	billingKind: text('billing_kind'),
	inputImageCount: integer('input_image_count').notNull().default(0),
	outputImageCount: integer('output_image_count').notNull().default(0),
	audioDurationSeconds: real('audio_duration_seconds'),
	audioCharacters: integer('audio_characters'),
	ingressHost: text('ingress_host'),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
});

export const systemConfigTable = pgTable('system_config', {
	key: text('key').primaryKey(),
	value: text('value').notNull(),
	description: text('description'),
	updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
});

/** 用户维度审计：预算、资料等；扩展载荷见 `change_payload`。 */
export const userAuditLogsTable = pgTable('user_audit_logs', {
	id: text('id').primaryKey(),
	userId: text('user_id'),
	apiKeyId: text('api_key_id'),
	eventType: text('event_type').notNull(),
	actorType: text('actor_type').notNull().default('system'),
	requestLogId: text('request_log_id'),
	changePayload: text('change_payload'),
	beforeUserSnapshot: text('before_user_snapshot'),
	afterUserSnapshot: text('after_user_snapshot'),
	changedFields: text('changed_fields'),
	correlationId: text('correlation_id'),
	source: text('source'),
	actorId: text('actor_id'),
	reasonCode: text('reason_code'),
	reasonText: text('reason_text'),
	dedupKey: text('dedup_key'),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
});

export const adminApiKeysTable = pgTable('admin_api_keys', {
	id: text('id').primaryKey(),
	name: text('name').notNull().unique(),
	description: text('description'),
	secretKey: text('secret_key').notNull().unique(),
	keyPrefix: text('key_prefix').notNull(),
	permissionsJson: text('permissions_json').notNull().default('[]'),
	status: text('status').notNull().default('active'),
	lastUsedAt: timestamp('last_used_at', { withTimezone: true, mode: 'string' }),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
	updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
	revokedAt: timestamp('revoked_at', { withTimezone: true, mode: 'string' }),
});

export const adminRolesTable = pgTable('admin_roles', {
	id: text('id').primaryKey(),
	roleKey: text('role_key').notNull().unique(),
	name: text('name').notNull(),
	builtin: boolean('is_builtin').notNull().default(false),
	canManageRbac: boolean('can_manage_rbac').notNull().default(false),
	status: text('status').notNull().default('active'),
	version: integer('version').notNull().default(0),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql`CURRENT_TIMESTAMP`),
	updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const adminUsersTable = pgTable('admin_users', {
	id: text('id').primaryKey(),
	username: text('username').notNull().unique(),
	displayName: text('display_name'),
	passwordHash: text('password_hash').notNull(),
	roleId: text('role_id').notNull().references(() => adminRolesTable.id, { onDelete: 'restrict' }),
	status: text('status').notNull().default('active'),
	version: integer('version').notNull().default(0),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql`CURRENT_TIMESTAMP`),
	updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const adminRolePermissionsTable = pgTable('admin_role_permissions', {
	roleId: text('role_id').notNull().references(() => adminRolesTable.id, { onDelete: 'cascade' }),
	permission: text('perm_code').notNull(),
	grantedAt: timestamp('granted_at', { withTimezone: true, mode: 'string' }).notNull().default(sql`CURRENT_TIMESTAMP`),
	grantedBy: text('granted_by').notNull(),
}, (row) => [primaryKey({ columns: [row.roleId, row.permission] })]);

export const adminRbacAuditTable = pgTable('admin_rbac_audit', {
	id: text('id').primaryKey(),
	actorId: text('actor_id').notNull(),
	action: text('action').notNull(),
	targetType: text('target_type').notNull(),
	targetId: text('target_id').notNull(),
	detail: text('detail').notNull(),
	result: text('result').notNull(),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().default(sql`CURRENT_TIMESTAMP`),
});

export const adminSessionsTable = pgTable('admin_sessions', {
	adminUserId: text('admin_user_id').references(() => adminUsersTable.id),
	tokenHash: text('token_hash').primaryKey(),
	username: text('username').notNull(),
	createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull(),
	expiresAt: timestamp('expires_at', { withTimezone: true, mode: 'string' }).notNull(),
});

export const pgCoreSchema = {
	usersTable,
	apiKeysTable,
	providersTable,
	modelsTable,
	routePoolsTable,
	modelSurfacesTable,
	modelRoutesTable,
	apiKeyRequestLogsTable,
	systemConfigTable,
	userAuditLogsTable,
	adminApiKeysTable,
	adminSessionsTable,
	adminRolesTable,
	adminUsersTable,
	adminRolePermissionsTable,
	adminRbacAuditTable,
};
