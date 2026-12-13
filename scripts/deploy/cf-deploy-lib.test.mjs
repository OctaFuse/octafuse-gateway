import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { printDownstreamHints, runNpmWithEnv, runWrangler } from "./cf-deploy-lib.mjs";

test("runWrangler starts the local CLI and captures its version", () => {
	const { stdout } = runWrangler(["--version"], {
		capture: true,
		env: {
			WRANGLER_SEND_METRICS: "false",
		},
	});

	assert.match(stdout.trim(), /^\d+\.\d+\.\d+$/);
});

test("runNpmWithEnv starts npm without a platform-specific shim", () => {
	assert.doesNotThrow(() => runNpmWithEnv({}, ["--version"]));
});

test("bootstrap directs each client to a scoped integration key", (t) => {
	const output = [];
	t.mock.method(console, "log", (line) => output.push(line));
	printDownstreamHints({
		proxyUrl: "https://proxy.example.com",
		adminUrl: "https://admin.example.com",
	});
	const hints = output.join("\n");
	assert.match(hints, /GATEWAY_URL=https:\/\/proxy\.example\.com/);
	assert.match(hints, /GATEWAY_MASTER_URL=https:\/\/admin\.example\.com/);
	assert.match(hints, /System → Integration Keys/);
	assert.match(hints, /GATEWAY_MASTER_KEY/);
	assert.doesNotMatch(hints, /system_config\.MASTER_KEY|--show-master-key|GATEWAY_MASTER_KEY=/);
});

test("deploy rejects the retired key lookup before loading an instance", () => {
	const cli = fileURLToPath(new URL("./deploy-instance.mjs", import.meta.url));
	const result = spawnSync(process.execPath, [cli, "test-instance", "--show-master-key"], { encoding: "utf8" });
	assert.equal(result.status, 1);
	assert.match(result.stderr, /unknown option: --show-master-key/);
	assert.doesNotMatch(result.stdout, /--show-master-key/);
	assert.match(result.stdout, /--migrate-only/);
});
