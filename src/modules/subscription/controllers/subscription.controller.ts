import { Response } from 'express';

import {
    Controller,
    Get,
    Header,
    Headers,
    HttpStatus,
    Param,
    Res,
    UseFilters,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';

import { Endpoint } from '@common/decorators/base-endpoint';
import { GetSrrContext } from '@common/decorators/get-srr-context';
import { HttpExceptionFilter } from '@common/exception/http-exception.filter';
import { PublicHttpExceptionFilter } from '@common/exception/public-http-exception.filter';
import { errorHandler } from '@common/helpers/error-handler.helper';
import {
    CONTROLLERS_INFO,
    SUBSCRIPTION_CONTROLLER,
    SUBSCRIPTION_ROUTES,
} from '@libs/contracts/api';
import { GetSubscriptionInfoByShortUuidCommand } from '@libs/contracts/commands';

import type { ISRRContext } from '@modules/subscription-response-rules/interfaces';

import {
    GetSubscriptionByShortUuidParamDto,
    GetSubscriptionInfoParamDto,
    GetSubscriptionInfoResponseDto,
} from '../dto';
import { SubscriptionService } from '../subscription.service';

@ApiTags(CONTROLLERS_INFO.SUBSCRIPTION.tag)
@UseFilters(HttpExceptionFilter)
@Controller(SUBSCRIPTION_CONTROLLER)
export class SubscriptionController {
    constructor(private readonly subscriptionService: SubscriptionService) {}

    @Endpoint({
        command: GetSubscriptionInfoByShortUuidCommand,
        httpCode: HttpStatus.OK,
        type: GetSubscriptionInfoResponseDto,
    })
    @Header('Cache-Control', 'private, no-store')
    async getSubscriptionInfoByShortUuid(
        @Param() param: GetSubscriptionInfoParamDto,
    ): Promise<GetSubscriptionInfoResponseDto> {
        const result = await this.subscriptionService.getSubscriptionInfo({
            searchBy: {
                uniqueField: param.shortUuid,
                uniqueFieldKey: 'shortUuid',
            },
            authenticated: false,
        });

        const data = errorHandler(result);
        return {
            response: data,
        };
    }

    @Get([SUBSCRIPTION_ROUTES.GET + '/:shortUuid'])
    async getSubscription(
        @GetSrrContext() srrContext: ISRRContext,
        @Param() param: GetSubscriptionByShortUuidParamDto,
        @Res() response: Response,
        @Headers('x-aexva-client') aexvaClient?: string,
    ): Promise<Response> {
        response.set('Cache-Control', 'private, no-store');
        response.vary('X-AEXVA-Client');
        if (aexvaClient !== '1') {
            return response.status(404).json({ error: 'Subscription unavailable' });
        }
        const result = await this.subscriptionService.getAexvaMobileSubscription(
            srrContext,
            param.shortUuid,
        );
        return result
            ? response.json(result)
            : response.status(404).json({ error: 'Subscription unavailable' });
    }

    @UseFilters(PublicHttpExceptionFilter)
    @Get([SUBSCRIPTION_ROUTES.GET + '/:shortUuid/profiles/:profileId'])
    async getAexvaMobileProfile(
        @GetSrrContext() srrContext: ISRRContext,
        @Param('shortUuid') shortUuid: string,
        @Param('profileId') profileId: string,
        @Res() response: Response,
        @Headers('x-aexva-client') aexvaClient?: string,
    ): Promise<Response> {
        response.set('Cache-Control', 'private, no-store');
        if (aexvaClient !== '1') return response.status(404).json({ error: 'Profile unavailable' });
        const result = await this.subscriptionService.getAexvaMobileSubscription(
            srrContext,
            shortUuid,
            profileId,
        );
        return result
            ? response.json(result)
            : response.status(404).json({ error: 'Profile unavailable' });
    }

    // Explicitly refuse old client-specific subscription formats.
    @UseFilters(PublicHttpExceptionFilter)
    @Get([SUBSCRIPTION_ROUTES.GET + '/:shortUuid' + '/:clientType'])
    async getSubscriptionByClientType(@Res() response: Response): Promise<Response> {
        response.set('Cache-Control', 'private, no-store');
        return response.status(404).json({ error: 'Subscription unavailable' });
    }
}
