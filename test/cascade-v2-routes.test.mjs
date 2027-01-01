import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
const source = readFileSync(
    new URL('../src/modules/metadata/cascade-v2-routes.ts', import.meta.url),
    'utf8',
);
const {
    normalizeRoutes,
    readCascadeV2,
    resolveCascadeHost,
    mapCascadeBindings,
    remapCascadeDownload,
} = await import(
    'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(source)).toString('base64')
);
const routes = [
    { protocol: 'TCP', exitPort: 18443, entryPort: 443 },
    { protocol: 'TCP', exitPort: 18444, entryPort: 8444 },
    { protocol: 'UDP', exitPort: 18445, entryPort: 443 },
    { protocol: 'UDP', exitPort: 18446, entryPort: 444 },
];
const base = {
    version: 2,
    enabled: true,
    entryAddress: '198.51.100.1',
    entryHostname: 'relay.example.com',
    countryCode: 'SE',
    exitAddress: '198.51.100.2',
    targetAddress: '10.0.0.2',
    controlPort: 9443,
    mode: 'only',
    routes,
};
test('validates mappings, same TCP and UDP port allowed, duplicate/control clash rejected', () => {
    assert.deepEqual(normalizeRoutes(routes, 9443), routes);
    assert.equal(normalizeRoutes([...routes, routes[0]], 9443), null);
    assert.equal(normalizeRoutes([{ ...routes[0], entryPort: 9443 }], 9443), null);
});
test('uses relay endpoint for VLESS, TLS hostname for Naive, blocks missing mapping and changed node', () => {
    const c = readCascadeV2(base);
    assert.ok(c);
    assert.equal(
        resolveCascadeHost(c, base.exitAddress, 18443, 'TCP', false).address,
        base.entryAddress,
    );
    assert.equal(
        resolveCascadeHost(c, base.exitAddress, 18445, 'UDP', true).address,
        base.entryHostname,
    );
    assert.equal(resolveCascadeHost(c, base.exitAddress, 18444, 'UDP', true).blocked, true);
    assert.equal(resolveCascadeHost(c, '1.2.3.4', 18443, 'TCP', false).blocked, true);
    assert.equal(
        resolveCascadeHost({ ...c, entryHostname: undefined }, base.exitAddress, 18443, 'TCP', true)
            .blocked,
        true,
    );
});
test('XHTTP separate download leg is mapped or withheld', () => {
    const cascade = readCascadeV2(base);
    const route = resolveCascadeHost(cascade, base.exitAddress, 18443, 'TCP', false);
    assert.deepEqual(
        remapCascadeDownload(
            { downloadSettings: { address: base.exitAddress, port: 18444, security: 'reality' } },
            route,
            base.exitAddress,
        ),
        {
            extra: {
                downloadSettings: { address: base.entryAddress, port: 8444, security: 'reality' },
            },
        },
    );
    assert.equal(
        remapCascadeDownload(
            { download_settings: { address: 'unrelated.example', port: 18444 } },
            route,
            base.exitAddress,
        ),
        null,
    );
    assert.equal(
        remapCascadeDownload(
            { downloadSettings: { address: base.exitAddress, port: 1234 } },
            route,
            base.exitAddress,
        ),
        null,
    );
});
test('Mieru ranges remap only provisioned ports', () => {
    const c = readCascadeV2(base);
    assert.deepEqual(mapCascadeBindings(c, [{ protocol: 'UDP', portRange: '18445-18449' }]), [
        { protocol: 'UDP', portRange: '443-444' },
    ]);
});

const moduleUrl = (code) =>
    'data:text/javascript;base64,' + Buffer.from(stripTypeScriptTypes(code)).toString('base64');
const planModule = readFileSync(
    new URL('../src/modules/metadata/relay-install-plan.ts', import.meta.url),
    'utf8',
)
    .replace(
        "'@common/helpers/xray-config/native-protocol-options'",
        JSON.stringify(
            moduleUrl(
                readFileSync(
                    new URL(
                        '../src/common/helpers/xray-config/native-protocol-options.ts',
                        import.meta.url,
                    ),
                    'utf8',
                ),
            ),
        ),
    )
    .replace(
        "'./aexva-cascade'",
        JSON.stringify(
            moduleUrl(
                "export const asRecord = v => v && typeof v === 'object' && !Array.isArray(v) ? v : {};",
            ),
        ),
    )
    .replace("'./cascade-v2-routes'", JSON.stringify(moduleUrl(source)));
const { deriveRelayRoutes } = await import(moduleUrl(planModule));
test('automatic relay derives VLESS, XHTTP, Naive QUIC and Mieru hopping ports', () => {
    const address = '1.2.3.4';
    const hosts = [
        { address, port: 443, type: 'vless', raw: { streamSettings: { network: 'tcp' } } },
        {
            address,
            port: 8443,
            type: 'vless',
            raw: { streamSettings: { network: 'xhttp' } },
            xhttpExtraParams: { downloadSettings: { address, port: 8444 } },
        },
        {
            address,
            port: 12345,
            type: 'mieru',
            raw: {
                port: 12345,
                settings: {
                    transport: 'TCP',
                    extraPortBindings: [{ protocol: 'UDP', portRange: '12346-12348' }],
                },
            },
        },
        { address, port: 443, type: 'naive', raw: { settings: { naiveTransport: 'h3' } } },
    ];
    const routes = deriveRelayRoutes(hosts, address);
    assert.deepEqual(
        routes.map((r) => r.protocol + ':' + r.entryPort),
        [
            'TCP:443',
            'TCP:8443',
            'TCP:8444',
            'TCP:12345',
            'UDP:443',
            'UDP:12346',
            'UDP:12347',
            'UDP:12348',
        ],
    );
    assert.ok(routes.every((r) => r.entryPort === r.exitPort));
    assert.throws(
        () =>
            deriveRelayRoutes(
                [
                    {
                        ...hosts[1],
                        xhttpExtraParams: {
                            downloadSettings: { address: 'another.example', port: 8444 },
                        },
                    },
                ],
                address,
            ),
        /must belong/,
    );
});

test('protocol recovery is limited to explicit native sync failures', async () => {
    const source = readFileSync(
        new URL('../src/queue/_nodes/processors/native-protocol-health.ts', import.meta.url),
        'utf8',
    );
    const { normalizeNativeHealth, wantsNativeRecovery } = await import(
        'data:text/javascript;base64,' +
            Buffer.from(stripTypeScriptTypes(source)).toString('base64')
    );
    for (const raw of [
        null,
        undefined,
        {},
        { mieru: 'invented', naive: 'disabled' },
        { mieru: 'online', naive: 'idle' },
    ]) {
        assert.equal(wantsNativeRecovery(normalizeNativeHealth(raw)), false);
    }
    assert.equal(
        wantsNativeRecovery(normalizeNativeHealth({ mieru: 'sync-required', naive: 'online' })),
        true,
    );
    assert.equal(
        wantsNativeRecovery(normalizeNativeHealth({ mieru: 'idle', naive: 'sync-required' })),
        true,
    );
});
