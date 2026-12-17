import assert from 'node:assert/strict';
import test from 'node:test';
import { GET as maintenance } from './maintenance/route';
import { GET as staff } from './rbac/staff/route';
import { GET as invocations } from './tools/invocations/route';

function expectRedirect(response: Response, destination: string) {
	assert.equal(response.status, 307);
	assert.equal(response.headers.get('location'), destination);
	assert.equal(response.body, null);
}

test('legacy maintenance and staff bookmarks redirect directly to their destination tabs', () => {
	expectRedirect(maintenance(), '/gateway/config#config-panel-maintenance');
	expectRedirect(staff(), '/gateway/rbac/roles?view=accounts');
});

test('legacy invocation bookmarks redirect with the original scope, time bounds and pagination', () => {
	const url = 'http://localhost/gateway/tools/invocations';
	expectRedirect(invocations(new Request(url)), '/gateway/request-logs?kinds=tool%2Cmcp');
	expectRedirect(
		invocations(new Request(url + '?source=rest&tool=web-fetch&status=error&start_date=&end_date=2026-11-01+00%3A00%3A00&page=3')),
		'/gateway/request-logs?kinds=tool%3Aweb-fetch&status=error&start_date=&end_date=2026-11-01+00%3A00%3A00&page=3',
	);
	expectRedirect(
		invocations(new Request(url + '?source=mcp&server=docs&start_date=&end_date=')),
		'/gateway/request-logs?kinds=mcp%3Adocs&start_date=&end_date=',
	);
});
