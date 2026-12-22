import test from 'node:test';
import assert from 'node:assert/strict';
import { signUpdateRequest, verifyUpdateRequest } from './update-control';
test('update signature binds method, path, instance, exact body and bounded time', async () => {
	const secret = 'fixture-only-'.repeat(4), body = '{"id":"test"}', path = '/api/internal/updates/claim';
	const headers = await signUpdateRequest(secret, 'POST', path, 'instance', body);
	const request = new Request(`https://admin.example.com${path}`, {method:'POST',headers,body});
	assert.equal(await verifyUpdateRequest(secret,request,'instance',body),true);
	assert.equal(await verifyUpdateRequest(secret,request,'other',body),false);
	assert.equal(await verifyUpdateRequest(secret,request,'instance',body+' '),false);
	assert.equal(await verifyUpdateRequest(secret,new Request('https://admin.example.com/other',{method:'POST',headers,body}),'instance',body),false);
	const expired = await signUpdateRequest(secret,'POST',path,'instance',body,String(Date.now()-121000));
	assert.equal(await verifyUpdateRequest(secret,new Request(`https://admin.example.com${path}`,{method:'POST',headers:expired,body}),'instance',body),false);
});
