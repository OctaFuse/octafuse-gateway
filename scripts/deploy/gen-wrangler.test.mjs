import assert from "node:assert/strict";
import test from "node:test";
import {
	customDomainRoutes,
	parseCustomDomains,
	primaryCustomDomain,
	collectProxyRuntimeVars,
	collectAdminRuntimeVars,
} from "./gen-wrangler.mjs";

test("parseCustomDomains splits comma-separated hosts", () => {
	assert.deepEqual(parseCustomDomains("a.example.com,b.example.com"), [
		"a.example.com",
		"b.example.com",
	]);
});

test("parseCustomDomains trims whitespace and drops empty tokens", () => {
	assert.deepEqual(
		parseCustomDomains(" a.example.com , , b.example.com "),
		["a.example.com", "b.example.com"],
	);
});

test("parseCustomDomains de-dupes case-insensitively and keeps first spelling", () => {
	assert.deepEqual(
		parseCustomDomains("Api.example.com,api.example.com,API.example.com"),
		["Api.example.com"],
	);
});

test("parseCustomDomains treats empty or non-string as no hosts", () => {
	assert.deepEqual(parseCustomDomains(""), []);
	assert.deepEqual(parseCustomDomains("   "), []);
	assert.deepEqual(parseCustomDomains(" , , "), []);
	assert.deepEqual(parseCustomDomains(undefined), []);
});

test("primaryCustomDomain is the first parsed host", () => {
	assert.equal(primaryCustomDomain("a.example.com,b.example.com"), "a.example.com");
	assert.equal(primaryCustomDomain(""), "");
});

test("customDomainRoutes returns undefined when empty", () => {
	assert.equal(customDomainRoutes(""), undefined);
	assert.equal(customDomainRoutes("  ,  "), undefined);
	assert.equal(customDomainRoutes(undefined), undefined);
});

test("customDomainRoutes emits one custom_domain route per host", () => {
	assert.deepEqual(customDomainRoutes("a.example.com, b.example.com"), [
		{ pattern: "a.example.com", custom_domain: true },
		{ pattern: "b.example.com", custom_domain: true },
	]);
});

test("customDomainRoutes still accepts a single hostname", () => {
	assert.deepEqual(customDomainRoutes("api.example.com"), [
		{ pattern: "api.example.com", custom_domain: true },
	]);
});

test("collectProxyRuntimeVars omits empty keys", () => {
	assert.equal(collectProxyRuntimeVars({}), undefined);
	assert.equal(
		collectProxyRuntimeVars({ STREAM_IDLE_TIMEOUT_MS: "  " }),
		undefined,
	);
});

test("collectProxyRuntimeVars keeps trimmed positive overrides", () => {
	assert.deepEqual(
		collectProxyRuntimeVars({
			STREAM_FIRST_CHUNK_TIMEOUT_MS: " 180000 ",
			STREAM_IDLE_TIMEOUT_MS: "80000",
			USAGE_SAFETY_TIMEOUT_MS: "",
			IMAGE_TIMEOUT_MS: " 700000 ",
			ASR_TIMEOUT_MS: "90000",
			TTS_TIMEOUT_MS: "150000",
			EMBEDDING_TIMEOUT_MS: " 45000 ",
			UNRELATED: "1",
		}),
		{
			STREAM_FIRST_CHUNK_TIMEOUT_MS: "180000",
			STREAM_IDLE_TIMEOUT_MS: "80000",
			IMAGE_TIMEOUT_MS: "700000",
			ASR_TIMEOUT_MS: "90000",
			TTS_TIMEOUT_MS: "150000",
			EMBEDDING_TIMEOUT_MS: "45000",
		},
	);
});


test("Admin runtime vars include MCP origins and omit obsolete credential configuration", () => {
	assert.equal(collectAdminRuntimeVars({}), undefined);
	assert.equal(collectAdminRuntimeVars({ GATEWAY_PROXY_URL: "  " }), undefined);
	assert.equal(collectAdminRuntimeVars({ MCP_ADMIN_ENABLED_MODULES: "" }), undefined);
	assert.deepEqual(collectAdminRuntimeVars({ GATEWAY_PROXY_URL: " https://gateway.example/prefix/ ", ADMIN_PASSWORD: "private" }), { GATEWAY_PROXY_URL: "https://gateway.example/prefix/" });
	assert.deepEqual(collectAdminRuntimeVars({
		MCP_ADMIN_ENABLED: " false ", MCP_ADMIN_ENABLED_MODULES: "models,routes", MCP_ADMIN_ALLOWED_ORIGINS: "https://admin.example.com",
		MCP_ADMIN_CREDENTIAL_REFS: '{"primary":"PROVIDER_TOKEN"}', MCP_ADMIN_SERVER_CONNECTION_REFS: '{"search":"SEARCH_CONNECTION"}',
		PROVIDER_TOKEN: "private-token", SEARCH_CONNECTION: '{"url":"https://example.com/private","authHeaders":{"Authorization":"private"}}',
	}), {
		MCP_ADMIN_ALLOWED_ORIGINS: "https://admin.example.com",
	});
});
