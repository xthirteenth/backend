import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';

import { NodeMetadataConverter, UserMetadataConverter } from './converters';
import { MetadataController } from './metadata.controller';
import { MetadataService } from './metadata.service';
import { RelayClaimController } from './relay-claim.controller';
import { RelayEnrollmentService } from './relay-enrollment.service';
import { NodeMetadataRepository } from './repositories/node-metadata.repository';
import { UserMetadataRepository } from './repositories/user-metadata.repository';

@Module({
    imports: [CqrsModule],
    controllers: [MetadataController, RelayClaimController],
    exports: [MetadataService],
    providers: [
        UserMetadataRepository,
        NodeMetadataRepository,
        UserMetadataConverter,
        NodeMetadataConverter,
        MetadataService,
        RelayEnrollmentService,
    ],
})
export class MetadataModule {}
