import { Injectable } from '@nestjs/common';

import { HostWithRawInbound } from '@modules/hosts/entities/host-with-inbound-tag.entity';
import { formatCascadeRemark } from '@modules/subscription/utils/native-links';
import { UserEntity } from '@modules/users/entities';

import { ResolvedProxyConfig } from '../resolve-proxy/interfaces';

export interface IMieruProxyNode {
    [key: string]: unknown;
    name: string;
    password: string;
    port: number;
    server: string;
    transport: 'TCP' | 'UDP';
    type: 'mieru';
    udp: boolean;
    username: string;
}

@Injectable()
export class MieruGeneratorService {
    public generateProxyNodes(
        hosts: HostWithRawInbound[],
        resolvedHosts: ResolvedProxyConfig[],
        user: UserEntity,
        includeHidden = false,
    ): IMieruProxyNode[] {
        const resolvedRemarks = new Map(
            resolvedHosts
                .filter((host) => !host.metadata.excludeFromSubscriptionTypes.includes('MIHOMO'))
                .filter((host) => includeHidden || !host.metadata.isHidden)
                .map((host) => [host.metadata.uuid, host.finalRemark] as const),
        );
        const emittedNodes = new Set<string>();
        const proxies: IMieruProxyNode[] = [];

        for (const host of hosts) {
            const remark = resolvedRemarks.get(host.uuid);
            if (!remark) {
                continue;
            }

            for (const server of host.mieruServers) {
                const id = JSON.stringify([
                    server.nodeUuid,
                    server.entryCountryCode ?? '',
                    server.address.trim(),
                    server.port,
                    server.protocol,
                ]);
                if (emittedNodes.has(id)) {
                    continue;
                }

                const address = server.address.trim();
                if (!address || /[\s/@?#]/.test(address)) {
                    continue;
                }

                proxies.push({
                    name: `${formatCascadeRemark(remark, !!server.entryCountryCode)} - ${server.nodeName}`,
                    type: 'mieru',
                    server: address,
                    port: server.port,
                    transport: server.protocol,
                    udp: true,
                    username: user.id.toString(),
                    password: user.vlessUuid,
                });
                emittedNodes.add(id);
            }
        }

        return proxies;
    }
}
