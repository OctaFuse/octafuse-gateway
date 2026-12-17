import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { currentImages, type UpdateConfig } from './update-files-node';
import { assertSwarm, assertTasks, environment, serviceName, taskReadyUrl, assertIndependentDeployment } from './swarm-policy.mjs';
import { daemonCall } from './swarm-engine.mjs';

interface DockerContainer { Id: string; State: { Running: boolean; Status: string } }
/** Fixed local manager client; browser input never supplies daemon paths or service specs. */
export class UpdateDockerClient {
	private version = '';
	constructor(private config: UpdateConfig, private transport: typeof daemonCall = daemonCall) {}
	private async call<T = any>(method: string, endpoint: string, body?: unknown): Promise<T> {
		return await this.transport(method, `${this.version}${endpoint}`, body) as T;
	}
	async connect() {
		const info = await this.call('GET', '/version');
		if (info.Os !== 'linux' || !/^\d+\.\d+$/.test(info.ApiVersion)) throw new Error('Linux Docker Engine required');
		this.version = `/v${info.ApiVersion}`;
	}
	helperName(id: string, mode: 'prepare' | 'install' = 'prepare') { return `${this.config.project}-update-${mode}-${id}`; }
	async helper(id: string, mode: 'prepare' | 'install' = 'prepare') { return this.call<DockerContainer>('GET', `/containers/${this.helperName(id, mode)}/json`); }
	async preflight() {
		const { home, project, network } = this.config;
		const image = await this.call('GET', `/images/${encodeURIComponent(this.config.helperImage)}/json`);
		if (image.Config.Labels?.['io.octafuse.update.protocol'] !== '3') throw new Error('Swarm helper protocol 3 is required');
		const info = await this.call('GET', '/info'); const nodes = await this.call('GET', '/nodes');
		const overlay = await this.call('GET', `/networks/${encodeURIComponent(network)}`);
		if (overlay.Driver !== 'overlay' || !overlay.Attachable) throw new Error('An attachable overlay network is required');
		const services = await Promise.all(['proxy', 'admin'].map(kind => this.call('GET', `/services/${serviceName(project, kind)}`)));
		const ingress = await this.call('GET', `/services/${serviceName(project, 'ingress')}`);
		const config = JSON.parse(await readFile(path.join(home, 'swarm.json'), 'utf8'));
		assertIndependentDeployment(await this.call('GET', '/services'), project, process.env.DATABASE_URL);
		assertSwarm({ info, nodes, services, ingress, config, home, project, networkId: overlay.Id, databaseUrl: process.env.DATABASE_URL });
		const images = await currentImages(this.config); const versions: Array<string | undefined> = [];
		for (let i = 0; i < 3; i++) {
			if (i < 2) {
				const tasks = await this.call('GET', `/tasks?filters=${encodeURIComponent(JSON.stringify({ service: [services[i].ID] }))}`);
				for (const task of assertTasks(tasks, services[i], services[i].Spec.TaskTemplate.ContainerSpec.Image)) {
					const response = await fetch(taskReadyUrl(task, ['proxy', 'admin'][i], overlay.Id), { redirect: 'error', signal: AbortSignal.timeout(5000) });
					const ready = await response.json() as { ready?: boolean; taskId?: string; runtime?: string; databaseDriver?: string; version?: string };
					if (!response.ok || ready.ready !== true || ready.taskId !== task.ID || ready.runtime !== 'swarm-v1' || ready.databaseDriver !== environment(services[i]).DATABASE_DRIVER || (versions[i] && versions[i] !== ready.version)) throw new Error('Current task readiness or identity mismatch');
					versions[i] = ready.version;
				}
				const recorded = images[['gateway-proxy', 'gateway-admin'][i]];
				if (recorded.includes('@sha256:') ? recorded !== services[i].Spec.TaskTemplate.ContainerSpec.Image : !recorded.endsWith(`:v${versions[i]}`)) throw new Error('Current image record differs from managed services');
			} else {
				const inspected = await this.call('GET', `/images/${encodeURIComponent(images.migrate)}/json`);
				versions.push(inspected.Config.Labels?.['org.opencontainers.image.version']?.replace(/^v/, ''));
			}
		}
		if (!versions[0] || versions.some(v => v !== versions[0])) throw new Error('Current component versions must be aligned');
		if (environment(services[1]).DATABASE_URL !== process.env.DATABASE_URL) throw new Error('Admin database differs from managed services');
		return { version: versions[0], helperImageId: image.Id };
	}
	async verifyImages(images: string[]) {
		if (images.length !== 3) throw new Error('Three prepared images required');
		for (const [i, image] of images.entries()) {
			const prefix = `ghcr.io/octafuse/octafuse-gateway-${['proxy', 'admin', 'migrate'][i]}@sha256:`;
			if (!image.startsWith(prefix) || !/^[a-f0-9]{64}$/.test(image.slice(prefix.length))) throw new Error('Invalid prepared digest');
			await this.call('GET', `/images/${encodeURIComponent(image)}/json`);
		}
	}
	async create(id: string, imageId: string, mode: 'prepare' | 'install' = 'prepare') {
		const { home, project, network } = this.config;
		return this.call<{ Id: string }>('POST', `/containers/create?name=${this.helperName(id, mode)}`, {
			Image: imageId, Cmd: [mode, id], Env: [`OCTAFUSE_UPDATE_HOME=${home}`, `OCTAFUSE_UPDATE_PROJECT=${project}`, `OCTAFUSE_UPDATE_NETWORK=${network}`],
			Labels: { 'io.octafuse.update.project': project, 'io.octafuse.update.id': id },
			HostConfig: { NetworkMode: network, RestartPolicy: { Name: 'no' }, AutoRemove: false, Binds: [`${home}:${home}:rw`, '/var/run/docker.sock:/var/run/docker.sock:rw'] },
		});
	}
	async start(id: string, mode: 'prepare' | 'install' = 'prepare') { await this.call('POST', `/containers/${this.helperName(id, mode)}/start`); }
	async removeUnstarted(id: string, mode: 'prepare' | 'install' = 'prepare') {
		if ((await this.helper(id, mode)).State.Status !== 'created') throw new Error('Helper may have started');
		await this.call('DELETE', `/containers/${this.helperName(id, mode)}`);
	}
}
