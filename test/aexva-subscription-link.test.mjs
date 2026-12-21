import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = readFileSync(new URL('../src/common/utils/aexva-subscription-link.ts', import.meta.url), 'utf8');
const { createAexvaSubscriptionLink } = await import(
    'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64')
);

test('encodes the internal HTTPS endpoint and preserves prefix', () => {
    const link = createAexvaSubscriptionLink('web.aexva.shop/api/sub/', 'test-token');
    assert.match(link, /^aexva:\/\/import\/v1\/[A-Za-z0-9_-]+$/);
    const payload = link.split('/').at(-1);
    assert.equal(Buffer.from(payload, 'base64url').toString(), 'https://web.aexva.shop/api/sub/test-token');
});

test('rejects credentials and query parameters in configured endpoint', () => {
    assert.throws(() => createAexvaSubscriptionLink('user@web.aexva.shop', 'token'));
    assert.throws(() => createAexvaSubscriptionLink('web.aexva.shop?key=x', 'token'));
});
