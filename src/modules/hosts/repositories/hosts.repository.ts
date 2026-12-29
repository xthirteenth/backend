import type { IHostMieruServer } from '../entities/host-with-inbound-tag.entity';

import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Prisma } from '@prisma/client';
import { sql } from 'kysely';
import { IReorderHost } from 'src/modules/hosts/interfaces/reorder-host.interface';

import { Injectable } from '@nestjs/common';

import { TxKyselyService } from '@common/database';
import { getKyselyUuid } from '@common/helpers';
import { values } from '@common/helpers/kysely/values';
import { parseMieruOptions } from '@common/helpers/xray-config/native-protocol-options';
import { ICrud } from '@common/types/crud-port';
import { INTERNAL_SQUADS_MODE } from '@libs/contracts/constants';

import {
    enabledCascadeV2,
    readCascadeV2,
    mapCascadePort,
    mapCascadeBindings,
    resolveCascadeHost,
} from '@modules/metadata/cascade-v2-routes';
import type { CascadeHostRoute, CascadeTransport } from '@modules/metadata/cascade-v2-routes';

import { HostsEntity } from '../entities/hosts.entity';
import { HostsConverter } from '../hosts.converter';

const INCLUDE_RELATED = {
    nodes: {
        select: {
            nodeUuid: true,
        },
    },
    internalSquads: {
        select: {
            squadUuid: true,
        },
    },
} as const;

@Injectable()
export class HostsRepository implements ICrud<HostsEntity> {
    constructor(
        private readonly prisma: TransactionHost<TransactionalAdapterPrisma>,
        private readonly qb: TxKyselyService,
        private readonly hostsConverter: HostsConverter,
    ) {}

    public async create(entity: HostsEntity): Promise<HostsEntity> {
        const model = this.hostsConverter.fromEntityToPrismaModel(entity);
        const result = await this.prisma.tx.hosts.create({
            data: {
                ...model,
                xhttpExtraParams: model.xhttpExtraParams as Prisma.InputJsonValue,
                muxParams: model.muxParams as Prisma.InputJsonValue,
                sockoptParams: model.sockoptParams as Prisma.InputJsonValue,
                finalMask: model.finalMask as Prisma.InputJsonValue,
            },
            include: INCLUDE_RELATED,
        });

        return this.hostsConverter.fromPrismaModelToEntity(result);
    }

    public async findByUUID(uuid: string): Promise<HostsEntity | null> {
        const result = await this.prisma.tx.hosts.findUnique({
            where: { uuid },
            include: INCLUDE_RELATED,
        });
        if (!result) {
            return null;
        }
        return this.hostsConverter.fromPrismaModelToEntity(result);
    }

    public async update({
        uuid,
        ...data
    }: Partial<Omit<HostsEntity, 'internalSquads' | 'nodes'>>): Promise<HostsEntity> {
        const result = await this.prisma.tx.hosts.update({
            where: {
                uuid,
            },
            data: {
                ...data,
                xhttpExtraParams: data.xhttpExtraParams as Prisma.InputJsonValue,
                muxParams: data.muxParams as Prisma.InputJsonValue,
                sockoptParams: data.sockoptParams as Prisma.InputJsonValue,
                finalMask: data.finalMask as Prisma.InputJsonValue,
            },
            include: INCLUDE_RELATED,
        });

        return this.hostsConverter.fromPrismaModelToEntity(result);
    }

    public async updateMany({
        uuids,
        data,
    }: {
        uuids: string[];
        data: Partial<Omit<HostsEntity, 'internalSquads' | 'nodes'>>;
    }): Promise<number> {
        const result = await this.prisma.tx.hosts.updateMany({
            where: {
                uuid: {
                    in: uuids,
                },
            },
            data: {
                ...data,
                xhttpExtraParams: data.xhttpExtraParams as Prisma.InputJsonValue,
                muxParams: data.muxParams as Prisma.InputJsonValue,
                sockoptParams: data.sockoptParams as Prisma.InputJsonValue,
                finalMask: data.finalMask as Prisma.InputJsonValue,
            },
        });

        return result.count;
    }

    public async findByCriteria(
        dto: Omit<
            Partial<HostsEntity>,
            | 'xhttpExtraParams'
            | 'muxParams'
            | 'sockoptParams'
            | 'nodes'
            | 'internalSquads'
            | 'excludeFromSubscriptionTypes'
            | 'finalMask'
            | 'tags'
            | 'mapper'
            | 'includeInSrrRules'
        >,
    ): Promise<HostsEntity[]> {
        const list = await this.prisma.tx.hosts.findMany({
            where: dto,
            include: INCLUDE_RELATED,
        });
        return this.hostsConverter.fromPrismaModelsToEntities(list);
    }

    public async findAll(): Promise<HostsEntity[]> {
        const list = await this.prisma.tx.hosts.findMany({
            orderBy: {
                viewPosition: 'asc',
            },
            include: INCLUDE_RELATED,
        });
        return this.hostsConverter.fromPrismaModelsToEntities(list);
    }

    public async deleteByUUID(uuid: string): Promise<boolean> {
        const result = await this.prisma.tx.hosts.delete({ where: { uuid } });
        return !!result;
    }

    public async deleteMany(uuids: string[]): Promise<boolean> {
        const result = await this.prisma.tx.hosts.deleteMany({ where: { uuid: { in: uuids } } });
        return !!result;
    }

    public async enableMany(uuids: string[]): Promise<boolean> {
        const result = await this.prisma.tx.hosts.updateMany({
            where: { uuid: { in: uuids } },
            data: { isDisabled: false },
        });
        return !!result;
    }

    public async disableMany(uuids: string[]): Promise<boolean> {
        const result = await this.prisma.tx.hosts.updateMany({
            where: { uuid: { in: uuids } },
            data: { isDisabled: true },
        });
        return !!result;
    }

    public async findActiveHostsByUserId(
        userId: bigint,
        returnDisabledHosts: boolean = false,
        returnHiddenHosts: boolean = false,
    ) {
        return await this.qb.kysely
            .selectFrom('hosts')
            .selectAll('hosts')
            .where((eb) =>
                eb.exists(
                    eb
                        .selectFrom('internalSquadInbounds')
                        .innerJoin(
                            'internalSquadMembers',
                            'internalSquadMembers.internalSquadUuid',
                            'internalSquadInbounds.internalSquadUuid',
                        )
                        .whereRef(
                            'internalSquadInbounds.inboundUuid',
                            '=',
                            'hosts.configProfileInboundUuid',
                        )
                        .where('internalSquadMembers.userId', '=', userId)
                        .where((eb2) =>
                            eb2(
                                eb2.exists(
                                    eb2
                                        .selectFrom('internalSquadHostLinks')
                                        .whereRef(
                                            'internalSquadHostLinks.hostUuid',
                                            '=',
                                            'hosts.uuid',
                                        )
                                        .whereRef(
                                            'internalSquadHostLinks.squadUuid',
                                            '=',
                                            'internalSquadInbounds.internalSquadUuid',
                                        )
                                        .select(eb2.val(1).as('one')),
                                ),
                                '=',
                                eb2.parens(
                                    'hosts.internalSquadsMode',
                                    '=',
                                    INTERNAL_SQUADS_MODE.ALLOW_ONLY,
                                ),
                            ),
                        )
                        .select(eb.val(1).as('one')),
                ),
            )
            .$if(!returnDisabledHosts, (eb) => eb.where('hosts.isDisabled', '=', false))
            .$if(!returnHiddenHosts, (eb) => eb.where('hosts.isHidden', '=', false))
            .orderBy('hosts.viewPosition', 'asc')
            .execute();
    }

    public async getMieruServersByHostUuids(
        hostUuids: string[],
    ): Promise<Map<string, IHostMieruServer[]>> {
        const result = new Map<string, IHostMieruServer[]>();

        if (hostUuids.length === 0) {
            return result;
        }

        const relations = await this.prisma.tx.hostsToNodes.findMany({
            where: {
                hostUuid: { in: hostUuids },
                node: { isDisabled: false },
            },
            select: {
                hostUuid: true,
                host: {
                    select: {
                        configProfileInboundUuid: true,
                        address: true,
                        port: true,
                        configProfileInbounds: { select: { type: true, rawInbound: true } },
                    },
                },
                node: {
                    select: {
                        uuid: true,
                        name: true,
                        address: true,
                        countryCode: true,
                        configProfileInboundsToNodes: {
                            select: { configProfileInboundUuid: true },
                        },
                        nodeMetas: { select: { metadata: true } },
                    },
                },
            },
        });

        for (const relation of relations) {
            if (
                !relation.node.configProfileInboundsToNodes.some(
                    (inbound) =>
                        inbound.configProfileInboundUuid === relation.host.configProfileInboundUuid,
                )
            )
                continue;
            const inbound = relation.host.configProfileInbounds;
            if (inbound?.type !== 'mieru') continue;
            const raw = inbound.rawInbound as {
                port?: number;
                settings?: { transport?: string };
            } | null;
            const protocol = raw?.settings?.transport;
            if (protocol !== 'TCP' && protocol !== 'UDP') continue;
            const { address, port } = relation.host;
            const metadata = relation.node.nodeMetas[0]?.metadata as { aexva?: object } | null;
            const aexva = metadata?.aexva ?? {};

            const options = raw?.port === port ? parseMieruOptions(port, raw.settings) : undefined;
            const hostServers = result.get(relation.hostUuid) ?? [];
            const direct: IHostMieruServer = {
                nodeUuid: relation.node.uuid,
                nodeName: relation.node.name,
                countryCode: relation.node.countryCode,
                address,
                port,
                protocol,
                extraPortBindings: options?.bindings.slice(1),
                mtu: options?.mtu,
                multiplexing: options?.multiplexing,
                handshakeMode: options?.handshakeMode,
            };
            const rawCascade = (aexva as Record<string, unknown>).cascade;
            if (enabledCascadeV2(rawCascade)) {
                const cascade = readCascadeV2(rawCascade);
                if (cascade?.mode === 'both') hostServers.push(direct);
                const entryPort =
                    cascade && cascade.exitAddress === relation.node.address
                        ? mapCascadePort(cascade, port, protocol)
                        : undefined;
                if (cascade && entryPort !== undefined) {
                    hostServers.push({
                        ...direct,
                        address: cascade.entryAddress,
                        port: entryPort,
                        entryCountryCode: cascade.countryCode,
                        extraPortBindings: mapCascadeBindings(cascade, direct.extraPortBindings),
                    });
                }
                result.set(relation.hostUuid, hostServers);
                continue;
            }
            hostServers.push(direct);
            if (rawCascade && typeof rawCascade === 'object' && !Array.isArray(rawCascade)) {
                const cascade = rawCascade as Record<string, unknown>;
                if (
                    cascade.enabled === true &&
                    cascade.exitAddress === address &&
                    cascade.exitPort === port &&
                    cascade.protocol === protocol &&
                    typeof cascade.entryAddress === 'string' &&
                    !/[\s/@?#]/.test(cascade.entryAddress) &&
                    typeof cascade.entryPort === 'number' &&
                    Number.isInteger(cascade.entryPort) &&
                    cascade.entryPort >= 1024 &&
                    cascade.entryPort <= 65535 &&
                    typeof cascade.countryCode === 'string' &&
                    /^[A-Z]{2}$/.test(cascade.countryCode)
                ) {
                    hostServers.push({
                        nodeUuid: relation.node.uuid,
                        nodeName: relation.node.name,
                        countryCode: relation.node.countryCode,
                        entryCountryCode: cascade.countryCode,
                        address: cascade.entryAddress,
                        port: cascade.entryPort,
                        protocol,
                    });
                }
            }
            result.set(relation.hostUuid, hostServers);
        }

        return result;
    }

    public async getCascadeRoutesByHostUuids(
        hostUuids: string[],
    ): Promise<Map<string, CascadeHostRoute>> {
        const result = new Map<string, CascadeHostRoute>();
        if (!hostUuids.length) return result;
        const relations = await this.prisma.tx.hostsToNodes.findMany({
            where: { hostUuid: { in: hostUuids }, node: { isDisabled: false } },
            select: {
                hostUuid: true,
                host: {
                    select: {
                        address: true,
                        port: true,
                        configProfileInboundUuid: true,
                        configProfileInbounds: { select: { type: true, rawInbound: true } },
                    },
                },
                node: {
                    select: {
                        address: true,
                        configProfileInboundsToNodes: {
                            select: { configProfileInboundUuid: true },
                        },
                        nodeMetas: { select: { metadata: true } },
                    },
                },
            },
        });
        const grouped = new Map<string, typeof relations>();
        const getCascade = (r: (typeof relations)[number]): unknown => {
            const meta = r.node.nodeMetas[0]?.metadata as {
                aexva?: Record<string, unknown>;
            } | null;
            return meta?.aexva?.cascade;
        };
        for (const r of relations) {
            if (
                r.host.configProfileInbounds?.type !== 'vless' &&
                r.host.configProfileInbounds?.type !== 'naive'
            )
                continue;
            if (
                !r.node.configProfileInboundsToNodes.some(
                    (i) => i.configProfileInboundUuid === r.host.configProfileInboundUuid,
                )
            )
                continue;
            const group = grouped.get(r.hostUuid) ?? [];
            group.push(r);
            grouped.set(r.hostUuid, group);
        }
        for (const [hostUuid, group] of grouped) {
            if (!group.some((r) => enabledCascadeV2(getCascade(r)))) continue;
            // Do not guess which backend a shared host belongs to.
            const candidates =
                group.length === 1 ? group : group.filter((r) => r.node.address === r.host.address);
            if (candidates.length !== 1) {
                result.set(hostUuid, { blocked: true });
                continue;
            }
            const r = candidates[0];
            const rawCascade = getCascade(r);
            if (!enabledCascadeV2(rawCascade)) continue;
            const cascade = readCascadeV2(rawCascade);
            if (!cascade) {
                result.set(hostUuid, { blocked: true });
                continue;
            }
            const raw = r.host.configProfileInbounds?.rawInbound as {
                settings?: { naiveTransport?: string };
                streamSettings?: { network?: string };
            } | null;
            const naive = r.host.configProfileInbounds?.type === 'naive';
            const transport: CascadeTransport = (
                naive
                    ? raw?.settings?.naiveTransport === 'h3'
                    : raw?.streamSettings?.network === 'kcp'
            )
                ? 'UDP'
                : 'TCP';
            const route = resolveCascadeHost(
                cascade,
                r.node.address,
                r.host.port,
                transport,
                naive,
            );
            if (!route.blocked || cascade.mode === 'only') result.set(hostUuid, route);
        }
        return result;
    }

    public async getAvailableNaiveHostUuids(hostUuids: string[]): Promise<Set<string>> {
        if (!hostUuids.length) return new Set();
        const relations = await this.prisma.tx.hostsToNodes.findMany({
            where: {
                hostUuid: { in: hostUuids },
                node: { isDisabled: false, isConnected: true },
                host: { configProfileInbounds: { type: 'naive' } },
            },
            select: {
                hostUuid: true,
                host: { select: { configProfileInboundUuid: true } },
                node: {
                    select: {
                        configProfileInboundsToNodes: {
                            select: { configProfileInboundUuid: true },
                        },
                    },
                },
            },
        });
        return new Set(
            relations
                .filter((r) =>
                    r.node.configProfileInboundsToNodes.some(
                        (i) => i.configProfileInboundUuid === r.host.configProfileInboundUuid,
                    ),
                )
                .map((r) => r.hostUuid),
        );
    }

    public async getInboundsByUuids(uuids: string[]) {
        if (uuids.length === 0) {
            return [];
        }

        return await this.qb.kysely
            .selectFrom('configProfileInbounds')
            .select(['uuid', 'rawInbound', 'tag'])
            .where(
                'uuid',
                'in',
                uuids.map((u) => getKyselyUuid(u)),
            )
            .execute();
    }

    public async getTemplatesByUuids(uuids: string[]) {
        if (uuids.length === 0) {
            return [];
        }

        return await this.qb.kysely
            .selectFrom('subscriptionTemplates')
            .select(['uuid', 'templateJson'])
            .where(
                'uuid',
                'in',
                uuids.map((u) => getKyselyUuid(u)),
            )
            .execute();
    }

    public async reorderMany(dto: IReorderHost[]): Promise<boolean> {
        if (dto.length === 0) return true;

        const v = values(
            dto.map(({ uuid, viewPosition }) => ({
                uuid: sql<string>`${uuid}::uuid`,
                viewPosition: sql<number>`${viewPosition}::int`,
            })),
            'v',
        );

        await this.qb.kysely
            .updateTable('hosts as h')
            .from(v)
            .set((eb) => ({ viewPosition: eb.ref('v.viewPosition') }))
            .whereRef('h.uuid', '=', 'v.uuid')
            .execute();

        await this.syncViewPositionSequence();

        return true;
    }

    public async shiftViewPositionsAfter(viewPosition: number): Promise<void> {
        await this.prisma.tx
            .$executeRaw`UPDATE hosts SET view_position = view_position + 1 WHERE view_position > ${viewPosition}`;
    }

    public async syncViewPositionSequence(): Promise<void> {
        await this.prisma.tx
            .$executeRaw`SELECT setval('hosts_view_position_seq', (SELECT MAX(view_position) FROM hosts) + 1)`;
    }

    public async findAllTags(): Promise<string[]> {
        const result = await this.qb.kysely
            .selectFrom('hosts')
            .select(sql<string>`unnest(tags)`.as('tag'))
            .distinct()
            .where('tags', 'is not', null)
            .orderBy('tag')
            .execute();

        return result.map((value) => value.tag);
    }

    public async addNodesToHost(hostUuid: string, nodes: string[]): Promise<boolean> {
        if (nodes.length === 0) {
            return true;
        }

        const result = await this.prisma.tx.hostsToNodes.createMany({
            data: nodes.map((node) => ({ hostUuid, nodeUuid: node })),
            skipDuplicates: true,
        });
        return !!result;
    }

    public async addNodesToHosts(hostUuids: string[], nodes: string[]): Promise<boolean> {
        if (hostUuids.length === 0 || nodes.length === 0) {
            return true;
        }
        const result = await this.prisma.tx.hostsToNodes.createMany({
            data: hostUuids.flatMap((hostUuid) =>
                nodes.map((node) => ({ hostUuid, nodeUuid: node })),
            ),
            skipDuplicates: true,
        });
        return !!result.count;
    }

    public async clearNodesFromHost(hostUuid: string): Promise<boolean> {
        const result = await this.prisma.tx.hostsToNodes.deleteMany({
            where: { hostUuid },
        });
        return !!result;
    }

    public async clearNodesFromHosts(hostUuids: string[]): Promise<boolean> {
        const result = await this.prisma.tx.hostsToNodes.deleteMany({
            where: { hostUuid: { in: hostUuids } },
        });
        return !!result;
    }

    public async addInternalSquadsToHost(hostUuid: string, squadUuids: string[]): Promise<boolean> {
        if (squadUuids.length === 0) {
            return true;
        }

        const result = await this.prisma.tx.internalSquadHostLinks.createMany({
            data: squadUuids.map((squad) => ({ hostUuid, squadUuid: squad })),
            skipDuplicates: true,
        });
        return !!result;
    }

    public async addInternalSquadsToHosts(
        hostUuids: string[],
        squadUuids: string[],
    ): Promise<boolean> {
        if (hostUuids.length === 0 || squadUuids.length === 0) {
            return true;
        }

        const result = await this.prisma.tx.internalSquadHostLinks.createMany({
            data: hostUuids.flatMap((hostUuid) =>
                squadUuids.map((squad) => ({ hostUuid, squadUuid: squad })),
            ),
            skipDuplicates: true,
        });
        return !!result;
    }

    public async clearInternalSquadsFromHost(hostUuid: string): Promise<boolean> {
        const result = await this.prisma.tx.internalSquadHostLinks.deleteMany({
            where: { hostUuid },
        });
        return !!result;
    }

    public async clearInternalSquadsFromHosts(hostUuids: string[]): Promise<boolean> {
        const result = await this.prisma.tx.internalSquadHostLinks.deleteMany({
            where: { hostUuid: { in: hostUuids } },
        });
        return !!result;
    }
}
