import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
const load = async (path) => {
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    return await import(
        'data:text/javascript;base64,' +
            Buffer.from(stripTypeScriptTypes(source)).toString('base64')
    );
};
const { parseMieruOptions, parseNaiveOptions } = await load(
    '../src/common/helpers/xray-config/native-protocol-options.ts',
);
const { formatCascadeRemark, createMieruShareLink, nativeLinksToSingBox, generateNaiveShareLinks } =
    await load('../src/modules/subscription/utils/native-links.ts');
test('CAS label preserves the region and is applied only to actual cascade routes', () => {
    for (const [direct, cascade] of [
        ['🇳🇱 NE TCP Reality', '🇳🇱 NE CAS TCP Reality'],
        ['GE TCP Reality', 'GE CAS TCP Reality'],
        ['🇸🇪 SWE XHTTP Reality', '🇸🇪 SWE CAS XHTTP Reality'],
        ['🇩🇪 Naive HTTPS', '🇩🇪 CAS Naive HTTPS'],
        ['TCP Reality', 'CAS TCP Reality'],
        ['NE Mieru UDP', 'NE CAS Mieru UDP'],
    ]) {
        assert.equal(formatCascadeRemark(direct, false), direct);
        assert.equal(formatCascadeRemark(direct, true), cascade);
        assert.equal(formatCascadeRemark(cascade, true), cascade);
    }
});
test('Mieru native URI contains aligned ports and protocols, compatible clients keep primary', () => {
    const settings = parseMieruOptions(18443, {
        transport: 'TCP',
        mtu: 1400,
        extraPortBindings: [{ protocol: 'UDP', portRange: '20000-20004' }],
    });
    const link = createMieruShareLink('42', 'test-only', 'example.com', 18443, 'TCP', 'test', {
        extraPortBindings: settings.bindings.slice(1),
        mtu: settings.mtu,
    });
    const uri = new URL(link);
    assert.deepEqual(uri.searchParams.getAll('port'), ['18443', '20000-20004']);
    assert.deepEqual(uri.searchParams.getAll('protocol'), ['TCP', 'UDP']);
    assert.equal(uri.searchParams.get('mtu'), '1400');
    assert.equal(nativeLinksToSingBox([link])[0].server_port, 18443);
    const full = nativeLinksToSingBox([link], [], true)[0];
    assert.deepEqual(full.portBindings, [
        { protocol: 'TCP', port: 18443 },
        { protocol: 'UDP', portRange: '20000-20004' },
    ]);
    assert.equal(full.server_port, undefined);
});
test('legacy URI unchanged', () =>
    assert.equal(
        createMieruShareLink('42', 'test-only', 'example.com', 18443, 'TCP', 'test'),
        'mierus://42:test-only@example.com?profile=test&port=18443&protocol=TCP',
    ));

test('native Mieru share URI transmits supported client options', () => {
    const settings = parseMieruOptions(18443, {
        transport: 'TCP',
        multiplexing: 'MULTIPLEXING_HIGH',
        handshakeMode: 'HANDSHAKE_STANDARD',
        tcpIdleSeconds: 120,
    });
    const uri = new URL(
        createMieruShareLink('42', 'test-only', 'example.com', 18443, 'TCP', 'test', settings),
    );
    assert.equal(uri.searchParams.get('multiplexing'), 'MULTIPLEXING_HIGH');
    assert.equal(uri.searchParams.get('handshake-mode'), 'HANDSHAKE_STANDARD');
    assert.equal(uri.searchParams.has('tcpIdleSeconds'), false);
});

test('Naive HTTP/3 URI and client JSON use only the selected host options', () => {
    const host = {
        protocol: 'naive',
        protocolOptions: {
            username: '42',
            password: 'test-only',
            clientOptions: parseNaiveOptions({
                naiveTransport: 'h3',
                naiveClientWindowMiB: 8,
                naiveClientUdpOverTcp: true,
            }).client,
        },
        address: 'example.com',
        port: 18446,
        finalRemark: 'test',
        metadata: { excludeFromSubscriptionTypes: [], isDisabled: false, isHidden: false },
    };
    const links = generateNaiveShareLinks([host]);
    assert.match(links[0], /^naive\+quic:\/\//);
    const out = nativeLinksToSingBox(links, [host])[0];
    assert.equal(out.quic, true);
    assert.equal(out.stream_receive_window, '8MB');
    assert.deepEqual(out.udp_over_tcp, { enabled: true });
    assert.equal(out.tls.server_name, 'example.com');
    assert.equal(nativeLinksToSingBox(links, [])[0].stream_receive_window, undefined);
    assert.equal(
        generateNaiveShareLinks([
            { ...host, protocolOptions: { ...host.protocolOptions, clientOptions: {} } },
        ])[0].startsWith('naive+https:'),
        true,
    );
});

test('AEXVA full Mieru rejects invalid port ranges and mismatched transport arrays', () => {
    const base = 'mierus://42:test-only@example.com?profile=test&port=18443&protocol=TCP';
    assert.deepEqual(nativeLinksToSingBox([base + '&port=20000-19999&protocol=UDP'], [], true), []);
    assert.deepEqual(nativeLinksToSingBox([base + '&port=20000'], [], true), []);
});

test('AEXVA v3 includes Mieru UDP MTU and OFF; v2 and external clients stay compatible', () => {
    const link = createMieruShareLink('42', 'test-only', 'example.com', 18443, 'UDP', 'test', {
        mtu: 1400,
        multiplexing: 'MULTIPLEXING_OFF',
        handshakeMode: 'HANDSHAKE_STANDARD',
    });
    const [outbound] = nativeLinksToSingBox([link], [], true, true);
    assert.equal(outbound.mtu, 1400);
    assert.equal(outbound.multiplexing, 'MULTIPLEXING_OFF');
    assert.equal(outbound.handshake_mode, 'HANDSHAKE_STANDARD');
    assert.deepEqual(nativeLinksToSingBox([link], [], true), []);
    const [legacy] = nativeLinksToSingBox([link]);
    assert.equal(legacy.mtu, undefined);
    assert.equal(legacy.multiplexing, undefined);
    assert.deepEqual(
        nativeLinksToSingBox([link.replace('mtu=1400', 'mtu=999')], [], true, true),
        [],
    );
});
