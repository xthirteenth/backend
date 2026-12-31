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

test('commerce flag preserves browser delivery for API but admin respects native entitlement', () => {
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
        for (const commerce of [true, false]) {
            assert.equal(
                createDeliverySubscriptionLink(host, 'test', native, commerce, true),
                createPublicSubscriptionLink(host, 'test', native),
            );
        }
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

test('subscription page presents metadata without exposing denied connection links', () => {
    const details = {
        username: '<img src=x onerror=alert(1)>',
        expiresAt: new Date('2027-01-01T00:00:00Z'),
        trafficUsed: '2 GB',
        trafficLimit: '10 GB',
        trafficUsedBytes: '2',
        trafficLimitBytes: '10',
        userStatus: 'ACTIVE',
        canConnect: true,
    };
    const active = renderNativeSubscriptionPage(
        ['mierus://example', 'mierus://example', 'vless://example', 'naive+https://example'],
        'aexva://import/v1/test',
        false,
        details,
    );
    assert.match(active, /Активна/);
    assert.match(active, /2 GB/);
    assert.match(active, /10 GB/);
    assert.match(active, /&lt;img/);
    assert.doesNotMatch(active, /<img/);
    assert.equal((active.match(/href="mierus:\/\/example"/g) ?? []).length, 1);
    const inactive = renderNativeSubscriptionPage(
        ['vless://secret'],
        'aexva://import/v1/secret',
        false,
        { ...details, canConnect: false },
    );
    assert.match(inactive, /Подключение недоступно/);
    assert.doesNotMatch(inactive, /secret/);
    const appOnly = renderNativeSubscriptionPage([], 'aexva://import/v1/test', false, details);
    assert.doesNotMatch(appOnly, /Другие VPN-клиенты|Нет доступных отдельных протоколов/);
});

test('legacy client compatibility requires explicit opt-in and active subscription', async () => {
    const { canUseLegacyClientFormats } = await importSource(
        '../src/common/utils/aexva-subscription-link.ts',
    );
    for (const enabled of [true, false]) {
        for (const native of [true, false]) {
            for (const active of [true, false]) {
                const url = native ? 'https://example.invalid/sub/demo' : 'aexva://import/v1/demo';
                assert.equal(
                    canUseLegacyClientFormats(enabled, url, active),
                    enabled && native && active,
                );
            }
        }
    }
});

test('unified import link is displayed only when explicitly supplied and connection is active', () => {
    const url = 'https://sub.example.invalid/test-token';
    const html = renderNativeSubscriptionPage([], 'aexva://import/v1/other', false, undefined, url);
    assert.match(html, /Единая ссылка подписки/);
    assert.match(html, /https:\/\/sub.example.invalid\/test-token/);
    assert.doesNotMatch(html, /Нет доступных отдельных протоколов/);
    const denied = renderNativeSubscriptionPage(
        [],
        'aexva://import/v1/other',
        false,
        {
            username: 'test',
            expiresAt: new Date(),
            trafficUsed: '0',
            trafficLimit: '0',
            trafficUsedBytes: '0',
            trafficLimitBytes: '0',
            userStatus: 'DISABLED',
            canConnect: false,
        },
        url,
    );
    assert.doesNotMatch(denied, /test-token|Единая ссылка подписки/);
    assert.doesNotMatch(
        renderNativeSubscriptionPage(
            [],
            'aexva://import/v1/other',
            false,
            undefined,
            'javascript:bad',
        ),
        /javascript:/,
    );
});
