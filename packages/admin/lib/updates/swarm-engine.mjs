import { request } from 'node:http';

/** Local Unix socket only. Caller supplies fixed-purpose paths, never browser-controlled paths. */
export function daemonCall(method, endpoint, body, headers = {}) {
	return new Promise((resolve, reject) => {
		const req = request({ socketPath: '/var/run/docker.sock', path: endpoint, method, headers: { 'Content-Type': 'application/json', ...headers } }, res => {
			let data = ''; res.setEncoding('utf8');
			res.on('data', chunk => { data += chunk; if (data.length > 4_000_000) req.destroy(new Error('Docker response too large')); });
			res.on('error', reject); res.on('end', () => {
				if (!res.statusCode || res.statusCode >= 300) return reject(new Error('Docker operation failed'));
				try { resolve(data ? JSON.parse(data) : null); } catch { reject(new Error('Invalid Docker response')); }
			});
		});
		const timer = setTimeout(() => req.destroy(new Error('Docker request timed out')), 10_000);
		req.on('close', () => clearTimeout(timer)); req.on('error', reject);
		if (body) req.write(JSON.stringify(body)); req.end();
	});
}
