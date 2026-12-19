import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { signUpdateRequest } from '../../../packages/core/src/lib/update-control.ts';
import { writeJson } from './migrations.mjs';

/** One client per execution. Control retries reuse exact message bodies, never platform writes. */
export class ControlClient {
	constructor(config, secrets, home, transport = fetch) {
		this.config = config;
		this.secrets = secrets;
		this.home = home;
		this.transport = transport;
		this.executionId = randomUUID();
		this.task = null;
		this.sequence = 0;
	}
	async request(action, extra = {}, { inspect = false } = {}) {
		const run=()=>this.send(action,extra,{inspect});
		const pending=(this.queue||Promise.resolve()).then(run);
		this.queue=pending.catch(()=>{});return pending;
	}
	async send(action, extra = {}, { inspect = false } = {}) {
		const task = this.task;
		const value = {
			executorId: this.config.executorId,
			...(this.config.businessProtocol ? { businessProtocol: this.config.businessProtocol } : {}),
			executionId: this.executionId,
			...(task
				? { updateId: task.record.updateId, epoch: task.execution?.epoch, phaseRevision: task.phaseRevision }
				: {}),
			messageId: randomUUID(),
			...extra,
		};
		const body = JSON.stringify(value),
			pathname = `/api/internal/updates/${action}`;
		if (!inspect && !['heartbeat', 'poll', 'operation-result'].includes(action))
			await writeJson(path.join(this.home, 'pending-control.json'), { action, value });
		let result;
		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				const response = await this.transport(this.config.adminUrl + pathname, {
					method: 'POST',
					body,
					headers: {
						'Content-Type': 'application/json',
						...(await signUpdateRequest(this.secrets.control, 'POST', pathname, this.config.instance, body)),
					},
					redirect: 'error',
					signal: AbortSignal.timeout(10000),
				});
				const payload = await response.json();
				if (!response.ok || !payload.success)
					throw Object.assign(new Error(payload.message || 'Control operation rejected'), {
						rejected: true,
						code: payload.code,
					});
				result = payload.data;
				break;
			} catch (e) {
				if (e.rejected || attempt === 1) throw e;
			}
		}
		if (result?.live) this.live = result.live;
		if (result?.task) {
			this.task = result.task;
			await writeJson(path.join(this.home, 'task.json'), this.task);
		}
		return result;
	}
	async heartbeat() {
		return this.request('heartbeat', { sequence: this.sequence++ }, { inspect: true });
	}
	async claim(updateId, mode) {
		await this.request('claim', { updateId, mode });
		if (this.task.record.mode !== mode) throw Error('Task mode does not match explicit authorization');
		return this.task;
	}
}
