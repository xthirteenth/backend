import { isIP } from 'node:net';

import type { HostWithRawInbound } from '@modules/hosts/entities/host-with-inbound-tag.entity';
import type { ResolvedProxyConfig } from '@modules/subscription-template/resolve-proxy/interfaces';

/** Preserve the configured exit-region label and mark only the relayed endpoint. */
export function formatCascadeRemark(remark: string, cascaded: boolean): string {
    if (!cascaded) return remark;
    const flag = remark.match(/^\p{Regional_Indicator}{2}\s*/u)?.[0] ?? '';
    const afterFlag = remark.slice(flag.length);
    const region =
        afterFlag.match(/^(?!(?:CAS|TCP|UDP|TLS|SSH)\b)[A-Z]{2,3}(?=\s|$)\s*/)?.[0] ?? '';
    const prefix = flag + region;
    const rest = remark.slice(prefix.length).trimStart();
    if (/^CAS(?:\s|$)/.test(rest)) return remark;
    return [prefix.trimEnd(), 'CAS', rest].filter(Boolean).join(' ');
}

export function nativeLinksEnabled(metadata: unknown): boolean {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
    const aexva = (metadata as Record<string, unknown>).aexva;
    return (
        !!aexva &&
        typeof aexva === 'object' &&
        !Array.isArray(aexva) &&
        (aexva as Record<string, unknown>).nativeLinksEnabled === true
    );
}

export function nativeVisibleHosts(
    resolved: ResolvedProxyConfig[],
    permittedHostUuids?: ReadonlySet<string>,
): ResolvedProxyConfig[] {
    return resolved.filter(
        (host) =>
            !host.metadata.isDisabled &&
            !host.metadata.isHidden &&
            (!permittedHostUuids || permittedHostUuids.has(host.metadata.uuid)),
    );
}

/** Upstream Mieru simple share URL (not a fabricated mieru:// URI). */
export function createMieruShareLink(
    username: string,
    password: string,
    address: string,
    port: number,
    protocol: 'TCP' | 'UDP',
    profile: string,
    options?: {
        extraPortBindings?: import('@common/helpers/xray-config/native-protocol-options').MieruPortBinding[];
        mtu?: number;
        multiplexing?: import('@common/helpers/xray-config/native-protocol-options').MieruMultiplexing;
        handshakeMode?: import('@common/helpers/xray-config/native-protocol-options').MieruHandshake;
    },
): string | null {
    if (
        !username ||
        !password ||
        !profile ||
        !Number.isInteger(port) ||
        port < 1 ||
        port > 65535 ||
        (protocol !== 'TCP' && protocol !== 'UDP')
    )
        return null;
    const host = address.trim();
    const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
    if (!isIP(bare) && !/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(bare)) return null;
    const authority = isIP(bare) === 6 ? `[${bare}]` : bare;
    const query = new URLSearchParams({ profile, port: String(port), protocol });
    for (const binding of options?.extraPortBindings ?? []) {
        query.append('port', binding.portRange ?? String(binding.port));
        query.append('protocol', binding.protocol);
    }
    if (options?.mtu) query.set('mtu', String(options.mtu));
    if (options?.multiplexing) query.set('multiplexing', options.multiplexing);
    if (options?.handshakeMode) query.set('handshake-mode', options.handshakeMode);
    return `mierus://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${authority}?${query}`;
}

export function generateMieruShareLinks(
    hosts: HostWithRawInbound[],
    resolved: ResolvedProxyConfig[],
    username: string,
    password: string,
    target?: 'SINGBOX' | 'XRAY_BASE64',
): string[] {
    const allowed = new Map(
        nativeVisibleHosts(resolved)
            .filter((host) =>
                target
                    ? !host.metadata.excludeFromSubscriptionTypes.includes(target)
                    : !host.metadata.excludeFromSubscriptionTypes.includes('MIHOMO') &&
                      !host.metadata.excludeFromSubscriptionTypes.includes('SINGBOX'),
            )
            .map((host) => [host.metadata.uuid, host.finalRemark]),
    );
    const emitted = new Set<string>();
    const links: string[] = [];
    for (const host of hosts) {
        const remark = allowed.get(host.uuid);
        if (remark === undefined) continue;
        for (const server of host.mieruServers) {
            const id = JSON.stringify([
                server.nodeUuid,
                server.entryCountryCode ?? '',
                server.address.trim(),
                server.port,
                server.protocol,
            ]);
            if (emitted.has(id)) continue;
            const name = `${formatCascadeRemark(remark, !!server.entryCountryCode)} - ${server.nodeName}`;
            const link = createMieruShareLink(
                username,
                password,
                server.address,
                server.port,
                server.protocol,
                name,
                server,
            );
            if (link) {
                links.push(link);
                emitted.add(id);
            }
        }
    }
    return links;
}

/** NaiveProxy URI draft uses naive+https, with the TLS endpoint hostname.
 * Never emit an IP or randomized/invalid hostname for certificate verification. */
export function generateNaiveShareLinks(
    resolved: ResolvedProxyConfig[],
    target: 'SINGBOX' | 'XRAY_BASE64' = 'XRAY_BASE64',
): string[] {
    const links: string[] = [];
    for (const host of nativeVisibleHosts(resolved)) {
        if (
            host.protocol !== 'naive' ||
            host.metadata.excludeFromSubscriptionTypes.includes(target)
        )
            continue;
        if (
            !/^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z][a-zA-Z0-9-]*$/.test(
                host.address,
            ) ||
            isIP(host.address) ||
            !Number.isInteger(host.port) ||
            host.port < 1 ||
            host.port > 65535
        )
            continue;
        const { username, password, clientOptions } = host.protocolOptions;
        links.push(
            `naive+${clientOptions?.quic ? 'quic' : 'https'}://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host.address}:${host.port}#${encodeURIComponent(host.finalRemark)}`,
        );
    }
    return [...new Set(links)];
}

export interface NativeSingBoxOutbound {
    type: 'mieru' | 'naive';
    quic?: true;
    quic_congestion_control?: string;
    quic_session_receive_window?: string;
    insecure_concurrency?: number;
    stream_receive_window?: string;
    udp_over_tcp?: { enabled: boolean };
    tag: string;
    server: string;
    server_port?: number;
    portBindings?: { protocol: 'TCP' | 'UDP'; port?: number; portRange?: string }[];
    mtu?: number;
    multiplexing?: string;
    handshake_mode?: string;
    username: string;
    password: string;
    transport?: 'TCP' | 'UDP';
    tls?: { enabled: true; server_name: string };
}

export function nativeClientKind(userAgent: string): 'karing' | 'shadowrocket' | null {
    if (/\bKaring(?:[\s/]|$)/i.test(userAgent)) return 'karing';
    if (/\bShadowrocket(?:[\s/]|$)/i.test(userAgent)) return 'shadowrocket';
    return null;
}

/** Convert the same validated, entitled native URI keys into Karing's outbound format. */
export function nativeLinksToSingBox(
    links: string[],
    resolved: ResolvedProxyConfig[] = [],
    fullMieru = false,
    extendedMieru = false,
): NativeSingBoxOutbound[] {
    const outbounds: NativeSingBoxOutbound[] = [];
    for (const link of links) {
        try {
            const uri = new URL(link);
            const server = uri.hostname.replace(/^\[|\]$/g, '');
            const username = decodeURIComponent(uri.username);
            const password = decodeURIComponent(uri.password);
            if (uri.protocol === 'mierus:') {
                const port = Number(uri.searchParams.get('port'));
                const transport = uri.searchParams.get('protocol');
                const tag = uri.searchParams.get('profile');
                if (!tag || (transport !== 'TCP' && transport !== 'UDP')) continue;
                if (
                    !username ||
                    !password ||
                    !server ||
                    !Number.isInteger(port) ||
                    port < 1 ||
                    port > 65535
                )
                    continue;
                const ports = uri.searchParams.getAll('port');
                const protocols = uri.searchParams.getAll('protocol');
                const multiplexing = uri.searchParams.get('multiplexing');
                const handshake = uri.searchParams.get('handshake-mode');
                const mtu = uri.searchParams.get('mtu');
                if (
                    fullMieru &&
                    extendedMieru &&
                    mtu !== null &&
                    (!/^\d+$/.test(mtu) || Number(mtu) < 1280 || Number(mtu) > 1500)
                )
                    continue;
                if (
                    fullMieru &&
                    ((multiplexing !== null &&
                        ![
                            'MULTIPLEXING_DEFAULT',
                            ...(extendedMieru ? ['MULTIPLEXING_OFF'] : []),
                            'MULTIPLEXING_LOW',
                            'MULTIPLEXING_MIDDLE',
                            'MULTIPLEXING_HIGH',
                        ].includes(multiplexing)) ||
                        (handshake !== null &&
                            ![
                                'HANDSHAKE_DEFAULT',
                                'HANDSHAKE_STANDARD',
                                'HANDSHAKE_NO_WAIT',
                            ].includes(handshake)))
                )
                    continue;
                if (
                    fullMieru &&
                    (ports.length !== protocols.length ||
                        ports.some((binding, i) => {
                            const bounds = binding.split('-').map(Number);
                            return (
                                !/^\d+(?:-\d+)?$/.test(binding) ||
                                bounds.some((n) => !Number.isInteger(n) || n < 1 || n > 65535) ||
                                (bounds.length === 2 && bounds[0] > bounds[1]) ||
                                (protocols[i] !== 'TCP' && protocols[i] !== 'UDP')
                            );
                        }))
                )
                    continue;
                outbounds.push({
                    type: 'mieru',
                    tag,
                    server,
                    ...(fullMieru
                        ? {
                              portBindings: ports.map((binding, i) => ({
                                  protocol: protocols[i] as 'TCP' | 'UDP',
                                  ...(binding.includes('-')
                                      ? { portRange: binding }
                                      : { port: Number(binding) }),
                              })),
                              ...(extendedMieru && mtu !== null ? { mtu: Number(mtu) } : {}),
                              ...(multiplexing !== null ? { multiplexing } : {}),
                              ...(handshake !== null ? { handshake_mode: handshake } : {}),
                          }
                        : { server_port: port, transport }),
                    username,
                    password,
                });
            } else if (uri.protocol === 'naive+https:' || uri.protocol === 'naive+quic:') {
                const port = Number(uri.port);
                const tag = decodeURIComponent(uri.hash.slice(1));
                if (
                    !tag ||
                    !username ||
                    !password ||
                    !server ||
                    !Number.isInteger(port) ||
                    port < 1 ||
                    port > 65535
                )
                    continue;
                const host = resolved.find(
                    (h) =>
                        h.protocol === 'naive' &&
                        h.address === server &&
                        h.port === port &&
                        h.finalRemark === tag &&
                        h.protocolOptions.username === username &&
                        h.protocolOptions.password === password &&
                        Boolean(h.protocolOptions.clientOptions?.quic) ===
                            (uri.protocol === 'naive+quic:'),
                );
                outbounds.push({
                    ...(host?.protocol === 'naive' ? host.protocolOptions.clientOptions : {}),
                    ...(uri.protocol === 'naive+quic:' ? { quic: true as const } : {}),
                    type: 'naive',
                    tag,
                    server,
                    server_port: port,
                    username,
                    password,
                    tls: { enabled: true, server_name: server },
                });
            }
        } catch {
            // Invalid or unsupported share links never invalidate a user's subscription.
        }
    }
    return outbounds;
}
