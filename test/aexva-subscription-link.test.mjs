import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const source = readFileSync(
    new URL('../src/common/utils/aexva-subscription-link.ts', import.meta.url),
    'utf8',
);
const { createAexvaSubscriptionLink, createPublicSubscriptionLink } = await import(
    'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64')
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
const { nativeLinksEnabled, createMieruShareLink, generateMieruShareLinks } = await import(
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
