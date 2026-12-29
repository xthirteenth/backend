import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';

import { fail, ok, TResult } from '@common/types';
import { ERRORS } from '@libs/contracts/constants/errors';

import { GetNodeByUuidQuery } from '@modules/nodes/queries/get-node-by-uuid/get-node-by-uuid.query';
import { GetNodeIdByUuidQuery } from '@modules/nodes/queries/get-node-id-by-uuid';
import { nativeLinksEnabled } from '@modules/subscription/utils/native-links';

import { asRecord, provisionCascade } from './aexva-cascade';
import { provisionCascadeV2 } from './aexva-cascade-v2';
import { NodeMetadataEntity, UserMetadataEntity } from './entities';
import { BaseMetadataResponseModel } from './models/base-metadata.response.model';
import { NodeMetadataRepository } from './repositories/node-metadata.repository';
import { UserMetadataRepository } from './repositories/user-metadata.repository';

@Injectable()
export class MetadataService {
    private readonly logger = new Logger(MetadataService.name);

    constructor(
        private readonly userMetadataRepository: UserMetadataRepository,
        private readonly nodeMetadataRepository: NodeMetadataRepository,
        private readonly queryBus: QueryBus,
    ) {}

    public async getNativeLinksEnabled(userId: bigint): Promise<boolean> {
        const current = await this.userMetadataRepository.getByUserId(userId);
        return nativeLinksEnabled(current?.metadata);
    }

    public async setNativeLinksEnabled(userId: bigint, enabled: boolean): Promise<boolean> {
        const current = await this.userMetadataRepository.getByUserId(userId);
        const metadata = asRecord(current?.metadata);
        const aexva = asRecord(metadata.aexva);
        await this.userMetadataRepository.upsert(
            new UserMetadataEntity({
                userId,
                metadata: { ...metadata, aexva: { ...aexva, nativeLinksEnabled: enabled } },
            }),
        );
        return enabled;
    }

    public async getUserMetadata(userId: number): Promise<TResult<BaseMetadataResponseModel>> {
        try {
            const userMetadata = await this.userMetadataRepository.getByUserId(BigInt(userId));

            if (userMetadata === null) {
                return fail(ERRORS.METADATA_NOT_FOUND);
            }

            return ok(new BaseMetadataResponseModel(userMetadata));
        } catch (error) {
            this.logger.error(error);
            return fail(ERRORS.INTERNAL_SERVER_ERROR);
        }
    }

    public async upsertUserMetadata(
        userId: number,
        metadata: unknown,
    ): Promise<TResult<BaseMetadataResponseModel>> {
        try {
            const userMetadata = await this.userMetadataRepository.upsert(
                new UserMetadataEntity({ userId: BigInt(userId), metadata }),
            );

            return ok(new BaseMetadataResponseModel(userMetadata));
        } catch (error) {
            this.logger.error(error);
            return fail(ERRORS.INTERNAL_SERVER_ERROR);
        }
    }

    public async getNodeMetadata(nodeUuid: string): Promise<TResult<BaseMetadataResponseModel>> {
        try {
            const nodeId = await this.queryBus.execute(new GetNodeIdByUuidQuery(nodeUuid));

            if (!nodeId.isOk) {
                return fail(ERRORS.INTERNAL_SERVER_ERROR);
            }

            if (nodeId.response === null) {
                return fail(ERRORS.NODE_NOT_FOUND);
            }

            const nodeMetadata = await this.nodeMetadataRepository.getByNodeId(nodeId.response);

            if (nodeMetadata === null) {
                return fail(ERRORS.METADATA_NOT_FOUND);
            }

            return ok(new BaseMetadataResponseModel(nodeMetadata));
        } catch (error) {
            this.logger.error(error);
            return fail(ERRORS.INTERNAL_SERVER_ERROR);
        }
    }

    public async configureCascade(nodeUuid: string, raw: unknown) {
        const body = asRecord(raw);
        const nodeId = await this.queryBus.execute(new GetNodeIdByUuidQuery(nodeUuid));
        if (!nodeId.isOk || nodeId.response === null)
            throw new BadRequestException('Node not found.');
        const current = await this.nodeMetadataRepository.getByNodeId(nodeId.response);
        const metadata = asRecord(current?.metadata);
        const aexva = asRecord(metadata.aexva);
        if (body.enabled === false) {
            return this.upsertNodeMetadata(nodeUuid, {
                ...metadata,
                aexva: { ...aexva, cascade: { ...asRecord(aexva.cascade), enabled: false } },
            });
        }
        if (body.enabled !== true) throw new BadRequestException('Invalid cascade settings.');
        const node = await this.queryBus.execute(new GetNodeByUuidQuery(nodeUuid));
        if (!node.isOk || !node.response) throw new BadRequestException('Node not found.');
        if (body.version === 2) {
            const cascade = await provisionCascadeV2(nodeUuid, body, node.response.address);
            return this.upsertNodeMetadata(nodeUuid, { ...metadata, aexva: { ...aexva, cascade } });
        }
        const mieru = asRecord(aexva.mieru);
        if (mieru.enabled !== true) throw new BadRequestException('Enable Mieru first.');
        const address =
            typeof mieru.address === 'string' && mieru.address.trim()
                ? mieru.address.trim()
                : node.response.address;
        const cascade = await provisionCascade(nodeUuid, body, address, mieru.port, mieru.protocol);
        return this.upsertNodeMetadata(nodeUuid, {
            ...metadata,
            aexva: { ...aexva, cascade },
        });
    }

    public async upsertNodeMetadata(
        nodeUuid: string,
        metadata: unknown,
    ): Promise<TResult<BaseMetadataResponseModel>> {
        try {
            const nodeId = await this.queryBus.execute(new GetNodeIdByUuidQuery(nodeUuid));

            if (!nodeId.isOk) {
                return fail(ERRORS.INTERNAL_SERVER_ERROR);
            }

            if (nodeId.response === null) {
                return fail(ERRORS.NODE_NOT_FOUND);
            }

            const nodeMetadata = await this.nodeMetadataRepository.upsert(
                new NodeMetadataEntity({ nodeId: nodeId.response, metadata }),
            );

            return ok(new BaseMetadataResponseModel(nodeMetadata));
        } catch (error) {
            this.logger.error(error);
            return fail(ERRORS.INTERNAL_SERVER_ERROR);
        }
    }
}
