import { isIP } from 'node:net';

import type { HostWithRawInbound } from '@modules/hosts/entities/host-with-inbound-tag.entity';
import type { ResolvedProxyConfig } from '@modules/subscription-template/resolve-proxy/interfaces';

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
    return `mierus://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${authority}?${query}`;
}

export function generateMieruShareLinks(
    hosts: HostWithRawInbound[],
    resolved: ResolvedProxyConfig[],
    username: string,
    password: string,
): string[] {
    const allowed = new Map(
        nativeVisibleHosts(resolved)
            .filter(
                (host) =>
                    !host.metadata.excludeFromSubscriptionTypes.includes('MIHOMO') &&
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
            const name = `${remark} - ${server.nodeName}${server.entryCountryCode ? ' (cascade ' + server.entryCountryCode + ')' : ''}`;
            const link = createMieruShareLink(
                username,
                password,
                server.address,
                server.port,
                server.protocol,
                name,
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
export function generateNaiveShareLinks(resolved: ResolvedProxyConfig[]): string[] {
    const links: string[] = [];
    for (const host of nativeVisibleHosts(resolved)) {
        if (
            host.protocol !== 'naive' ||
            host.metadata.excludeFromSubscriptionTypes.includes('XRAY_BASE64')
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
        const { username, password } = host.protocolOptions;
        links.push(
            `naive+https://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host.address}:${host.port}#${encodeURIComponent(host.finalRemark)}`,
        );
    }
    return [...new Set(links)];
}
