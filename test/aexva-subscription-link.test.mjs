import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const source = readFileSync(
    new URL('../src/common/utils/aexva-subscription-link.ts', import.meta.url),
    'utf8',
);
const { createAexvaSubscriptionLink, createPublicSubscriptionLink, shouldEnableShopNativeLinks } =
    await import(
        'data:text/javascript;base64,' +
            Buffer.from(stripTypeScriptTypes(source)).toString('base64')
    );

test('encodes the internal HTTPS endpoint and preserves prefix', () => {
    const link = createAexvaSubscriptionLink('web.aexva.shop/api/sub/', 'test-token');
    assert.match(link, /^aexva:\/\/import\/v1\/[A-Za-z0-9_-]+$/);
    const payload = link.split('/').at(-1);
    assert.equal(
        Buffer.from(payload, 'base64url').toString(),
        'https://web.aexva.shop/api/sub/test-token',
    );
});

test('rejects credentials and query parameters in configured endpoint', () => {
    assert.throws(() => createAexvaSubscriptionLink('user@web.aexva.shop', 'token'));
    assert.throws(() => createAexvaSubscriptionLink('web.aexva.shop?key=x', 'token'));
});

const nativeSource = readFileSync(
    new URL('../src/modules/subscription/utils/native-links.ts', import.meta.url),
    'utf8',
);
const {
    nativeLinksEnabled,
    nativeVisibleHosts,
    createMieruShareLink,
    generateMieruShareLinks,
    generateNaiveShareLinks,
} = await import(
    'data:text/javascript;base64,' +
        Buffer.from(stripTypeScriptTypes(nativeSource)).toString('base64')
);

test('individual protocol links are disabled by default and require a boolean opt-in', () => {
    for (const metadata of [
        undefined,
        null,
        {},
        { aexva: {} },
        { aexva: { nativeLinksEnabled: false } },
        { aexva: { nativeLinksEnabled: 'true' } },
    ]) {
        assert.equal(nativeLinksEnabled(metadata), false);
    }
    assert.equal(nativeLinksEnabled({ aexva: { nativeLinksEnabled: true } }), true);
});

test('native Mieru share URL follows upstream simple format and handles IPv6 and escaping', () => {
    const link = createMieruShareLink('42', 'a:b@c', '2001:db8::1', 443, 'UDP', 'DE - cascade RU');
    const url = new URL(link);
    assert.equal(url.protocol, 'mierus:');
    assert.equal(decodeURIComponent(url.username), '42');
    assert.equal(decodeURIComponent(url.password), 'a:b@c');
    assert.equal(url.hostname, '[2001:db8::1]');
    assert.equal(url.searchParams.get('profile'), 'DE - cascade RU');
    assert.equal(url.searchParams.get('port'), '443');
    assert.equal(url.searchParams.get('protocol'), 'UDP');
    assert.equal(createMieruShareLink('42', 'p', 'bad@host', 443, 'TCP', 'name'), null);
});

test('Mieru export only includes visible permitted hosts, deduplicates and distinguishes cascade', () => {
    const direct = {
        nodeUuid: 'de',
        nodeName: 'Germany',
        address: 'exit.example',
        port: 443,
        protocol: 'TCP',
    };
    const cascade = { ...direct, entryCountryCode: 'RU', address: 'entry.example', port: 8443 };
    const hosts = [
        { uuid: 'visible', mieruServers: [direct, cascade] },
        { uuid: 'duplicate', mieruServers: [direct] },
        { uuid: 'alternate', mieruServers: [{ ...direct, port: 444 }] },
        { uuid: 'hidden', mieruServers: [{ ...direct, nodeUuid: 'hidden' }] },
        { uuid: 'disabled', mieruServers: [{ ...direct, nodeUuid: 'disabled' }] },
        { uuid: 'excluded', mieruServers: [{ ...direct, nodeUuid: 'excluded' }] },
    ];
    const resolved = hosts.map((host) => ({
        finalRemark: host.uuid,
        metadata: {
            uuid: host.uuid,
            isHidden: host.uuid === 'hidden',
            isDisabled: host.uuid === 'disabled',
            excludeFromSubscriptionTypes: host.uuid === 'excluded' ? ['MIHOMO'] : [],
        },
    }));
    const links = generateMieruShareLinks(hosts, resolved, '42', 'password');
    assert.equal(links.length, 3);
    assert.equal(new URL(links[0]).hostname, 'exit.example');
    assert.equal(new URL(links[1]).hostname, 'entry.example');
    assert.equal(new URL(links[0]).searchParams.get('profile'), 'visible - Germany');
    assert.equal(new URL(links[1]).searchParams.get('profile'), 'CAS visible - Germany');
    assert.equal(new URL(links[2]).searchParams.get('port'), '444');
});

test('public link switches to HTTPS only with explicit opt-in', () => {
    const domain = 'test.aexva.shop/api/sub';
    assert.equal(
        createPublicSubscriptionLink(domain, 'test-token', true),
        'https://test.aexva.shop/api/sub/test-token',
    );
    assert.equal(
        createPublicSubscriptionLink(domain, 'test-token', false),
        createAexvaSubscriptionLink(domain, 'test-token'),
    );
    assert.equal(
        createPublicSubscriptionLink(domain, 'test-token'),
        createAexvaSubscriptionLink(domain, 'test-token'),
    );
});

const pageSource = readFileSync(
    new URL('../src/modules/subscription/utils/native-subscription-page.ts', import.meta.url),
    'utf8',
);
const { renderNativeSubscriptionPage } = await import(
    'data:text/javascript;base64,' +
        Buffer.from(stripTypeScriptTypes(pageSource)).toString('base64')
);
test('native page renders protocol links, escapes hostile fragments and excludes unknown schemes', () => {
    const text = renderNativeSubscriptionPage(
        ['vless://example#<script>alert(1)</script>', 'mierus://example', 'javascript://evil'],
        'aexva://import/v1/abc',
    );
    assert.match(text, /VLESS/);
    assert.match(text, /MIERUS/);
    assert.match(text, /aexva:\/\/import\/v1\/abc/);
    assert.ok(!text.includes('<script>'));
    assert.ok(!text.includes('javascript://evil'));
    assert.match(text, /&lt;script&gt;/);
});

test('Naive export honours visibility and requires a certificate hostname', () => {
    const host = {
        protocol: 'naive',
        protocolOptions: { username: '42', password: 'a:b@c' },
        address: 'vpn.example.com',
        port: 18446,
        finalRemark: 'DEV Naive',
        metadata: { isDisabled: false, isHidden: false, excludeFromSubscriptionTypes: [] },
    };
    const links = generateNaiveShareLinks([
        host,
        host,
        { ...host, address: '127.0.0.1' },
        { ...host, metadata: { ...host.metadata, isHidden: true } },
    ]);
    assert.equal(links.length, 1);
    const url = new URL(links[0]);
    assert.equal(url.protocol, 'naive+https:');
    assert.equal(decodeURIComponent(url.password), 'a:b@c');
    assert.match(renderNativeSubscriptionPage(links, 'aexva://import/v1/abc'), /NAIVE\+HTTPS/);
});

test('Naive cumulative sample retries and regressions are safe', async () => {
    const source = readFileSync(
        new URL('../src/queue/_nodes/processors/naive-accounting.ts', import.meta.url),
        'utf8',
    );
    const { calculateNaiveUsage } = await import(
        'data:text/javascript;base64,' +
            Buffer.from(stripTypeScriptTypes(source)).toString('base64')
    );
    const first = [{ username: '123', uplink: '9007199254740993', downlink: '10' }];
    assert.deepEqual(calculateNaiveUsage([], first).usage, first);
    assert.deepEqual(calculateNaiveUsage(first, first).usage, []);
    const next = [{ username: '123', uplink: '9007199254741000', downlink: '14' }];
    assert.deepEqual(calculateNaiveUsage(first, next).usage, [
        { username: '123', uplink: '7', downlink: '4' },
    ]);
    assert.throws(() => calculateNaiveUsage(next, first));
    assert.throws(() => calculateNaiveUsage(first, []));
});

test('Native export never exposes synthetic empty-host remarks', () => {
    const real = { metadata: { uuid: 'permitted', isDisabled: false, isHidden: false } };
    const fallback = { metadata: { uuid: 'synthetic', isDisabled: false, isHidden: false } };
    assert.deepEqual(nativeVisibleHosts([real, fallback], new Set(['permitted'])), [real]);
    assert.deepEqual(nativeVisibleHosts([fallback], new Set()), []);
});

test('online users are counted once across Naive and other protocol stats', async () => {
    const source = readFileSync(
        new URL('../src/queue/_nodes/processors/naive-accounting.ts', import.meta.url),
        'utf8',
    );
    const { mergeOnlineUserIds } = await import(
        'data:text/javascript;base64,' +
            Buffer.from(stripTypeScriptTypes(source)).toString('base64')
    );
    assert.deepEqual(
        [...mergeOnlineUserIds(['1', '2', '2'], ['2', '3', '0', '01', '9223372036854775808', 42])],
        ['1', '2', '3'],
    );
});

const { nativeClientKind, nativeLinksToSingBox } = await import(
    'data:text/javascript;base64,' +
        Buffer.from(stripTypeScriptTypes(nativeSource)).toString('base64')
);

test('native protocol extensions are restricted to recognized clients', () => {
    assert.equal(nativeClientKind('Karing/1.2.29'), 'karing');
    assert.equal(nativeClientKind('Shadowrocket/2920 CFNetwork'), 'shadowrocket');
    assert.equal(nativeClientKind('sing-box/1.13.0'), null);
    assert.equal(nativeClientKind('curl/8.0'), null);
    assert.equal(nativeClientKind('UnknownKaring'), null);
});

test('Karing native outbounds preserve Mieru auth and Naive TLS verification', () => {
    const mieru = createMieruShareLink('42', 'a:b@c', '2001:db8::1', 18443, 'TCP', 'Mieru');
    const naive = 'naive+https://42:a%3Ab%40c@node.example:18446#Naive';
    assert.deepEqual(nativeLinksToSingBox([mieru, naive, 'invalid', 'vless://test']), [
        {
            type: 'mieru',
            tag: 'Mieru',
            server: '2001:db8::1',
            server_port: 18443,
            username: '42',
            password: 'a:b@c',
            transport: 'TCP',
        },
        {
            type: 'naive',
            tag: 'Naive',
            server: 'node.example',
            server_port: 18446,
            username: '42',
            password: 'a:b@c',
            tls: { enabled: true, server_name: 'node.example' },
        },
    ]);
});

test('new shop users get native entitlement only with the configured verified API identity', () => {
    const shop = { role: 'API', uuid: 'shop-token' };
    assert.equal(shouldEnableShopNativeLinks('shop-token', 'rs_', shop, 'rs_42_ab12cd34'), true);
    assert.equal(
        shouldEnableShopNativeLinks('shop-token', 'custom_', shop, 'custom_42_ab12cd34'),
        true,
    );
    for (const [token, prefix, actor, name] of [
        [undefined, 'rs_', shop, 'rs_42_ab12cd34'],
        ['shop-token', 'rs_', { role: 'ADMIN', uuid: 'shop-token' }, 'rs_42_ab12cd34'],
        ['shop-token', 'rs_', { role: 'API', uuid: 'other-token' }, 'rs_42_ab12cd34'],
        ['shop-token', 'rs_', shop, 'manual_42_ab12cd34'],
        ['shop-token', 'rs_', shop, 'rs_42'],
        ['shop-token', '', shop, '42_ab12cd34'],
        ['shop-token', 'rs_', shop, 'rs_42_invalid'],
    ]) {
        assert.equal(shouldEnableShopNativeLinks(token, prefix, actor, name), false);
    }
});
