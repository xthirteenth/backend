import { Body, Controller, Header, HttpCode, Post, UseFilters } from '@nestjs/common';

import { HttpExceptionFilter } from '@common/exception/http-exception.filter';
import { METADATA_CONTROLLER } from '@libs/contracts/api';

import { RelayEnrollmentService } from './relay-enrollment.service';

// A single-use, node-scoped enrollment ticket is the only credential accepted here.
// No general API token or user account is created on the entry server.
@Controller(METADATA_CONTROLLER)
@UseFilters(HttpExceptionFilter)
export class RelayClaimController {
    constructor(private readonly enrollment: RelayEnrollmentService) {}

    @Post('aexva-relay-claim')
    @HttpCode(200)
    @Header('Cache-Control', 'private, no-store')
    async claim(@Body() body: unknown) {
        return { response: await this.enrollment.claim(body) };
    }
}
