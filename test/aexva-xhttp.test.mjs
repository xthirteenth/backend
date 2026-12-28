import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
const { buildAexvaXhttp } = await import('data:text/javascript;base64,' +
    Buffer.from(stripTypeScriptTypes(readFileSync(new URL('../src/modules/subscription-template/generators/aexva-xhttp.ts', import.meta.url), 'utf8'))).toString('base64'));
test('AEXVA translates XHTTP config using the pinned fork field names', () => {
    const transport = buildAexvaXhttp({
        path: '/test', host: 'example.com', mode: 'packet-up',
        extra: { xPaddingBytes: '100-1000', noGRPCHeader: true,
            headers: { 'X-Test': 'value', Host: 'bad.example' },
            xmux: { maxConcurrency: '2-4' }, h2Params: { sendPingTimeout: 1000000000 },
            unknownField: 123 },
    });
    assert.deepEqual(transport, { type: 'xhttp', mode: 'packet-up', path: '/test', host: 'example.com',
        x_padding_bytes: '100-1000', no_grpc_header: true,
        headers: { 'X-Test': 'value' }, xmux: { max_concurrency: '2-4' },
        h2_params: { send_ping_timeout: '1000000000ns' } });
});
test('AEXVA download leg preserves the selected address, path and TLS', () => {
    const transport = buildAexvaXhttp({path: '/', host: null, mode: 'stream-up',
        extra: { downloadSettings: { address: 'download.example.com', port: 443, security: 'tls',
            tlsSettings: { serverName: 'download.example.com', alpn: ['h2'] },
            xhttpSettings: { path: '/download' } } } });
    assert.deepEqual(transport.download, {server: 'download.example.com', server_port: 443,
        path: '/download', tls: {enabled: true, server_name: 'download.example.com', alpn: ['h2']}});
});
test('AEXVA refuses incomplete separate download leg', () => {
    assert.throws(() => buildAexvaXhttp({path: '/', host: null, mode: 'auto',
        extra: {downloadSettings: {address: 'example.com'}}}));
});
