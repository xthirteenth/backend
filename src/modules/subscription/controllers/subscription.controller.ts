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

import { TypedConfigService } from '@common/config/app-config';
import { Endpoint } from '@common/decorators/base-endpoint';
import { GetSrrContext } from '@common/decorators/get-srr-context';
import { HttpExceptionFilter } from '@common/exception/http-exception.filter';
import { PublicHttpExceptionFilter } from '@common/exception/public-http-exception.filter';
import { errorHandler } from '@common/helpers/error-handler.helper';
import {
    canShowConnectionPage,
    createAexvaSubscriptionLink,
    createHttpsSubscriptionLink,
} from '@common/utils/aexva-subscription-link';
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
import { renderNativeSubscriptionPage } from '../utils/native-subscription-page';

@ApiTags(CONTROLLERS_INFO.SUBSCRIPTION.tag)
@UseFilters(HttpExceptionFilter)
@Controller(SUBSCRIPTION_CONTROLLER)
export class SubscriptionController {
    constructor(
        private readonly subscriptionService: SubscriptionService,
        private readonly configService: TypedConfigService,
    ) {}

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
            response: this.configService.getOrThrow('AEXVA_COMMERCE_PAGE_ENABLED')
                ? {
                      ...data,
                      subscriptionUrl: createHttpsSubscriptionLink(
                          this.configService.getOrThrow('SUB_PUBLIC_DOMAIN'),
                          param.shortUuid,
                      ),
                  }
                : data,
        };
    }

    // Only the browser-facing information endpoint changes in commerce mode.
    // The existing raw-download permission check below still uses the original
    // service response, not the browser URL.
    @UseFilters(PublicHttpExceptionFilter)
    @Get([SUBSCRIPTION_ROUTES.GET + '/:shortUuid/connect'])
    async getCommerceConnectPage(
        @Param() param: GetSubscriptionByShortUuidParamDto,
        @Res() response: Response,
    ): Promise<Response> {
        response.set('Cache-Control', 'private, no-store');
        if (!this.configService.getOrThrow('AEXVA_COMMERCE_PAGE_ENABLED')) {
            return response.status(404).json({ error: 'Subscription unavailable' });
        }
        const result = await this.subscriptionService.getSubscriptionInfo({
            searchBy: { uniqueField: param.shortUuid, uniqueFieldKey: 'shortUuid' },
            authenticated: false,
        });
        if (!result.isOk) {
            return response.status(404).json({ error: 'Subscription unavailable' });
        }
        const aexvaLink = createAexvaSubscriptionLink(
            this.configService.getOrThrow('SUB_PUBLIC_DOMAIN'),
            param.shortUuid,
        );
        response.set('Referrer-Policy', 'no-referrer');
        response.set(
            'Content-Security-Policy',
            "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        );
        return response
            .type('html')
            .send(
                renderNativeSubscriptionPage(result.response.links, aexvaLink, false, {
                    ...result.response.user,
                    canConnect: canShowConnectionPage(result.response.user),
                }),
            );
    }

    @Get([SUBSCRIPTION_ROUTES.GET + '/:shortUuid'])
    async getSubscription(
        @GetSrrContext() srrContext: ISRRContext,
        @Param() param: GetSubscriptionByShortUuidParamDto,
        @Res() response: Response,
        @Headers('x-aexva-client') aexvaClient?: string,
        @Headers('accept') accept?: string,
    ): Promise<Response> {
        response.set('Cache-Control', 'private, no-store');
        response.vary('X-AEXVA-Client');
        response.vary('Accept');
        if (aexvaClient !== '1') {
            const result = await this.subscriptionService.getSubscriptionInfo({
                searchBy: { uniqueField: param.shortUuid, uniqueFieldKey: 'shortUuid' },
                authenticated: false,
            });
            if (!result.isOk) {
                return response.status(404).json({ error: 'Subscription unavailable' });
            }
            const { subscriptionUrl, links, user } = result.response;
            const nativeEnabled = subscriptionUrl.startsWith('https://');
            const commerceEnabled = this.configService.getOrThrow('AEXVA_COMMERCE_PAGE_ENABLED');
            if (accept?.includes('text/html') && (nativeEnabled || commerceEnabled)) {
                const aexvaLink = createAexvaSubscriptionLink(
                    this.configService.getOrThrow('SUB_PUBLIC_DOMAIN'),
                    param.shortUuid,
                );
                response.set('Referrer-Policy', 'no-referrer');
                response.set(
                    'Content-Security-Policy',
                    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
                );
                return response.type('html').send(
                    renderNativeSubscriptionPage(links, aexvaLink, nativeEnabled, {
                        ...user,
                        canConnect: canShowConnectionPage(user),
                    }),
                );
            }
            if (!nativeEnabled || !links.length) {
                return response.status(404).json({ error: 'Subscription unavailable' });
            }
            return response
                .type('text/plain')
                .send(Buffer.from(links.join('\n')).toString('base64'));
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
