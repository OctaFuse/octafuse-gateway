import { createHash } from 'node:crypto';
import { isIP } from 'node:net';

export const COMPONENTS = ['proxy', 'admin', 'migrate'];
export const imageRepository = (kind) => `ghcr.io/octafuse/octafuse-gateway-${kind}`;
export const digest = (value) => createHash('sha256').update(value).digest('hex');
export const serviceName = (project, kind) => `${project}_gateway-${kind}`;
/** Swarm service names are limited to 63 characters, including the project prefix. */
export const prefetchServiceName = (project, updateId, componentIndex, nodeId) => `${project}-pf-${digest(JSON.stringify([updateId, componentIndex, nodeId])).slice(0, 16)}`;
/** Docker's config.json auth field is storage encoding; Engine AuthConfig needs decoded credentials. */
export function registryAuthHeaders(credentials) {
	const entry = credentials.auths?.['ghcr.io'];
	if (!entry) return {};
	const { auth, ...config } = entry;
	if (auth !== undefined) {
		if (typeof auth !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(auth)) throw new Error('Invalid registry authentication');
		const decoded = Buffer.from(auth, 'base64').toString('utf8'); const separator = decoded.indexOf(':');
		if (separator < 1) throw new Error('Invalid registry authentication');
		config.username = decoded.slice(0, separator); config.password = decoded.slice(separator + 1);
	}
	return { 'X-Registry-Auth': Buffer.from(JSON.stringify({ ...config, serveraddress: 'ghcr.io' })).toString('base64') };
}
export function environment(service) {
	return Object.fromEntries((service.Spec.TaskTemplate.ContainerSpec.Env || []).map((line) => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)]; }));
}
export function assertImage(image, kind) {
	if (typeof image !== 'string' || !image.startsWith(`${imageRepository(kind)}@sha256:`) || !/^[a-f0-9]{64}$/.test(image.slice(imageRepository(kind).length + 8))) throw new Error('A pinned official image is required');
}
function databaseIdentity(value) {
	const url = new URL(value.replace(/^postgresql:/, 'postgres:'));
	if (!['postgres:', 'mysql:'].includes(url.protocol)) throw new Error('Unsupported database URL');
	return `${url.protocol}//${url.hostname.toLowerCase()}:${url.port || (url.protocol === 'mysql:' ? '3306' : '5432')}${url.pathname}`;
}
/** Best-effort guard on this manager; aliases and external writers still require operator isolation. */
export function assertIndependentDeployment(allServices, project, databaseUrl) {
	const expected = databaseIdentity(databaseUrl);
	const own = new Set(['proxy', 'admin'].map(kind => serviceName(project, kind)));
	for (const service of allServices) {
		if (own.has(service.Spec.Name)) continue;
		const url = environment(service).DATABASE_URL;
		if (!url || !/^(postgres(?:ql)?|mysql):\/\//.test(url)) continue;
		if (databaseIdentity(url) === expected) throw new Error('Another deployment uses this database; independent self-updates require a dedicated database');
	}
}
/** Distributed proxy tasks; control plane stays on one explicitly selected manager. */
export function assertSwarm({ info, nodes, services, ingress, config, home, project, networkId, databaseUrl }) {
	const manager = nodes.find(node => node.ID === info.Swarm?.NodeID);
	if (config.independentDatabase !== true || config.protocol !== 3 || !/^\d+\.\d+\.\d+$/.test(config.engineVersion || '') || config.engineVersion !== info.ServerVersion ||
		!info.Swarm?.ControlAvailable || info.Swarm.LocalNodeState !== 'active' || !manager || manager.Status.State !== 'ready' || manager.Spec.Availability !== 'active' ||
		nodes.some(node => node.Status.State !== 'ready' || node.Spec.Availability !== 'active' || node.Description?.Engine?.EngineVersion !== config.engineVersion)) throw new Error('All participating Swarm nodes must be ready on the validated Engine version');
	if (services.length !== 2 || ingress.Spec.Name !== serviceName(project, 'ingress') || ingress.Spec.Labels?.['io.octafuse.swarm.ingress'] !== '1') throw new Error('Managed ingress missing');
	if (ingress.Spec.Mode?.Replicated?.Replicas !== 1 || ![8787, 8789].every(port => ingress.Spec.EndpointSpec?.Ports?.some(p => p.TargetPort === port && p.PublishMode === 'host'))) throw new Error('Use the fixed host-published ingress to preserve client addresses');
	if (!ingress.Spec.TaskTemplate?.Placement?.Constraints?.includes(`node.id==${info.Swarm.NodeID}`)) throw new Error('Ingress must stay on the selected control manager');
	for (const [index, service] of services.entries()) {
		const spec = service.Spec; const task = spec.TaskTemplate; const container = task.ContainerSpec;
		const env = environment(service); const policy = spec.UpdateConfig;
		if (spec.Name !== serviceName(project, COMPONENTS[index]) || spec.Mode?.Replicated?.Replicas !== 2 || spec.EndpointSpec?.Mode !== 'dnsrr' || spec.EndpointSpec?.Ports?.length ||
			policy?.Order !== 'start-first' || policy.Parallelism !== 1 || policy.FailureAction !== 'pause' || !Number.isSafeInteger(policy.Monitor) || policy.Monitor < 30e9 || policy.MaxFailureRatio !== 0 ||
			(index === 1 && !task.Placement?.Constraints?.includes(`node.id==${info.Swarm.NodeID}`)) || !task.Networks?.some(n => n.Target === networkId) ||
			container.Command?.length || container.Args?.length || !container.Healthcheck?.Test?.join(' ').includes('/internal/ready') || container.Healthcheck.Disable || !Number.isSafeInteger(container.StopGracePeriod) || container.StopGracePeriod < (index === 0 ? 780e9 : 150e9) ||
			!(task.Resources?.Reservations?.MemoryBytes > 0) || !(task.Resources?.Limits?.MemoryBytes >= task.Resources.Reservations.MemoryBytes) ||
			env.OCTAFUSE_RUNTIME !== 'swarm' || !['postgres', 'mysql'].includes(env.DATABASE_DRIVER) || env.OCTAFUSE_SWARM_TASK_ID !== '{{.Task.ID}}' || env.AUTO_MIGRATE !== 'false' || !env.DATABASE_URL || env.DATABASE_URL !== databaseUrl ||
			(index === 1 && (env.OCTAFUSE_UPDATE_STRATEGY !== 'swarm-start-first' || env.OCTAFUSE_UPDATE_HOME !== home || env.OCTAFUSE_UPDATE_PROJECT !== project))) throw new Error('Unsupported service topology, readiness or database');
		assertImage(container.Image, COMPONENTS[index]);
		if (index === 1 && (!container.Mounts?.some(m => m.Type === 'bind' && m.Source === home && m.Target === home && !m.ReadOnly) ||
			!container.Mounts?.some(m => m.Type === 'bind' && m.Source === '/var/run/docker.sock' && m.Target === '/var/run/docker.sock'))) throw new Error('Shared manager state and socket mounts are required');
		if (service.UpdateStatus && !['completed', 'rollback_completed'].includes(service.UpdateStatus.State)) throw new Error('An existing service update requires reconciliation');
	}
	if (environment(services[0]).DATABASE_DRIVER !== environment(services[1]).DATABASE_DRIVER) throw new Error('Application database drivers differ');
	return digest(JSON.stringify({ engine: info.ServerVersion, node: info.Swarm.NodeID, nodes: nodes.map(n => ({ id: n.ID, platform: n.Description?.Platform, engine: n.Description?.Engine, spec: n.Spec })).sort((a,b) => a.id.localeCompare(b.id)), services: services.map(s => ({ id: s.ID, version: s.Version.Index, spec: s.Spec })), ingress: { id: ingress.ID, version: ingress.Version.Index, spec: ingress.Spec }, config, database: digest(databaseUrl) }));
}
export function taskReadyUrl(task, kind, networkId) {
	const addresses = (task.NetworksAttachments || []).filter(a => a.Network?.ID === networkId).flatMap(a => a.Addresses || []);
	const ip = addresses.map(a => a.split('/')[0]).find(a => isIP(a));
	if (!ip) throw new Error('Task has no address on the managed overlay');
	return `http://${isIP(ip) === 6 ? `[${ip}]` : ip}:${kind === 'proxy' ? 8787 : 8789}/internal/ready`;
}
export function assertRelease(release, previousVersion, targetVersion, driver = 'postgres') {
	if (release.protocol !== 3 || release.automaticUpdate !== 'allowed' || release.databaseCompatibility !== 'backward-compatible' || release.rollbackCompatibility !== 'backward-compatible' ||
		!release.databases?.includes(driver) || !Array.isArray(release.fromVersions) || !release.fromVersions.includes(previousVersion) || release.targetVersion !== targetVersion || release.order?.join(',') !== 'proxy,admin') throw new Error('Release is not reviewed for this database and starting version');
}
export function nextServiceSpec(service, image) {
	const spec = structuredClone(service.Spec); spec.TaskTemplate.ContainerSpec.Image = image; return spec;
}
export function assertTasks(tasks, service, image) {
	const active = tasks.filter(t => t.DesiredState === 'running');
	if (active.length !== 2 || active.some(t => t.ServiceID !== service.ID || t.Status?.State !== 'running' || !t.Status.ContainerStatus?.ContainerID || t.Spec.ContainerSpec.Image !== image) ||
		tasks.some(t => t.DesiredState !== 'running' && ['running', 'starting', 'preparing'].includes(t.Status?.State))) throw new Error('Tasks have not converged or old tasks are still draining');
	return active;
}
