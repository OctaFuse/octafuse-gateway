import assert from 'node:assert/strict';
import test from 'node:test';
import { replacePageQuery } from './replace-page-query';

test('client filters replace only the current query and preserve repeated parameters, empty bounds and the hash', (t) => {
  const location = new URL('http://localhost/gateway/audit-logs?page=1#results');
  const writes: string[] = [];
  const history = {
    replaceState(_state: unknown, _title: string, url: URL) {
      location.href = url.href;
      writes.push(location.href);
    },
  };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location, history } });
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });

  const params = 'page=2&start_date=&end_date=&event_type=key_created&event_type=wallet_credit';
  replacePageQuery('/gateway/audit-logs', params);
  replacePageQuery('/gateway/audit-logs', params);
  assert.deepEqual(writes, [`http://localhost/gateway/audit-logs?${params}#results`]);

  location.href = 'http://localhost/gateway/providers?q=a%20b#list';
  replacePageQuery('/gateway/audit-logs', params);
  replacePageQuery('/gateway/providers', 'q=a+b');
  assert.equal(writes.length, 1);
  replacePageQuery('/gateway/providers', '');
  assert.equal(location.href, 'http://localhost/gateway/providers#list');
});
