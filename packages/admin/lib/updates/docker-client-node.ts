import { request } from 'node:http';
import { currentImages, type UpdateConfig } from './update-files-node';

interface DockerImage { Id: string; Config: { Labels?: Record<string, string> } }
interface DockerContainer {
	Id: string; Image: string;
	Config: { Env: string[]; Image: string; Labels: Record<string, string> };
	State: { Running: boolean; StartedAt: string; Status: string };
	Mounts: Array<{ Source: string; Destination: string; RW: boolean }>;
	NetworkSettings: { Networks: Record<string, unknown> };
}
/** Only this fixed-purpose client speaks to the local daemon. No user supplied API paths. */
export class UpdateDockerClient {
	private version = '';
	constructor(private config: UpdateConfig) {}
	private async call<T>(method: string, endpoint: string, body?: unknown): Promise<T> {
		return new Promise((resolve, reject) => {
			const req = request({ socketPath: '/var/run/docker.sock', path: `${this.version}${endpoint}`, method,
				headers: { 'Content-Type': 'application/json' } }, (res) => {
				let data = '';
				res.setEncoding('utf8');
				res.on('data', (chunk: string) => { data += chunk; if (data.length > 4_000_000) req.destroy(new Error('Docker response too large')); });
				res.on('error', reject);
				res.on('end', () => {
					if (!res.statusCode || res.statusCode >= 300) return reject(new Error('Docker operation failed'));
					try { resolve((data ? JSON.parse(data) : null) as T); } catch { reject(new Error('Invalid Docker response')); }
				});
			});
			const deadline = setTimeout(() => req.destroy(new Error('Docker request timed out')), 10_000);
			req.on('close', () => clearTimeout(deadline));
			req.setTimeout(10_000, () => req.destroy(new Error('Docker request timed out')));
			req.on('error', reject);
			if (body) req.write(JSON.stringify(body));
			req.end();
		});
	}
	async connect() {
		const info = await this.call<{ ApiVersion: string; MinAPIVersion?: string; Os: string }>('GET', '/version');
		if (info.Os !== 'linux' || !/^\d+\.\d+$/.test(info.ApiVersion)) throw new Error('Linux Docker Engine required');
		this.version = `/v${info.ApiVersion}`;
	}
	helperName(id: string, mode: 'prepare' | 'install' = 'prepare') { return `${this.config.project}-update-${mode}-${id}`; }
	async helper(id: string, mode: 'prepare' | 'install' = 'prepare') { return this.call<DockerContainer>('GET', `/containers/${this.helperName(id, mode)}/json`); }
	async preflight() {
		const image = await this.call<DockerImage>('GET', `/images/${encodeURIComponent(this.config.helperImage)}/json`);
		if (image.Config.Labels?.['io.octafuse.update.protocol'] !== '2') throw new Error('Update helper protocol 2 is required');
		await this.call('GET', `/networks/${encodeURIComponent(this.config.network)}`);
		const containers: DockerContainer[] = [];
		for (const service of ['gateway-proxy', 'gateway-admin']) {
			const filters = encodeURIComponent(JSON.stringify({ label: [`com.docker.compose.project=${this.config.project}`, `com.docker.compose.service=${service}`] }));
			const list = await this.call<Array<{ Id: string }>>('GET', `/containers/json?all=true&filters=${filters}`);
			if (list.length !== 1) throw new Error('Exactly one managed container per service is required');
			const container = await this.call<DockerContainer>('GET', `/containers/${list[0].Id}/json`);
			if (!container.State.Running || !container.NetworkSettings.Networks[this.config.network]) throw new Error('Application containers must be running on the configured network');
			containers.push(container);
		}
		const environments = containers.map((c) => Object.fromEntries(c.Config.Env.map((value) => { const at = value.indexOf('='); return [value.slice(0, at), value.slice(at + 1)]; })));
		if (environments.some((env) => !env.DATABASE_URL || !['postgres', 'postgresql', 'mysql', 'mysql2'].includes(env.DATABASE_DRIVER || 'postgres') ||
			(env.AUTO_MIGRATE && !['0', 'false', 'no', 'off'].includes(env.AUTO_MIGRATE)))) throw new Error('Explicit migrations and a supported database are required');
		if (environments[0].DATABASE_URL !== environments[1].DATABASE_URL || (environments[0].DATABASE_DRIVER || 'postgres') !== (environments[1].DATABASE_DRIVER || 'postgres') ||
			environments[1].DATABASE_URL !== process.env.DATABASE_URL) throw new Error('Applications must use the same existing database');
		const running = await this.call<Array<{ Id: string; Image: string }>>('GET', '/containers/json');
		for (const other of running.filter((c) => !containers.some((known) => known.Id === c.Id) && /octafuse.*(?:proxy|admin|migrate)/.test(c.Image))) {
			const inspected = await this.call<DockerContainer>('GET', `/containers/${other.Id}/json`);
			if (inspected.Config.Env.includes(`DATABASE_URL=${environments[0].DATABASE_URL}`)) throw new Error('Another local Gateway writer uses this database');
		}
		const admin = containers[1];
		if (!admin.Mounts.some((m) => m.Source === this.config.home && m.Destination === this.config.home && m.RW) ||
			!admin.Mounts.some((m) => m.Destination === '/var/run/docker.sock' && m.Source === '/var/run/docker.sock')) throw new Error('Same-path deployment directory and local socket mounts required');
		const images = await currentImages(this.config);
		const versions = await Promise.all(['gateway-proxy', 'gateway-admin', 'migrate'].map(async (service, index) => {
			const current = await this.call<DockerImage>('GET', `/images/${encodeURIComponent(images[service])}/json`);
			if (index < 2 && current.Id !== containers[index].Image) throw new Error('Running images differ from the current image override');
			return current.Config.Labels?.['org.opencontainers.image.version']?.replace(/^v/, '');
		}));
		if (!versions[0] || versions.some((v) => v !== versions[0])) throw new Error('Align all three component image versions manually before updating');
		return { version: versions[0], databaseUrl: environments[0].DATABASE_URL, helperImageId: image.Id };
	}
	async verifyImages(images: string[]) {
		if (images.length !== 3) throw new Error('Three prepared images required');
		for (let i = 0; i < images.length; i++) {
			const repo = `ghcr.io/octafuse/octafuse-gateway-${['proxy', 'admin', 'migrate'][i]}@sha256:`;
			if (!images[i].startsWith(repo) || !/^[a-f0-9]{64}$/.test(images[i].slice(repo.length))) throw new Error('Invalid prepared digest');
			await this.call('GET', `/images/${encodeURIComponent(images[i])}/json`);
		}
	}
	async create(id: string, imageId: string, mode: 'prepare' | 'install' = 'prepare') {
		const { home, project, network } = this.config;
		return this.call<{ Id: string }>('POST', `/containers/create?name=${this.helperName(id, mode)}`, {
			Image: imageId, Cmd: [mode, id], Env: [`OCTAFUSE_UPDATE_HOME=${home}`, `OCTAFUSE_UPDATE_PROJECT=${project}`, `OCTAFUSE_UPDATE_NETWORK=${network}`],
			Labels: { 'io.octafuse.update.project': project, 'io.octafuse.update.id': id },
			HostConfig: { NetworkMode: network, RestartPolicy: { Name: 'no' }, AutoRemove: false,
				Binds: [`${home}:${home}:rw`, '/var/run/docker.sock:/var/run/docker.sock:rw', `${home}/secrets/update-admin-key:${home}/secrets/update-admin-key:ro`] },
		});
	}
	async start(id: string, mode: 'prepare' | 'install' = 'prepare') { await this.call('POST', `/containers/${this.helperName(id, mode)}/start`); }
	async removeUnstarted(id: string, mode: 'prepare' | 'install' = 'prepare') {
		const container = await this.helper(id, mode);
		if (container.State.Status !== 'created') throw new Error('Helper may have started');
		await this.call('DELETE', `/containers/${this.helperName(id, mode)}`);
	}
}
