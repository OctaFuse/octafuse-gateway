import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
export const TOOL_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/** Build processes never inherit the controller or Cloudflare credentials. */
export function processEnvironment(extra = {}) {
	return Object.fromEntries(
		Object.entries({
			PATH: process.env.PATH,
			Path: process.env.Path,
			SystemRoot: process.env.SystemRoot,
			HOME: process.env.HOME,
			USERPROFILE: process.env.USERPROFILE,
			TEMP: process.env.TEMP,
			TMP: process.env.TMP,
			CI: 'true',
			WRANGLER_SEND_METRICS: 'false',
			...extra,
		}).filter(([, v]) => v !== undefined)
	);
}
export function run(command, args, { cwd, env = {}, timeout = 720000 } = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn(command, args, {
			cwd,
			env: processEnvironment(env),
			stdio: ['ignore', 'pipe', 'pipe'],
			windowsHide: true,
		});
		let output = '',
			expired = false;
		const timer = setTimeout(() => {
			expired = true;
			child.kill('SIGKILL');
		}, timeout);
		child.stdout.on('data', (data) => {
			output += data;
			if (output.length > 8000000) {
				expired = true;
				child.kill('SIGKILL');
			}
		});
		child.stderr.resume();
		child.once('error', () => {
			clearTimeout(timer);
			reject(Error('Fixed tool could not start'));
		});
		child.once('close', (code) => {
			clearTimeout(timer);
			if (expired || code !== 0) reject(Error('Fixed tool failed or timed out; inspect retained evidence'));
			else resolve(output);
		});
	});
}
