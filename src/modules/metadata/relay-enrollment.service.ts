import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { createHash, randomBytes } from 'node:crypto';

import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';

import { errorHandler } from '@common/helpers/error-handler.helper';
import { RawCacheService } from '@common/raw-cache';

import { asRecord, publicIPv4 } from './aexva-cascade';
import { CascadePort, isHostname } from './cascade-v2-routes';
import { MetadataService } from './metadata.service';
import { deriveRelayRoutes } from './relay-install-plan';

const REVISION = '92852bbc7fdb2888e6a8016efd746a1b97729ea4';
const TTL_SECONDS = 1800;
const ticketKey = (ticket: string) =>
    'aexva:relay-install:' + createHash('sha256').update(ticket).digest('hex');

type InstallPlan = {
    nodeUuid: string;
    entryAddress: string;
    targetAddress: string;
    panelSourceIp: string;
    countryCode: string;
    mode: 'both' | 'only';
    entryHostname: string;
    controlPort: number;
    routes: CascadePort[];
};

@Injectable()
export class RelayEnrollmentService {
    constructor(
        private readonly prisma: TransactionHost<TransactionalAdapterPrisma>,
        private readonly cache: RawCacheService,
        private readonly metadata: MetadataService,
    ) {}

    private async getPlan(nodeUuid: string, raw: unknown): Promise<InstallPlan> {
        const { entryAddress, countryCode, entryHostname = '', mode = 'both' } = asRecord(raw);
        const panelSourceIp = process.env.AEXVA_RELAY_PANEL_IPV4;
        if (
            !publicIPv4(entryAddress) ||
            !publicIPv4(panelSourceIp) ||
            entryAddress === panelSourceIp ||
            typeof countryCode !== 'string' ||
            !/^[A-Z]{2}$/.test(countryCode) ||
            (mode !== 'both' && mode !== 'only') ||
            (entryHostname !== '' && !isHostname(entryHostname))
        ) {
            throw new BadRequestException(
                'Enter the relay public IPv4 and country; panel outbound IPv4 must be configured.',
            );
        }
        const node = await this.prisma.tx.nodes.findUnique({
            where: { uuid: nodeUuid },
            select: {
                address: true,
                port: true,
                isDisabled: true,
                nodeMetas: { select: { metadata: true } },
                configProfileInboundsToNodes: { select: { configProfileInboundUuid: true } },
                hosts: {
                    select: {
                        host: {
                            select: {
                                address: true,
                                port: true,
                                isDisabled: true,
                                isHidden: true,
                                xhttpExtraParams: true,
                                configProfileInboundUuid: true,
                                configProfileInbounds: { select: { type: true, rawInbound: true } },
                                nodes: {
                                    select: {
                                        node: { select: { address: true, isDisabled: true } },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        });
        if (
            !node ||
            node.isDisabled ||
            !publicIPv4(node.address) ||
            node.address === entryAddress
        ) {
            throw new BadRequestException(
                'Choose an active exit node with a different public IPv4.',
            );
        }
        const current = asRecord(asRecord(node.nodeMetas[0]?.metadata).aexva);
        if (asRecord(current.cascade).enabled === true) {
            throw new BadRequestException(
                'Disable the existing cascade before creating a new relay.',
            );
        }
        const active = new Set(
            node.configProfileInboundsToNodes.map((i) => i.configProfileInboundUuid),
        );
        const hosts = node.hosts.flatMap(({ host }) => {
            const inbound = host.configProfileInbounds;
            if (
                host.isDisabled ||
                host.isHidden ||
                !inbound ||
                !host.configProfileInboundUuid ||
                !active.has(host.configProfileInboundUuid) ||
                !['vless', 'mieru', 'naive'].includes(inbound.type)
            )
                return [];
            const candidates = host.nodes.filter(({ node: candidate }) => !candidate.isDisabled);
            if (candidates.length > 1 && host.address !== node.address) {
                throw new BadRequestException(
                    'A shared host is ambiguous; assign it to exactly one node.',
                );
            }
            return [
                {
                    address: host.address,
                    port: host.port,
                    type: inbound.type,
                    raw: inbound.rawInbound,
                    xhttpExtraParams: host.xhttpExtraParams,
                },
            ];
        });
        if (hosts.some((h) => h.type === 'naive') && !isHostname(entryHostname)) {
            throw new BadRequestException(
                'NaiveProxy requires an entry TLS hostname covered by the exit certificate.',
            );
        }
        let routes: CascadePort[];
        try {
            routes = deriveRelayRoutes(hosts, node.address);
        } catch (error) {
            throw new BadRequestException(
                error instanceof Error ? error.message : 'Invalid routes',
            );
        }
        if (routes.some((r) => r.exitPort === node.port)) {
            throw new BadRequestException('A published route overlaps the node management port.');
        }
        const used = new Set(routes.map((r) => r.entryPort));
        let controlPort = 9443;
        while (used.has(controlPort)) controlPort++;
        return {
            nodeUuid,
            entryAddress,
            targetAddress: node.address,
            panelSourceIp,
            countryCode,
            mode,
            entryHostname: entryHostname as string,
            controlPort,
            routes,
        };
    }

    async create(nodeUuid: string, raw: unknown) {
        const plan = await this.getPlan(nodeUuid, raw);
        const ticket = randomBytes(32).toString('base64url');
        await this.cache.set(ticketKey(ticket), plan, TTL_SECONDS);
        return {
            plan: Buffer.from(JSON.stringify({ ...plan, ticket })).toString('base64'),
            revision: REVISION,
            routes: plan.routes,
            controlPort: plan.controlPort,
            expiresInSeconds: TTL_SECONDS,
        };
    }

    async claim(raw: unknown) {
        const { ticket, token, certificate } = asRecord(raw);
        if (
            typeof ticket !== 'string' ||
            !/^[A-Za-z0-9_-]{43}$/.test(ticket) ||
            typeof token !== 'string' ||
            !/^[a-f0-9]{64}$/.test(token) ||
            typeof certificate !== 'string' ||
            certificate.length > 8192 ||
            !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/.test(certificate)
        ) {
            throw new BadRequestException('Invalid enrollment request.');
        }
        // GETDEL prevents reuse even when two requests arrive concurrently.
        const plan = await this.cache.getDel<InstallPlan>(ticketKey(ticket));
        if (!plan) throw new UnauthorizedException('Enrollment expired or already used.');
        if (!(await this.cache.setIfAbsent('aexva:relay-claim:' + plan.nodeUuid, '1', 120))) {
            throw new BadRequestException('Another enrollment is in progress. Try again later.');
        }
        // Refuse to publish a stale plan after an edit or another installation.
        const current = await this.getPlan(plan.nodeUuid, plan);
        if (JSON.stringify(current) !== JSON.stringify(plan)) {
            throw new BadRequestException('Node configuration changed. Generate a new installer.');
        }
        errorHandler(
            await this.metadata.configureCascade(plan.nodeUuid, {
                version: 2,
                enabled: true,
                entryAddress: plan.entryAddress,
                countryCode: plan.countryCode,
                mode: plan.mode,
                entryHostname: plan.entryHostname,
                controlPort: plan.controlPort,
                routes: plan.routes,
                token,
                certificate,
            }),
        );
        return { ok: true };
    }
}
