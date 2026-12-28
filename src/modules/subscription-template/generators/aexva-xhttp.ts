/** XHTTP transport options supported by the pinned Hiddify sing-box fork.
 * Never pass arbitrary Xray fields into sing-box's strict JSON decoder.
 */
type JsonObject = Record<string, unknown>;

function object(value: unknown): JsonObject {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as JsonObject)
        : {};
}

function snake(key: string): string {
    return key
        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
        .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
        .toLowerCase();
}

function normalized(input: unknown): JsonObject {
    return Object.fromEntries(
        Object.entries(object(input)).map(([key, value]) => [snake(key), value]),
    );
}

const strings = [
    'host',
    'path',
    'domain_strategy',
    'x_padding_key',
    'x_padding_header',
    'x_padding_placement',
    'x_padding_method',
    'uplink_http_method',
    'session_placement',
    'session_key',
    'seq_placement',
    'seq_key',
    'uplink_data_placement',
    'uplink_data_key',
    'session_id_placement',
    'session_id_key',
    'session_id_table',
];
const booleans = ['no_grpc_header', 'no_sse_header', 'x_padding_obfs_mode'];
const ranges = [
    'x_padding_bytes',
    'sc_max_each_post_bytes',
    'sc_min_posts_interval_ms',
    'sc_stream_up_server_secs',
    'uplink_chunk_size',
    'session_id_length',
];
const xmuxRanges = [
    'max_concurrency',
    'max_connections',
    'c_max_reuse_times',
    'h_max_request_times',
    'h_max_reusable_secs',
];

function range(value: unknown): boolean {
    const valid = (n: unknown) => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
    if (valid(value)) return true;
    if (typeof value === 'string') return /^\d+(?:-\d+)?$/.test(value);
    const v = object(value);
    return valid(v.from) && valid(v.to) && Number(v.from) <= Number(v.to);
}

function copy(
    source: JsonObject,
    target: JsonObject,
    keys: string[],
    valid: (v: unknown) => boolean,
) {
    for (const key of keys) if (valid(source[key])) target[key] = source[key];
}

function base(raw: unknown): JsonObject {
    const source = normalized(raw);
    const result: JsonObject = {};
    copy(source, result, strings, (v) => typeof v === 'string');
    copy(source, result, booleans, (v) => typeof v === 'boolean');
    copy(source, result, ranges, range);
    copy(source, result, ['sc_max_buffered_posts'], Number.isSafeInteger);
    const headers = Object.fromEntries(
        Object.entries(object(source.headers)).filter(
            ([k, v]) => k.toLowerCase() !== 'host' && typeof v === 'string',
        ),
    );
    if (Object.keys(headers).length) result.headers = headers;
    const xmux: JsonObject = {};
    const rawXmux = normalized(source.xmux);
    copy(rawXmux, xmux, xmuxRanges, range);
    copy(rawXmux, xmux, ['h_keep_alive_period'], Number.isSafeInteger);
    if (Object.keys(xmux).length) result.xmux = xmux;
    const h2: JsonObject = {};
    const rawH2 = normalized(source.h2_params);
    copy(
        rawH2,
        h2,
        [
            'max_concurrent_streams',
            'max_decoder_header_table_size',
            'max_encoder_header_table_size',
            'max_read_frame_size',
            'max_receive_buffer_per_connection',
            'max_receive_buffer_per_stream',
        ],
        (v) => Number.isSafeInteger(v) && Number(v) >= 0,
    );
    copy(
        rawH2,
        h2,
        ['strict_max_concurrent_requests', 'permit_prohibited_cipher_suites'],
        (v) => typeof v === 'boolean',
    );
    for (const key of ['send_ping_timeout', 'ping_timeout', 'write_byte_timeout']) {
        const value = rawH2[key];
        if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
            h2[key] = value + 'ns';
        else if (typeof value === 'string') h2[key] = value;
    }
    if (Object.keys(h2).length) result.h2_params = h2;
    return result;
}

function download(raw: unknown): JsonObject | undefined {
    const source = normalized(raw);
    if (
        typeof source.address !== 'string' ||
        !source.address ||
        !Number.isInteger(source.port) ||
        Number(source.port) < 1 ||
        Number(source.port) > 65535
    )
        return;
    if (
        source.security !== undefined &&
        !['none', 'tls', 'reality'].includes(String(source.security))
    )
        return;
    const result: JsonObject = {
        ...base(source),
        ...base(source.xhttp_settings),
        server: source.address,
        server_port: source.port,
    };
    if (source.security === 'tls' || source.security === 'reality') {
        const settings = normalized(
            source.security === 'tls' ? source.tls_settings : source.reality_settings,
        );
        const tls: JsonObject = { enabled: true };
        copy(settings, tls, ['server_name'], (v) => typeof v === 'string');
        if (source.security === 'tls') {
            if (settings.allow_insecure === true) tls.insecure = true;
            if (Array.isArray(settings.alpn) && settings.alpn.every((v) => typeof v === 'string'))
                tls.alpn = settings.alpn;
        } else {
            if (typeof settings.public_key !== 'string' || !settings.public_key) return;
            tls.reality = {
                enabled: true,
                public_key: settings.public_key,
                ...(typeof settings.short_id === 'string' ? { short_id: settings.short_id } : {}),
            };
        }
        if (typeof settings.fingerprint === 'string' && settings.fingerprint) {
            tls.utls = { enabled: true, fingerprint: settings.fingerprint };
        }
        result.tls = tls;
    }
    return result;
}

export function buildAexvaXhttp(options: {
    path: string | null;
    host: string | null;
    mode: string;
    extra: JsonObject | null;
}): { type: 'xhttp'; mode: string } & JsonObject {
    const extra = normalized(options.extra);
    const result = {
        ...base(extra),
        type: 'xhttp' as const,
        mode: ['auto', 'packet-up', 'stream-up', 'stream-one'].includes(options.mode)
            ? options.mode
            : 'auto',
        ...(options.host ? { host: options.host } : {}),
        ...(options.path ? { path: options.path } : {}),
    };
    if (extra.download_settings !== undefined) {
        const leg = download(extra.download_settings);
        // Do not silently drop a configured download leg: it would connect to the wrong server.
        if (!leg) throw new Error('Unsupported XHTTP download settings');
        return { ...result, download: leg };
    }
    return result;
}
