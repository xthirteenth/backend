import dayjs from 'dayjs';
import _ from 'lodash';
import { createHash } from 'node:crypto';
import pMap from 'p-map';

import { Injectable, Logger } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventEmitter2 } from '@nestjs/event-emitter';

import { TypedConfigService } from '@common/config/app-config';
import { fail, ok, TResult } from '@common/types';
import { createPublicSubscriptionLink } from '@common/utils/aexva-subscription-link';
import { prettyBytesUtil } from '@common/utils/bytes/pretty-bytes.util';
import { hasContent } from '@common/utils/convert-type';
import { HwidHeaders } from '@common/utils/extract-hwid-headers';
import { TemplateEngine } from '@common/utils/templates/replace-templates-values';
import { ERRORS, EVENTS, TSubscriptionTemplateType, USERS_STATUS } from '@libs/contracts/constants';
import { THwidSettings } from '@libs/contracts/models';

import { UserHwidDeviceEvent } from '@integration-modules/notifications/interfaces';

import { ExternalSquadEntity } from '@modules/external-squads/entities/external-squad.entity';
import { GetCachedExternalSquadSettingsQuery } from '@modules/external-squads/queries/get-cached-external-squad-settings';
import { GetCachedTemplateNameQuery } from '@modules/external-squads/queries/get-template-name';
import { CreateWithAdvisoryLockCommand } from '@modules/hwid-user-devices/commands/create-with-advisory-lock';
import { HwidUserDeviceEntity } from '@modules/hwid-user-devices/entities/hwid-user-device.entity';
import { CheckHwidExistsQuery } from '@modules/hwid-user-devices/queries/check-hwid-exists/check-hwid-exists.query';
import { MetadataService } from '@modules/metadata/metadata.service';
import type { ISRRContext } from '@modules/subscription-response-rules/interfaces';
import { ResponseRulesMatcherService } from '@modules/subscription-response-rules/services/response-rules-matcher.service';
import { SubscriptionSettingsEntity } from '@modules/subscription-settings/entities/subscription-settings.entity';
import { GetCachedSubscriptionSettingsQuery } from '@modules/subscription-settings/queries/get-cached-subscrtipion-settings';
import { isJsonSubscriptionFallbackSupported } from '@modules/subscription-template/constants';
import { XrayGeneratorService } from '@modules/subscription-template/generators/xray.generator.service';
import { RenderTemplatesService } from '@modules/subscription-template/render-templates.service';
import { ResolvedProxyConfig } from '@modules/subscription-template/resolve-proxy/interfaces';
import { ResolveProxyConfigService } from '@modules/subscription-template/resolve-proxy/resolve-proxy-config.service';
import { UserEntity } from '@modules/users/entities/user.entity';
import { GetFullUserResponseModel } from '@modules/users/models';
import { GetUserByUniqueFieldQuery } from '@modules/users/queries/get-user-by-unique-field';
import { GetUserSubpageConfigQuery } from '@modules/users/queries/get-user-subpage-config';
import { GetUsersWithPaginationQuery } from '@modules/users/queries/get-users-with-pagination';

import { UsersQueuesService } from '@queue/_users/users-queues.service';

import { HostWithRawInbound } from '../hosts/entities/host-with-inbound-tag.entity';
import { GetHostsForUserQuery } from '../hosts/queries/get-hosts-for-user';
import { GetSubscriptionsQueryDto } from './dto';
import {
    ISubscriptionHeaders,
    IGetSubscriptionInfo,
    IHwidCheckupResult,
    ISubscriptionRequest,
} from './interfaces';
import {
    ConnectionKeysResponseModel,
    RawSubscriptionWithHostsResponse,
    SubscriptionNotFoundResponse,
    SubscriptionRawResponse,
    SubscriptionWithConfigResponse,
} from './models';
import { GetSubpageConfigResponseModel } from './models/get-subpage-config.response.model';
import { getSubscriptionRefillDate, getSubscriptionUserInfo } from './utils/get-user-info.headers';
import {
    formatCascadeRemark,
    generateMieruShareLinks,
    generateNaiveShareLinks,
    nativeVisibleHosts,
} from './utils/native-links';

@Injectable()
export class SubscriptionService {
    private readonly logger = new Logger(SubscriptionService.name);
    private readonly subPublicDomain: string;

    constructor(
        private readonly queryBus: QueryBus,
        private readonly configService: TypedConfigService,
        private readonly commandBus: CommandBus,
        private readonly eventEmitter: EventEmitter2,
        private readonly renderTemplatesService: RenderTemplatesService,
        private readonly resolveProxyConfigService: ResolveProxyConfigService,
        private readonly xrayGeneratorService: XrayGeneratorService,
        private readonly usersQueuesService: UsersQueuesService,
        private readonly srrMatcher: ResponseRulesMatcherService,
        private readonly metadataService: MetadataService,
    ) {
        this.subPublicDomain = this.configService.getOrThrow('SUB_PUBLIC_DOMAIN');
    }

    public async getSubscriptionByShortUuid(
        srrContext: ISRRContext,
        shortUuid: string,
        aexvaV2 = false,
        aexvaV3 = false,
    ): Promise<
        SubscriptionNotFoundResponse | SubscriptionRawResponse | SubscriptionWithConfigResponse
    > {
        try {
            const { userAgent, hwidHeaders } = srrContext;
            // Native app format selection is not authentication. Retain the native opt-in
            // and existing response-rule restrictions until a separate app auth exists.
            if (
                aexvaV2 &&
                (srrContext.respondWithRemarks ||
                    srrContext.encryption ||
                    srrContext.matchedResponseType !== 'SINGBOX')
            ) {
                return new SubscriptionNotFoundResponse();
            }

            if (srrContext.matchedResponseType === 'BROWSER') {
                const subscriptionInfo = await this.getSubscriptionInfo({
                    searchBy: {
                        uniqueFieldKey: 'shortUuid',
                        uniqueField: shortUuid,
                    },
                    authenticated: false,
                });

                if (!subscriptionInfo.isOk) {
                    return new SubscriptionNotFoundResponse();
                }

                return subscriptionInfo.response;
            }

            const user = await this.queryBus.execute(
                new GetUserByUniqueFieldQuery(
                    {
                        shortUuid,
                    },
                    {
                        activeInternalSquads: false,
                    },
                ),
            );

            if (!user.isOk) {
                return new SubscriptionNotFoundResponse();
            }

            if (
                aexvaV2 &&
                (!this.canExportNativeKeys(user.response) ||
                    !(await this.hasNativeLinksPermission(user.response.id)))
            ) {
                return new SubscriptionNotFoundResponse();
            }
            if (!srrContext.overrideTemplateName) {
                if (user.response.externalSquadUuid) {
                    let templateTypeMatcher =
                        srrContext.matchedResponseType as TSubscriptionTemplateType;

                    if (templateTypeMatcher === 'XRAY_BASE64') {
                        // In case if XRAY_BASE64 matched as fallback
                        templateTypeMatcher = 'XRAY_JSON';
                    }

                    const templateName = await this.queryBus.execute(
                        new GetCachedTemplateNameQuery(
                            user.response.externalSquadUuid,
                            templateTypeMatcher,
                        ),
                    );

                    if (templateName.isOk) {
                        srrContext.overrideTemplateName = templateName.response;
                    }
                }
            }

            const { subscriptionSettings: patchedSubscriptionSettings, hostsOverrides } =
                await this.applyMaybeExternalSquadOverrides(
                    srrContext.subscriptionSettings,
                    user.response.externalSquadUuid,
                );

            srrContext.subscriptionSettings = patchedSubscriptionSettings;

            const subscriptionSettings = srrContext.subscriptionSettings;

            if (srrContext.respondWithRemarks) {
                const { subscription, contentType } =
                    await this.renderTemplatesService.generateSubscription({
                        srrContext,
                        user: user.response,
                        hosts: [],
                        fallbackOptions: {
                            respondWithRemarks: srrContext.respondWithRemarks,
                        },
                    });

                return new SubscriptionWithConfigResponse({
                    headers: this.getUserProfileHeadersInfo(user.response, subscriptionSettings),
                    body: subscription,
                    contentType: contentType,
                });
            }

            let hwidCheckup: null | IHwidCheckupResult = null;

            if (subscriptionSettings.hwidSettings.enabled && !srrContext.disableHwidCheck) {
                const hwidCheckupResult = await this.checkHwidDeviceLimit(
                    user.response,
                    hwidHeaders,
                    subscriptionSettings.hwidSettings,
                    srrContext.ip,
                );

                if (!hwidCheckupResult.isOk) {
                    this.logger.error(`Error checking hwid device limit: ${hwidCheckupResult}`);
                    return new SubscriptionNotFoundResponse();
                }

                hwidCheckup = hwidCheckupResult.response;

                if (!hwidCheckup.subscriptionAllowed) {
                    if (aexvaV2) return new SubscriptionNotFoundResponse();
                    const response = new SubscriptionWithConfigResponse({
                        headers: this.getUserProfileHeadersInfo(
                            user.response,
                            subscriptionSettings,
                        ),
                        body: '',
                        contentType: 'text/plain',
                    });

                    if (!hwidCheckup.limitBypassed) {
                        response.headers['x-hwid-active'] = 'true';
                    }

                    if (
                        hwidCheckup.maxDeviceReached &&
                        subscriptionSettings.hwidSettings.maxDevicesAnnounce
                    ) {
                        response.headers.announce = TemplateEngine.formatWithUser(
                            `rwEncodeBase64:${subscriptionSettings.hwidSettings.maxDevicesAnnounce}`,
                            user.response,
                            subscriptionSettings,
                            this.subPublicDomain,
                        );
                    }

                    if (
                        (hwidCheckup.maxDeviceReached || hwidCheckup.hwidNotSupported) &&
                        subscriptionSettings.isShowCustomRemarks
                    ) {
                        const { subscription, contentType } =
                            await this.renderTemplatesService.generateSubscription({
                                srrContext,
                                user: user.response,
                                hosts: [],
                                fallbackOptions: {
                                    showHwidMaxDeviceRemarks: hwidCheckup.maxDeviceReached,
                                    showHwidNotSupportedRemarks: hwidCheckup.hwidNotSupported,
                                },
                            });

                        response.body = subscription;
                        response.contentType = contentType;
                    }

                    if (hwidCheckup.hwidNotSupported) {
                        response.headers['x-hwid-not-supported'] = 'true';
                    }

                    if (hwidCheckup.maxDeviceReached) {
                        response.headers['x-hwid-max-devices-reached'] = 'true';
                    }

                    response.headers['x-hwid-limit'] = 'true'; // v2rayTUN

                    return response;
                }
            } else {
                void this.checkAndUpsertHwidUserDevice(user.response, hwidHeaders, srrContext.ip);
            }

            if (
                srrContext.subscriptionSettings.serveJsonAtBaseSubscription &&
                srrContext.matchedResponseType === 'XRAY_BASE64' &&
                !srrContext.ignoreServeJsonAtBaseSubscription
            ) {
                if (isJsonSubscriptionFallbackSupported(srrContext.userAgent)) {
                    srrContext.matchedResponseType = 'XRAY_JSON';
                }
            }

            const hosts = await this.queryBus.execute(
                new GetHostsForUserQuery(
                    user.response.id,
                    false,
                    srrContext.matchedResponseType === 'XRAY_JSON' ||
                        srrContext.matchedResponseType === 'MIHOMO',
                ),
            );

            if (!hosts.isOk) {
                return new SubscriptionNotFoundResponse();
            }

            void this.updateAndReportSubscriptionRequest({
                userId: user.response.id,
                userAgent: userAgent,
                requestIp: srrContext.ip,
                matchedRuleName: srrContext.matchedRuleName,
                matchedResponseType: srrContext.matchedResponseType,
            });

            const subscription = await this.renderTemplatesService.generateSubscription({
                srrContext,
                user: user.response,
                hosts: subscriptionSettings.randomizeHosts
                    ? _.shuffle(hosts.response)
                    : hosts.response,
                hostsOverrides,
                aexvaV2,
                aexvaV3,
                allowNativeClientProtocols:
                    this.canExportNativeKeys(user.response) &&
                    (await this.hasNativeLinksPermission(user.response.id)),
            });

            return new SubscriptionWithConfigResponse({
                headers: this.getUserProfileHeadersInfo(
                    user.response,
                    subscriptionSettings,
                    hwidCheckup !== null && !hwidCheckup.limitBypassed,
                ),
                body: subscription.subscription,
                contentType: subscription.contentType,
            });
        } catch (error) {
            this.logger.error(error);
            return new SubscriptionNotFoundResponse();
        }
    }

    /** AEXVA v1 mobile contract. Both summary and profile resolve current entitlement. */
    public async getAexvaMobileSubscription(
        srrContext: ISRRContext,
        shortUuid: string,
        profileId?: string,
    ): Promise<Record<string, unknown> | null> {
        try {
            // Do not bypass custom response restrictions or encrypted subscription rules.
            if (
                srrContext.respondWithRemarks ||
                srrContext.encryption ||
                srrContext.matchedResponseType === 'BROWSER'
            )
                return null;

            const result = await this.queryBus.execute(
                new GetUserByUniqueFieldQuery({ shortUuid }, { activeInternalSquads: false }),
            );
            if (!result.isOk) return null;
            const user = result.response;
            if (
                user.status !== USERS_STATUS.ACTIVE ||
                user.expireAt.getTime() <= Date.now() ||
                (user.trafficLimitBytes > 0n &&
                    user.userTraffic.usedTrafficBytes >= user.trafficLimitBytes)
            ) {
                return null;
            }

            const { subscriptionSettings, hostsOverrides } =
                await this.applyMaybeExternalSquadOverrides(
                    srrContext.subscriptionSettings,
                    user.externalSquadUuid,
                );

            if (subscriptionSettings.hwidSettings.enabled && !srrContext.disableHwidCheck) {
                const hwid = await this.checkHwidDeviceLimit(
                    user,
                    srrContext.hwidHeaders,
                    subscriptionSettings.hwidSettings,
                    srrContext.ip,
                );
                if (!hwid.isOk || !hwid.response.subscriptionAllowed) return null;
            }

            const hosts = await this.queryBus.execute(
                new GetHostsForUserQuery(user.id, false, false),
            );
            if (!hosts.isOk) return null;

            const resolved = await this.resolveProxyConfigService.resolveProxyConfig({
                subscriptionSettings,
                hosts: hosts.response,
                user,
                hostsOverrides,
                excludeHostsByTags: srrContext.excludeHostsByTags,
                matchedRuleName: srrContext.matchedRuleName,
            });
            const allowed = new Map(
                resolved
                    .filter(
                        (host) =>
                            !host.metadata.isDisabled &&
                            !host.metadata.isHidden &&
                            !host.metadata.excludeFromSubscriptionTypes.includes('MIHOMO') &&
                            !host.metadata.excludeFromSubscriptionTypes.includes('SINGBOX'),
                    )
                    .map((host) => [host.metadata.uuid, host.finalRemark] as const),
            );

            const servers = new Map<
                string,
                {
                    id: string;
                    name: string;
                    country_code: string;
                    engine_profile_id: string;
                    entry_country_code?: string;
                    address: string;
                    port: number;
                    protocol: 'TCP' | 'UDP';
                }
            >();
            for (const host of hosts.response) {
                const remark = allowed.get(host.uuid);
                if (!remark) continue;
                for (const server of host.mieruServers) {
                    const id = server.entryCountryCode
                        ? `${server.nodeUuid}-cascade`
                        : server.nodeUuid;
                    if (servers.has(id)) continue;
                    servers.set(id, {
                        id,
                        name: `${formatCascadeRemark(remark, !!server.entryCountryCode)} - ${server.nodeName}`,
                        entry_country_code: server.entryCountryCode,
                        country_code: server.countryCode,
                        engine_profile_id: id,
                        address: server.address,
                        port: server.port,
                        protocol: server.protocol,
                    });
                }
            }

            if (profileId !== undefined) {
                const server = servers.get(profileId);
                if (!server) return null;
                return {
                    schema_version: 1,
                    profile_id: server.engine_profile_id,
                    config: {
                        log: { level: 'error' },
                        inbounds: [],
                        outbounds: [
                            {
                                type: 'mieru',
                                tag: 'proxy',
                                server: server.address,
                                server_port: server.port,
                                transport: server.protocol,
                                username: user.id.toString(),
                                password: user.vlessUuid,
                            },
                        ],
                        route: { final: 'proxy' },
                    },
                };
            }

            // Optional share keys are issued only with explicit per-user permission.
            // Raw keys cannot enforce HWID, so never export them with HWID enabled.
            const nativeLinks = await this.getOptionalNativeLinks(
                user,
                subscriptionSettings,
                hosts.response,
                resolved,
            );

            return {
                schema_version: 1,
                subscription_id: createHash('sha256').update(shortUuid).digest('hex'),
                expires_at: user.expireAt.toISOString(),
                ...(nativeLinks.length > 0 ? { native_links: nativeLinks } : {}),
                servers: Array.from(
                    servers.values(),
                    ({ id, name, country_code, engine_profile_id, entry_country_code }) => ({
                        id,
                        name,
                        country_code,
                        engine_profile_id,
                        ...(entry_country_code ? { entry_country_code } : {}),
                    }),
                ),
            };
        } catch {
            this.logger.warn('AEXVA mobile subscription resolution failed.');
            return null;
        }
    }

    public async getRawSubscriptionByShortUuid(
        shortUuid: string,
        withDisabledHosts: boolean,
        hwidHeaders: HwidHeaders | null,
        userAgent: string,
        requestIp?: string,
    ): Promise<TResult<RawSubscriptionWithHostsResponse>> {
        try {
            const userResult = await this.queryBus.execute(
                new GetUserByUniqueFieldQuery(
                    {
                        shortUuid,
                    },
                    {
                        activeInternalSquads: true,
                    },
                ),
            );
            if (!userResult.isOk) {
                return fail(ERRORS.USER_NOT_FOUND);
            }
            const user = userResult.response;

            const settingEntity = await this.queryBus.execute(
                new GetCachedSubscriptionSettingsQuery(),
            );

            if (!settingEntity) {
                return fail(ERRORS.SUBSCRIPTION_SETTINGS_NOT_FOUND);
            }

            const {
                subscriptionSettings: patchedSettingEntity,
                hostsOverrides: patchedHostsOverrides,
            } = await this.applyMaybeExternalSquadOverrides(settingEntity, user.externalSquadUuid);

            let hwidCheckup: null | IHwidCheckupResult = null;

            const headers = this.getUserProfileHeadersInfo(user, patchedSettingEntity);

            if (patchedSettingEntity.hwidSettings.enabled) {
                const hwidCheckupResult = await this.checkHwidDeviceLimit(
                    user,
                    hwidHeaders,
                    patchedSettingEntity.hwidSettings,
                    requestIp,
                );

                if (!hwidCheckupResult.isOk) {
                    this.logger.error(`Error checking hwid device limit: ${hwidCheckupResult}`);
                    return fail(ERRORS.INTERNAL_SERVER_ERROR);
                }

                hwidCheckup = hwidCheckupResult.response;

                if (!hwidCheckup.limitBypassed) {
                    headers['x-hwid-active'] = 'true';
                }

                if (!hwidCheckup.subscriptionAllowed) {
                    if (patchedSettingEntity.hwidSettings.maxDevicesAnnounce) {
                        headers.announce = `base64:${Buffer.from(
                            patchedSettingEntity.hwidSettings.maxDevicesAnnounce,
                        ).toString('base64')}`;
                    }

                    if (hwidCheckup.hwidNotSupported) {
                        headers['x-hwid-not-supported'] = 'true';
                    }

                    if (hwidCheckup.maxDeviceReached) {
                        headers['x-hwid-max-devices-reached'] = 'true';
                    }

                    headers['x-hwid-limit'] = 'true'; // v2rayTUN
                }
            } else {
                void this.checkAndUpsertHwidUserDevice(user, hwidHeaders, requestIp);
            }

            let subscription: ResolvedProxyConfig[] | undefined;

            if (!hwidCheckup || hwidCheckup.subscriptionAllowed) {
                const hosts = await this.queryBus.execute(
                    new GetHostsForUserQuery(user.id, withDisabledHosts, true),
                );

                if (!hosts.isOk) {
                    return fail(ERRORS.GET_ALL_HOSTS_ERROR);
                }

                subscription = await this.renderTemplatesService.generateRawSubscription({
                    subscriptionSettings: patchedSettingEntity,
                    user,
                    hosts: patchedSettingEntity.randomizeHosts
                        ? _.shuffle(hosts.response)
                        : hosts.response,
                    hostsOverrides: patchedHostsOverrides,
                });
            } else if (
                patchedSettingEntity.isShowCustomRemarks &&
                (hwidCheckup.maxDeviceReached || hwidCheckup.hwidNotSupported)
            ) {
                subscription = await this.renderTemplatesService.generateRawSubscription({
                    subscriptionSettings: patchedSettingEntity,
                    user,
                    hosts: [],
                    hostsOverrides: patchedHostsOverrides,
                    fallbackOptions: {
                        showHwidMaxDeviceRemarks: hwidCheckup.maxDeviceReached,
                        showHwidNotSupportedRemarks: hwidCheckup.hwidNotSupported,
                    },
                });
            }

            void this.updateAndReportSubscriptionRequest({
                userId: user.id,
                userAgent: userAgent,
                requestIp: requestIp,
                matchedRuleName: 'RAW',
                matchedResponseType: 'RAW',
            });

            return ok(
                new RawSubscriptionWithHostsResponse({
                    user: new GetFullUserResponseModel(user, this.subPublicDomain),
                    convertedUserInfo: {
                        daysLeft: dayjs(user.expireAt).diff(dayjs(), 'day'),
                        trafficUsed: prettyBytesUtil(user.userTraffic.usedTrafficBytes),
                        trafficLimit: prettyBytesUtil(user.trafficLimitBytes),
                        lifetimeTrafficUsed: prettyBytesUtil(
                            user.userTraffic.lifetimeUsedTrafficBytes,
                        ),
                        hwidCheckup,
                    },
                    headers,
                    resolvedProxyConfigs: subscription ?? [],
                }),
            );
        } catch (error) {
            this.logger.error(error);
            return fail(ERRORS.INTERNAL_SERVER_ERROR);
        }
    }

    public async getSubscriptionInfo(
        params: IGetSubscriptionInfo,
    ): Promise<TResult<SubscriptionRawResponse>> {
        try {
            const { searchBy, userEntity: userEntityParam } = params;

            let userEntity: UserEntity | undefined = userEntityParam;

            if (!userEntity && searchBy) {
                const userResult = await this.queryBus.execute(
                    new GetUserByUniqueFieldQuery(
                        {
                            [searchBy.uniqueFieldKey]: searchBy.uniqueField,
                        },
                        {
                            activeInternalSquads: false,
                        },
                    ),
                );

                if (!userResult.isOk) {
                    return fail(ERRORS.USER_NOT_FOUND);
                }

                userEntity = userResult.response;
            }

            if (!userEntity) {
                return fail(ERRORS.USER_NOT_FOUND);
            }

            let links: string[] = [];
            if (
                this.canExportNativeKeys(userEntity) &&
                (await this.hasNativeLinksPermission(userEntity.id))
            ) {
                let settings =
                    params.overrides?.subscriptionSettings ??
                    params.subscriptionSettingsRaw ??
                    (await this.queryBus.execute(new GetCachedSubscriptionSettingsQuery()));
                let hostsOverrides = params.overrides?.hostsOverrides;
                if (settings && userEntity.externalSquadUuid && !params.overrides) {
                    const patched = await this.applyMaybeExternalSquadOverrides(
                        settings,
                        userEntity.externalSquadUuid,
                    );
                    settings = patched.subscriptionSettings;
                    hostsOverrides = patched.hostsOverrides;
                }
                if (settings && !settings.hwidSettings.enabled) {
                    const hosts = await this.queryBus.execute(
                        new GetHostsForUserQuery(userEntity.id, false, false),
                    );
                    if (hosts.isOk) {
                        const resolved = await this.resolveProxyConfigService.resolveProxyConfig({
                            subscriptionSettings: settings,
                            hosts: hosts.response,
                            user: userEntity,
                            hostsOverrides,
                        });
                        links = await this.getOptionalNativeLinks(
                            userEntity,
                            settings,
                            hosts.response,
                            resolved,
                        );
                    }
                }
            }
            return ok(await this.getUserInfo(userEntity, links, {}));
        } catch (error) {
            this.logger.error(`Error getting subscription info: ${error}`);
            return fail(ERRORS.INTERNAL_SERVER_ERROR);
        }
    }

    private async hasNativeLinksPermission(userId: bigint): Promise<boolean> {
        try {
            return await this.metadataService.getNativeLinksEnabled(userId);
        } catch {
            // Metadata errors must not grant access or break ordinary AEXVA subscriptions.
            return false;
        }
    }

    private canExportNativeKeys(user: UserEntity): boolean {
        return (
            user.status === USERS_STATUS.ACTIVE &&
            user.expireAt.getTime() > Date.now() &&
            (user.trafficLimitBytes <= 0n ||
                user.userTraffic.usedTrafficBytes < user.trafficLimitBytes)
        );
    }

    private async getOptionalNativeLinks(
        user: UserEntity,
        settings: SubscriptionSettingsEntity,
        hosts: HostWithRawInbound[],
        resolved: ResolvedProxyConfig[],
    ): Promise<string[]> {
        if (
            !this.canExportNativeKeys(user) ||
            settings.hwidSettings.enabled ||
            !(await this.hasNativeLinksPermission(user.id))
        )
            return [];
        // Fallback remarks use synthetic VLESS endpoints. They are not real share keys.
        const visible = nativeVisibleHosts(resolved, new Set(hosts.map((host) => host.uuid)));
        return [
            ...new Set([
                ...this.xrayGeneratorService.generateLinks(visible, false),
                ...generateMieruShareLinks(hosts, visible, user.id.toString(), user.vlessUuid),
                ...generateNaiveShareLinks(visible),
            ]),
        ];
    }

    private async getUserInfo(
        user: UserEntity,
        links: string[],
        ssConfLinks: Record<string, string>,
    ): Promise<SubscriptionRawResponse> {
        return new SubscriptionRawResponse({
            isFound: true,
            user: {
                shortUuid: user.shortUuid,
                daysLeft: dayjs(user.expireAt).diff(dayjs(), 'day'),
                trafficUsed: prettyBytesUtil(user.userTraffic.usedTrafficBytes),
                trafficLimit: prettyBytesUtil(user.trafficLimitBytes),
                lifetimeTrafficUsed: prettyBytesUtil(user.userTraffic.lifetimeUsedTrafficBytes),
                lifetimeTrafficUsedBytes: user.userTraffic.lifetimeUsedTrafficBytes.toString(),
                trafficLimitBytes: user.trafficLimitBytes.toString(),
                trafficUsedBytes: user.userTraffic.usedTrafficBytes.toString(),
                username: user.username,
                expiresAt: user.expireAt,
                isActive: user.status === USERS_STATUS.ACTIVE,
                userStatus: user.status,
                trafficLimitStrategy: user.trafficLimitStrategy,
            },
            links,
            ssConfLinks,
            subscriptionUrl: createPublicSubscriptionLink(
                this.subPublicDomain,
                user.shortUuid,
                await this.hasNativeLinksPermission(user.id),
            ),
        });
    }

    public async getAllSubscriptions(query: GetSubscriptionsQueryDto): Promise<
        TResult<{
            total: number;
            subscriptions: SubscriptionRawResponse[];
        }>
    > {
        try {
            const { start, size } = query;

            const usersResponse = await this.getUsersWithPagination({ start, size });

            if (!usersResponse.isOk) {
                return fail(ERRORS.INTERNAL_SERVER_ERROR);
            }

            const users = usersResponse.response.users;
            const total = usersResponse.response.total;

            const settings = await this.queryBus.execute(new GetCachedSubscriptionSettingsQuery());

            if (!settings) {
                return fail(ERRORS.INTERNAL_SERVER_ERROR);
            }

            const subscriptions: SubscriptionRawResponse[] = [];

            await pMap(
                users,
                async (user) => {
                    const subscriptionInfo = await this.getSubscriptionInfo({
                        userEntity: user,
                        authenticated: true,
                        subscriptionSettingsRaw: settings,
                    });

                    if (!subscriptionInfo.isOk) {
                        return;
                    }

                    subscriptions.push(subscriptionInfo.response);
                },
                { concurrency: 70 },
            );

            return ok({ total, subscriptions });
        } catch (error) {
            this.logger.error(`Error getting all subscriptions: ${error}`);
            return fail(ERRORS.GETTING_ALL_SUBSCRIPTIONS_ERROR);
        }
    }

    private getUserProfileHeadersInfo(
        user: UserEntity,
        settings: SubscriptionSettingsEntity,
        hwidLimit: boolean = false,
    ): ISubscriptionHeaders {
        const headers: ISubscriptionHeaders = {
            'content-disposition': `attachment; filename=${user.username}`,
            'subscription-userinfo': Object.entries(getSubscriptionUserInfo(user))
                .map(([key, val]) => `${key}=${val}`)
                .join('; '),
        };

        const refillDate = getSubscriptionRefillDate(user);
        if (refillDate) {
            headers['subscription-refill-date'] = refillDate;
        }

        if (hwidLimit) {
            headers['x-hwid-active'] = 'true';
        }

        if (settings.customResponseHeaders) {
            const userValueMap = TemplateEngine.createUserValueMap(
                user,
                settings,
                this.subPublicDomain,
            );

            for (const [key, value] of Object.entries(settings.customResponseHeaders)) {
                headers[key] = TemplateEngine.replace(value, userValueMap);
            }
        }

        return headers;
    }

    private async applyMaybeExternalSquadOverrides(
        subscriptionSettings: SubscriptionSettingsEntity,
        externalSquadUuid: string | null | undefined,
    ): Promise<{
        subscriptionSettings: SubscriptionSettingsEntity;
        hostsOverrides: ExternalSquadEntity['hostOverrides'] | undefined;
    }> {
        let patchedSubscriptionSettings = subscriptionSettings;

        try {
            let hostsOverrides: ExternalSquadEntity['hostOverrides'] | undefined = undefined;

            if (externalSquadUuid !== null && externalSquadUuid !== undefined) {
                const externalSquadSubscriptionSettings = await this.queryBus.execute(
                    new GetCachedExternalSquadSettingsQuery(externalSquadUuid),
                );

                if (externalSquadSubscriptionSettings !== null) {
                    patchedSubscriptionSettings = structuredClone(subscriptionSettings);

                    // Host overrides
                    if (hasContent(externalSquadSubscriptionSettings.hostOverrides)) {
                        hostsOverrides = externalSquadSubscriptionSettings.hostOverrides;
                    }

                    // Subscription settings override
                    if (hasContent(externalSquadSubscriptionSettings.subscriptionSettings)) {
                        patchedSubscriptionSettings = {
                            ...patchedSubscriptionSettings,
                            ...externalSquadSubscriptionSettings.subscriptionSettings,
                        };
                    }

                    if (externalSquadSubscriptionSettings.responseHeadersRemove.length > 0) {
                        const headersToRemove = new Set(
                            externalSquadSubscriptionSettings.responseHeadersRemove,
                        );
                        patchedSubscriptionSettings.customResponseHeaders = Object.fromEntries(
                            Object.entries(
                                patchedSubscriptionSettings.customResponseHeaders ?? {},
                            ).filter(([key]) => !headersToRemove.has(key)),
                        );
                    }

                    // Response headers override
                    if (hasContent(externalSquadSubscriptionSettings.responseHeadersAdd)) {
                        patchedSubscriptionSettings.customResponseHeaders = {
                            ...patchedSubscriptionSettings.customResponseHeaders,
                            ...externalSquadSubscriptionSettings.responseHeadersAdd,
                        };
                    }

                    // HWID settings override
                    if (hasContent(externalSquadSubscriptionSettings.hwidSettings)) {
                        patchedSubscriptionSettings.hwidSettings =
                            externalSquadSubscriptionSettings.hwidSettings;
                    }

                    // Custom remarks override
                    if (hasContent(externalSquadSubscriptionSettings.customRemarks)) {
                        patchedSubscriptionSettings.customRemarks =
                            externalSquadSubscriptionSettings.customRemarks;
                    }
                }
            }

            return {
                subscriptionSettings: patchedSubscriptionSettings,
                hostsOverrides,
            };
        } catch (error) {
            this.logger.error(`Error applying external squad overrides: ${error}`);
            return {
                subscriptionSettings: patchedSubscriptionSettings,
                hostsOverrides: undefined,
            };
        }
    }

    private async getUsersWithPagination(
        dto: GetUsersWithPaginationQuery,
    ): Promise<TResult<{ users: UserEntity[]; total: number }>> {
        return this.queryBus.execute<
            GetUsersWithPaginationQuery,
            TResult<{ users: UserEntity[]; total: number }>
        >(new GetUsersWithPaginationQuery(dto.start, dto.size));
    }

    private async checkHwidDeviceLimit(
        user: UserEntity,
        hwidHeaders: HwidHeaders | null,
        hwidSettings: THwidSettings,
        requestIp?: string,
    ): Promise<TResult<IHwidCheckupResult>> {
        try {
            if (user.hwidDeviceLimit === 0) {
                if (hwidHeaders !== null) {
                    await this.usersQueuesService.checkAndUpsertHwidDevice({
                        hwid: hwidHeaders.hwid,
                        userId: user.id.toString(),
                        platform: hwidHeaders.platform,
                        osVersion: hwidHeaders.osVersion,
                        deviceModel: hwidHeaders.deviceModel,
                        userAgent: hwidHeaders.userAgent,
                        requestIp,
                    });
                }
                return ok({
                    subscriptionAllowed: true,
                    maxDeviceReached: false,
                    hwidNotSupported: false,
                    limitBypassed: true,
                });
            }

            if (hwidHeaders === null) {
                return ok({
                    subscriptionAllowed: false,
                    maxDeviceReached: false,
                    hwidNotSupported: true,
                    limitBypassed: false,
                });
            }

            const existsResult = await this.queryBus.execute(
                new CheckHwidExistsQuery(hwidHeaders.hwid, user.id),
            );

            if (existsResult.isOk && existsResult.response.exists) {
                await this.usersQueuesService.checkAndUpsertHwidDevice({
                    hwid: hwidHeaders.hwid,
                    userId: user.id.toString(),
                    platform: hwidHeaders.platform,
                    osVersion: hwidHeaders.osVersion,
                    deviceModel: hwidHeaders.deviceModel,
                    userAgent: hwidHeaders.userAgent,
                    requestIp,
                });

                return ok({
                    subscriptionAllowed: true,
                    maxDeviceReached: false,
                    hwidNotSupported: false,
                    limitBypassed: false,
                });
            }

            const checkupResult = await this.commandBus.execute(
                new CreateWithAdvisoryLockCommand(
                    new HwidUserDeviceEntity({
                        hwid: hwidHeaders.hwid,
                        userId: user.id,
                        platform: hwidHeaders.platform,
                        osVersion: hwidHeaders.osVersion,
                        deviceModel: hwidHeaders.deviceModel,
                        userAgent: hwidHeaders.userAgent,
                        requestIp,
                    }),
                    user.hwidDeviceLimit ?? hwidSettings.fallbackDeviceLimit,
                ),
            );

            if (!checkupResult.isOk) {
                this.logger.error(`Error creating HWID, access forbidden, userId: ${user.id}`);

                return ok({
                    subscriptionAllowed: false,
                    maxDeviceReached: true,
                    hwidNotSupported: false,
                    limitBypassed: false,
                });
            }

            switch (checkupResult.response.status) {
                case 'CREATED':
                    this.eventEmitter.emit(
                        EVENTS.USER_HWID_DEVICES.ADDED,
                        new UserHwidDeviceEvent(
                            user,
                            checkupResult.response.hwidDevice,
                            EVENTS.USER_HWID_DEVICES.ADDED,
                        ),
                    );
                    break;
                case 'EXISTS':
                    await this.usersQueuesService.checkAndUpsertHwidDevice({
                        hwid: hwidHeaders.hwid,
                        userId: user.id.toString(),
                        platform: hwidHeaders.platform,
                        osVersion: hwidHeaders.osVersion,
                        deviceModel: hwidHeaders.deviceModel,
                        userAgent: hwidHeaders.userAgent,
                        requestIp,
                    });
                    break;
                case 'LIMIT_REACHED':
                    return ok({
                        subscriptionAllowed: false,
                        maxDeviceReached: true,
                        hwidNotSupported: false,
                        limitBypassed: false,
                    });
                default:
                    this.logger.error(`Unknown hwid device status: ${checkupResult.response}`);
                    return ok({
                        subscriptionAllowed: false,
                        maxDeviceReached: true,
                        hwidNotSupported: false,
                        limitBypassed: false,
                    });
            }

            return ok({
                subscriptionAllowed: true,
                maxDeviceReached: false,
                hwidNotSupported: false,
                limitBypassed: false,
            });
        } catch (error) {
            this.logger.error(`Error checking HWID: ${error}`);
            return ok({
                subscriptionAllowed: false,
                maxDeviceReached: true,
                hwidNotSupported: false,
                limitBypassed: false,
            });
        }
    }

    private async checkAndUpsertHwidUserDevice(
        user: UserEntity,
        hwidHeaders: HwidHeaders | null,
        requestIp?: string,
    ): Promise<void> {
        try {
            if (hwidHeaders === null) {
                return;
            }

            await this.usersQueuesService.checkAndUpsertHwidDevice({
                hwid: hwidHeaders.hwid,
                userId: user.id.toString(),
                platform: hwidHeaders.platform,
                osVersion: hwidHeaders.osVersion,
                deviceModel: hwidHeaders.deviceModel,
                userAgent: hwidHeaders.userAgent,
                requestIp,
            });
        } catch (error) {
            this.logger.error(`Error upserting hwid user device: ${error}`);

            return;
        }
    }

    private async updateAndReportSubscriptionRequest(args: ISubscriptionRequest): Promise<void> {
        try {
            await this.usersQueuesService.addSubscriptionRequestRecord({
                userId: args.userId.toString(),
                requestAt: new Date(),
                requestIp: args.requestIp,
                userAgent: args.userAgent,
                srrRuleName: args.matchedRuleName,
                srrResponseType: args.matchedResponseType,
            });

            return;
        } catch (error) {
            this.logger.error(`Error updating and reporting subscription request: ${error}`);

            return;
        }
    }

    public async getSubpageConfigByShortUuid(
        shortUuid: string,
        requestHeaders: Record<string, string>,
    ): Promise<TResult<GetSubpageConfigResponseModel>> {
        let subpageConfigUuid: string | null = null;
        let webpageAllowed: boolean = false;

        try {
            const [subpageConfigUuidResult, settingsEntity] = await Promise.all([
                this.queryBus.execute(new GetUserSubpageConfigQuery(shortUuid)),
                this.queryBus.execute(new GetCachedSubscriptionSettingsQuery()),
            ]);

            if (subpageConfigUuidResult.isOk) {
                subpageConfigUuid = subpageConfigUuidResult.response;
            }

            if (settingsEntity && settingsEntity.responseRules) {
                const result = this.srrMatcher.matchRules(
                    settingsEntity.responseRules,
                    requestHeaders,
                    undefined,
                );

                webpageAllowed = result.matched === true && result.responseType === 'BROWSER';
            }

            return ok(
                new GetSubpageConfigResponseModel({
                    subpageConfigUuid,
                    webpageAllowed,
                }),
            );
        } catch (error) {
            this.logger.error(`Error getting subpage config by short uuid: ${error}`);
            return ok(
                new GetSubpageConfigResponseModel({
                    subpageConfigUuid: null,
                    webpageAllowed: false,
                }),
            );
        }
    }

    public async getConnectionKeysByUserId(
        userId: number,
    ): Promise<TResult<ConnectionKeysResponseModel>> {
        try {
            const userResult = await this.queryBus.execute(
                new GetUserByUniqueFieldQuery(
                    {
                        id: BigInt(userId),
                    },
                    {
                        activeInternalSquads: false,
                    },
                ),
            );

            if (!userResult.isOk) {
                return fail(ERRORS.USER_NOT_FOUND);
            }

            const userEntity = userResult.response;

            if (!userEntity) {
                return fail(ERRORS.USER_NOT_FOUND);
            }

            let settings = await this.queryBus.execute(new GetCachedSubscriptionSettingsQuery());
            let hostsOverrides: ExternalSquadEntity['hostOverrides'] | undefined;

            if (!settings) {
                return fail(ERRORS.INTERNAL_SERVER_ERROR);
            }

            if (userEntity.externalSquadUuid) {
                const {
                    subscriptionSettings: patchedSubscriptionSettings,
                    hostsOverrides: patchedHostsOverrides,
                } = await this.applyMaybeExternalSquadOverrides(
                    settings,
                    userEntity.externalSquadUuid,
                );

                settings = patchedSubscriptionSettings;
                hostsOverrides = patchedHostsOverrides;
            }

            const allHostsResult = await this.queryBus.execute(
                new GetHostsForUserQuery(userEntity.id, true, true),
            );

            const allHosts = allHostsResult.isOk ? allHostsResult.response : [];

            const enabledHosts = allHosts.filter((h) => !h.isDisabled && !h.isHidden);
            const disabledHosts = allHosts.filter((h) => h.isDisabled && !h.isHidden);
            const hiddenHosts = allHosts.filter((h) => h.isHidden && !h.isDisabled);

            const formatOrSkip = async (hosts: typeof allHosts, allowEmpty: boolean = false) => {
                if (hosts.length === 0 && !allowEmpty) return [];
                return this.resolveProxyConfigService.resolveProxyConfig({
                    subscriptionSettings: settings,
                    hosts,
                    user: userEntity,
                    hostsOverrides,
                });
            };

            const formattedEnabled = await formatOrSkip(enabledHosts, true);
            const formattedDisabled = await formatOrSkip(disabledHosts);
            const formattedHidden = await formatOrSkip(hiddenHosts);

            return ok(
                new ConnectionKeysResponseModel({
                    enabledKeys: this.xrayGeneratorService.generateLinks(formattedEnabled, false),
                    disabledKeys: this.xrayGeneratorService.generateLinks(formattedDisabled, false),
                    hiddenKeys: this.xrayGeneratorService.generateLinks(formattedHidden, false),
                }),
            );
        } catch (error) {
            this.logger.error(`Error getting subscription info: ${error}`);
            return fail(ERRORS.INTERNAL_SERVER_ERROR);
        }
    }
}
