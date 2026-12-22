#!/usr/bin/env node
/**
 * Redeploy an existing Cloudflare instance (env file already present).
 *
 * Usage (repo root):
 *   npm run deploy:cloudflare -- <instance> [options]
 *   node scripts/deploy/deploy-instance.mjs <instance> [options]
 *
 * Options:
 *   --migrate, -m       Run db:migrate:remote before deploy
 *   --migrate-only      Only remote D1 migrate
 *   --proxy-only        Only deploy Proxy Worker
 *   --admin-only        Only deploy Admin Worker
 *   --help, -h
 *
 * Env file: cloudflare-worker/<instance>.env (gitignore)
 */
import { existsSync } from "node:fs";
import { execFileSync } from 'node:child_process';
import { fetchUpdateArtifact, fetchUpdateCatalog, parseReleaseFile } from '../../packages/core/src/lib/update-metadata.ts';
import { hash, migrationFiles } from '../update/cloudflare/protocol.mjs';
import { readFile } from 'node:fs/promises';
import { checkCloudflareUpdateOccupancy } from './cloudflare-update-guard.mjs';
import {
	assertWranglerLoggedIn,
	envPathForInstance,
	log,
	logError,
	parseEnvFile,
	printLocalDevHint,
	runNpmWithEnv,
} from "./cf-deploy-lib.mjs";

function usage() {
	console.log(`Usage: npm run deploy:cloudflare -- <instance> [options]

Options:
  --migrate, -m       Run db:migrate:remote before deploy
  --migrate-only      Only remote D1 migrate
  --proxy-only        Only deploy Proxy Worker
  --admin-only        Only deploy Admin Worker
  --from-update-catalog  Verify the current checkout is the latest catalog target before first deployment
  --help, -h          Show this help

Example:
  npm run deploy:cloudflare -- mygw --migrate
`);
}

async function main() {
	const argv = process.argv.slice(2);
	if (argv.length === 0 || argv.includes("--help") || argv.includes("-h")) {
		usage();
		process.exit(argv.length === 0 ? 1 : 0);
	}

	const instance = argv.find((a) => !a.startsWith("-"));
	if (!instance) {
		logError("instance name required");
		usage();
		process.exit(1);
	}

	let doMigrate = false;
	let doProxy = true;
	let doAdmin = true;
	let fromUpdateCatalog = false;

	for (const arg of argv) {
		if (arg === instance) {
			continue;
		}
		switch (arg) {
			case "--migrate":
			case "-m":
				doMigrate = true;
				break;
			case "--migrate-only":
				doMigrate = true;
				doProxy = false;
				doAdmin = false;
				break;
			case "--proxy-only":
				doProxy = true;
				doAdmin = false;
				break;
			case "--admin-only":
				doProxy = false;
				doAdmin = true;
				break;
			case '--from-update-catalog':
				fromUpdateCatalog = true;
				break;
			case "--help":
			case "-h":
				usage();
				process.exit(0);
				break;
			default:
				logError(`unknown option: ${arg}`);
				usage();
				process.exit(1);
		}
	}

	const envPath = envPathForInstance(instance);
	if (!existsSync(envPath)) {
		logError(`env file not found: ${envPath}`);
		logError(
			`Copy cloudflare-worker/example.env or run: npm run bootstrap:cloudflare`,
		);
		process.exit(1);
	}

	const vars = parseEnvFile(envPath);
	if (!vars.D1_DATABASE_ID || !vars.D1_DATABASE_NAME) {
		logError("D1_DATABASE_ID and D1_DATABASE_NAME are required in the env file");
		process.exit(1);
	}
	if (fromUpdateCatalog) {
		if (!doMigrate || !doProxy || !doAdmin)
			throw Error('Catalog deployment must migrate and deploy both Workers');
		const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
		const origin = vars.OCTAFUSE_UPDATE_CATALOG_ORIGIN ?? process.env.OCTAFUSE_UPDATE_CATALOG_ORIGIN;
		const catalog = await fetchUpdateCatalog('cloudflare', { origin, fresh: true });
		const artifact = await fetchUpdateArtifact('cloudflare', catalog);
		const manifest = parseReleaseFile(JSON.parse(await readFile('release/cloudflare-update.json', 'utf8')));
		const files = await migrationFiles('packages/core/migrations-d1');
		if (git('status', '--porcelain') || git('rev-parse', 'HEAD') !== artifact.sourceCommit ||
			JSON.stringify(manifest.at(-1)) !== JSON.stringify(catalog.releases[0]) ||
			JSON.stringify(files) !== JSON.stringify(artifact.files))
			throw Error(`Check out the clean catalog target ${catalog.latest} (${artifact.sourceCommit}) before deployment`);
		if (artifact.validationReportHash && hash(JSON.stringify(JSON.parse(
			await readFile('release/cloudflare-migration-validation.json', 'utf8')
		))) !== artifact.validationReportHash) throw Error('Catalog migration report differs');
		vars.OCTAFUSE_BUILD_COMMIT = artifact.sourceCommit;
		if (origin) vars.OCTAFUSE_UPDATE_CATALOG_ORIGIN = origin;
	}

	assertWranglerLoggedIn();

	log(`Instance: ${instance}`);
	log(`Config: cloudflare-worker/${instance}.env`);
	checkCloudflareUpdateOccupancy(vars);

	if (doMigrate) {
		runNpmWithEnv(vars, ["db:migrate:remote"]);
	}
	if (doProxy) {
		runNpmWithEnv(vars, ["deploy:proxy"]);
	}
	if (doAdmin) {
		runNpmWithEnv(vars, ["deploy:admin"]);
	}

	log(`${instance} done.`);
	if (doProxy || doAdmin) {
		printLocalDevHint();
	}
}

try {
	await main();
} catch (err) {
	logError(err instanceof Error ? err.message : String(err));
	process.exit(1);
}
