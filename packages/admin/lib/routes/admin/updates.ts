import { Hono } from 'hono';
import type { AdminEnv } from '@/lib/admin-env';
import { getUpdateStatus, startUpdate, prepareUpdate, installUpdate } from '@/lib/services/admin/update-service';
import { UpdateError } from '@/lib/updates/types';
import { updateErrorResponse } from '@/lib/updates/error-response';
import { authorizeCloudflareRecovery, cancelCloudflareQueued } from '@/lib/updates/cloudflare-provider';

export const adminUpdatesRoutes = new Hono<AdminEnv>();
adminUpdatesRoutes.post('/:updateId/cancel',async c=>{
	try{const data=await cancelCloudflareQueued(c.env,c.get('principal'),c.req.param('updateId'));return c.json({success:true,data},200,{'Cache-Control':'no-store'});}
	catch(error){return updateErrorResponse(error);}
});
adminUpdatesRoutes.post('/:updateId/recovery-authorizations', async c => {
	try {
		let body;try { body = await c.req.json(); } catch { throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid JSON body.'); }
		const data = await authorizeCloudflareRecovery(c.env, c.get('principal'), c.req.param('updateId'), body);
		return c.json({ success: true, data }, 202, { 'Cache-Control': 'no-store' });
	} catch (error) { return updateErrorResponse(error); }
});
adminUpdatesRoutes.get('/status', async (c) => {
	c.header('Cache-Control', 'no-store');
	try {
		const data = await getUpdateStatus(c.get('repositories'), c.env, c.get('principal'), c.req.query('updateId'), c.req.query('check') === 'true');
		return c.json({ success: true, data });
	} catch (error) { return updateErrorResponse(error); }
});
adminUpdatesRoutes.post('/', async (c) => {
	try {
		let body;
		try { body = await c.req.json(); } catch { throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid JSON body.'); }
		await startUpdate(c.get('repositories'), c.env, c.get('principal'), body);
	} catch (error) { return updateErrorResponse(error); }
});
for (const action of ['prepare', ':updateId/install'] as const) {
	adminUpdatesRoutes.post(`/${action}`, async (c) => {
		try {
			let body;
			try { body = await c.req.json(); } catch { throw new UpdateError(400, 'UPDATE_INVALID_REQUEST', 'Invalid JSON body.'); }
			const result = action === 'prepare' ? await prepareUpdate(c.get('repositories'), c.env, c.get('principal'), body)
				: await installUpdate(c.get('repositories'), c.env, c.get('principal'), c.req.param('updateId')!, body);
			return c.json({ success: true, data: { updateId: result.updateId, state: result.state } }, 202, { 'Cache-Control': 'no-store' });
		} catch (error) { return updateErrorResponse(error); }
	});
}
