#!/usr/bin/env node
import { readFile, mkdir, lstat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { validateDeployment, UUID, hash } from './protocol.mjs';
import { ControlClient } from './control-client.mjs';
import { CloudflarePlatform } from './platform.mjs';
import { executeUpdate } from './execute.mjs';
import { observeStage } from './observe-stage.mjs';
import { writeJson } from './migrations.mjs';
import { inspectUpdate, recoverUpdate, readRecoveryReport } from './recovery.mjs';
import { initializeFirstBusiness } from './business.mjs';

export async function main(args = process.argv.slice(2)) {
	if (args.includes('--help') || !args.length) {
		console.log(
			'Cloudflare independent update CLI (protocol 2)\ninitialize-business --first-deployment | agent | archive <UUID> | prepare <UUID> | install <UUID> | inspect <UUID> | recover <UUID> --action observe|resume|rollback|finalize --authorization <UUID> --report <absolute reviewed report.json>\n--config <absolute protected instance.json>\nOnly registered console-authorized tasks may mutate the fixed deployment.'
		);
		return;
	}
	const mode = args[0],
		id = args[1],
		at = args.indexOf('--config'),
		file = args[at + 1];
	if (
		!['initialize-business', 'agent', 'prepare', 'install', 'inspect', 'recover', 'archive'].includes(mode) ||
		at < 0 ||
		!file ||
		!path.isAbsolute(file) ||
		(!['agent', 'initialize-business'].includes(mode) && !UUID.test(id || '')) ||
		(mode === 'initialize-business' && !args.includes('--first-deployment'))
	)
		throw Error('Explicit fixed mode, task UUID and absolute config required');
	const stat = await lstat(file);
	if (!stat.isFile() || stat.isSymbolicLink() || (process.platform !== 'win32' && stat.mode & 0o077))
		throw Error('Protect the CLI config with mode 0600');
	const cfg = validateDeployment(JSON.parse(await readFile(file, 'utf8')));
	const secretsFile = cfg.secretsFile;
	if (!secretsFile || !path.isAbsolute(secretsFile)) throw Error('Fixed secrets file required');
	const secretStat = await lstat(secretsFile);
	if (
		!secretStat.isFile() ||
		secretStat.isSymbolicLink() ||
		(process.platform !== 'win32' && secretStat.mode & 0o077)
	)
		throw Error('Protect secrets with mode 0600');
	const secrets = JSON.parse(await readFile(secretsFile, 'utf8'));
	if (!secrets.token || (secrets.control?.length ?? 0) < 32 || (secrets.probe?.length ?? 0) < 32)
		throw Error('Required fixed-purpose credentials missing');
	await mkdir(cfg.stateDir, { recursive: true, mode: 0o700 });
	const state = await lstat(cfg.stateDir);
	if (state.isSymbolicLink() || !state.isDirectory() || (process.platform !== 'win32' && state.mode & 0o077))
		throw Error('Protect state directory with mode 0700');
	const sessions = new Map();
	if (mode === 'initialize-business') {
		const control = new ControlClient(cfg, secrets, cfg.stateDir);
		const platform = new CloudflarePlatform(cfg, secrets, control, cfg.stateDir);
		await initializeFirstBusiness({ control, platform });
		console.log('First-deployment business baseline verified. No migration or deployment was submitted.');
		return;
	}
	const execute = async (taskId, taskMode) => {
		const home = path.join(cfg.stateDir, taskId);
		await mkdir(home, { recursive: true, mode: 0o700 });
		const control = new ControlClient(cfg, secrets, home);
		const platform = new CloudflarePlatform(cfg, secrets, control, home);
		const session = { control, platform, home };
		if (taskMode === 'archive') {
			await control.request('operation-result', { updateId: taskId }, { inspect: true });
			await writeJson(path.join(home, 'archived-control.json'), control.task);
			await control.request('archive', {
				evidenceDigest: hash(JSON.stringify(control.task)),
			});
			console.log('Resolved control evidence archived; local bundle and R2 content retained.');
			return;
		}
		if (taskMode === 'inspect') {
			console.log(
				JSON.stringify(await inspectUpdate({ control, platform, home, updateId: taskId }), null, 2)
			);
			return;
		}
		if (taskMode === 'recover') {
			const option = (name) => args[args.indexOf(name) + 1];
			const reportFile = option('--report');
			if (!args.includes('--report') || !path.isAbsolute(reportFile || ''))
				throw Error('Explicit protected recovery report required');
			const report = await readRecoveryReport(reportFile);
			if (report.updateId !== taskId || !UUID.test(report.executionId)) throw Error('Wrong recovery report');
			control.executionId = report.executionId;
			await recoverUpdate({
				action: option('--action'),
				authorizationId: option('--authorization'),
				report,
				control,
				platform,
				home,
				observe: observeStage,
			});
			console.log(JSON.stringify({ updateId: taskId, state: control.task.record.state }));
			return;
		}
		await control.heartbeat();
		await control.claim(taskId, taskMode);
		if (mode === 'agent') sessions.set(taskId, session);
		const beat = setInterval(() => {
			void control.heartbeat().catch(() => {});
		}, 20000);
		try {
			await executeUpdate({
				mode: taskMode,
				control,
				platform,
				home,
				observe: observeStage,
			});
			if (control.task.record.state !== 'running') sessions.delete(taskId);
		} catch (error) {
			if (mode === 'agent')
				try {
					await inspectUpdate({
						...session,
						updateId: taskId,
						sameExecution: true,
					});
				} catch {}
			throw error;
		} finally {
			clearInterval(beat);
		}
		console.log(JSON.stringify({ updateId: taskId, state: control.task.record.state }));
	};
	if (mode !== 'agent') return execute(id, mode);
	const idle = new ControlClient(cfg, secrets, cfg.stateDir);
	for (;;) {
		await idle.heartbeat();
		const current = await idle.request('poll', {}, { inspect: true });
		const session = current && sessions.get(current.updateId),
			authorization = current?.recovery;
		if (
			session &&
			authorization?.recoveryMode === 'same-execution' &&
			authorization.executionId === session.control.executionId
		) {
			try {
				await recoverUpdate({
					...session,
					action: authorization.action,
					authorizationId: authorization.id,
					report: await readRecoveryReport(path.join(session.home, 'recovery-report.json')),
					observe: observeStage,
				});
			} catch {
				console.error('Recovery stopped; review the retained original task.');
			}
			if (session.control.task.record.state === 'running')
				try {
					await inspectUpdate({
						...session,
						updateId: current.updateId,
						sameExecution: true,
					});
				} catch {}
			else sessions.delete(current.updateId);
		}
		if (current && !current.claimed) {
			try {
				await execute(current.updateId, current.mode);
			} catch {
				console.error('Task stopped; inspect the original task and retained evidence. No automatic replay.');
			}
		}
		await sleep(current ? 5000 : 30000);
	}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	main().catch(() => {
		console.error(
			'CLI stopped. Inspect protected configuration and original task evidence. No platform operation was automatically retried.'
		);
		process.exitCode = 1;
	});
