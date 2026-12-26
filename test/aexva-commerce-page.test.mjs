import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const importSource = async (path) =>
    import(
        'data:text/javascript;base64,' +
            Buffer.from(
                stripTypeScriptTypes(readFileSync(new URL(path, import.meta.url), 'utf8')),
            ).toString('base64')
    );
const { createDeliverySubscriptionLink, createPublicSubscriptionLink, canShowConnectionPage } =
    await importSource('../src/common/utils/aexva-subscription-link.ts');
const { renderNativeSubscriptionPage } = await importSource(
    '../src/modules/subscription/utils/native-subscription-page.ts',
);

test('commerce flag changes delivery URL, not native entitlement behavior', () => {
    const host = 'sub-dev.aexva.shop/sub';
    for (const native of [true, false]) {
        assert.equal(
            createDeliverySubscriptionLink(host, 'test', native, false),
            createPublicSubscriptionLink(host, 'test', native),
        );
        assert.equal(
            createDeliverySubscriptionLink(host, 'test', native, true),
            'https://sub-dev.aexva.shop/sub/test',
        );
    }
    assert.match(createPublicSubscriptionLink(host, 'test', false), /^aexva:/);
});

test('connection page requires active, unexpired and within quota', () => {
    const user = {
        isActive: true,
        userStatus: 'ACTIVE',
        expiresAt: new Date(Date.now() + 3600000),
        trafficUsedBytes: '1',
        trafficLimitBytes: '10',
    };
    assert.equal(canShowConnectionPage(user), true);
    for (const changes of [
        { isActive: false },
        { userStatus: 'DISABLED' },
        { userStatus: 'LIMITED' },
        { expiresAt: new Date(0) },
        { trafficUsedBytes: '10' },
        { trafficUsedBytes: '11' },
        { trafficUsedBytes: 'bad' },
        { trafficUsedBytes: '-1' },
        { trafficLimitBytes: '-1' },
    ])
        assert.equal(canShowConnectionPage({ ...user, ...changes }), false);
    assert.equal(canShowConnectionPage({ ...user, trafficLimitBytes: '0' }), true);
});

test('companion shows AEXVA with no misleading empty message; only supplied safe keys', () => {
    const onlyApp = renderNativeSubscriptionPage([], 'aexva://import/v1/test', false);
    assert.match(onlyApp, /aexva:\/\/import\/v1\/test/);
    assert.doesNotMatch(onlyApp, /Нет доступных отдельных протоколов/);
    const allowed = renderNativeSubscriptionPage(
        ['mierus://example', 'naive+https://example', 'vless://example', 'javascript:alert(1)'],
        'aexva://import/v1/test',
        false,
    );
    for (const key of ['mierus://example', 'naive+https://example', 'vless://example'])
        assert.ok(allowed.includes(key));
    assert.ok(!allowed.includes('javascript:'));
});
