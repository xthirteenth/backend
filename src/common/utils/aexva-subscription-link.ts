/** HTTPS subscription endpoint used by both the app and native clients. */
export function createHttpsSubscriptionLink(subPublicDomain: string, shortUuid: string): string {
    const endpoint = new URL(`https://${subPublicDomain}`);
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
        throw new Error('Invalid SUB_PUBLIC_DOMAIN.');
    }
    endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, '')}/${encodeURIComponent(shortUuid)}`;
    return endpoint.toString();
}

/** Public AEXVA v1 link; HTTPS remains internal transport. */
export function createAexvaSubscriptionLink(subPublicDomain: string, shortUuid: string): string {
    const payload = Buffer.from(
        createHttpsSubscriptionLink(subPublicDomain, shortUuid),
        'utf8',
    ).toString('base64url');
    return `aexva://import/v1/${payload}`;
}

/** Native opt-in changes the public URL; absent permission defaults to AEXVA. */
export function createPublicSubscriptionLink(
    subPublicDomain: string,
    shortUuid: string,
    nativeLinksEnabled = false,
): string {
    return nativeLinksEnabled === true
        ? createHttpsSubscriptionLink(subPublicDomain, shortUuid)
        : createAexvaSubscriptionLink(subPublicDomain, shortUuid);
}

/** Shop/API delivery keeps HTTPS; the admin panel always reflects the individual entitlement. */
export function createDeliverySubscriptionLink(
    subPublicDomain: string,
    shortUuid: string,
    nativeLinksEnabled = false,
    commercePageEnabled = false,
    isPanelAdmin = false,
): string {
    return commercePageEnabled && !isPanelAdmin
        ? createHttpsSubscriptionLink(subPublicDomain, shortUuid)
        : createPublicSubscriptionLink(subPublicDomain, shortUuid, nativeLinksEnabled);
}

/** Do not offer connection links for expired, disabled or exhausted subscriptions. */
export function canShowConnectionPage(user: {
    isActive: boolean;
    userStatus: string;
    expiresAt: Date;
    trafficLimitBytes: string;
    trafficUsedBytes: string;
}): boolean {
    try {
        const limit = BigInt(user.trafficLimitBytes);
        const used = BigInt(user.trafficUsedBytes);
        return (
            user.isActive &&
            user.userStatus === 'ACTIVE' &&
            user.expiresAt.getTime() > Date.now() &&
            limit >= 0n &&
            used >= 0n &&
            (limit === 0n || used < limit)
        );
    } catch {
        return false;
    }
}

/** Legacy formats are opt-in per deployment and per user, never by browser delivery mode. */
export function canUseLegacyClientFormats(
    enabled: boolean,
    nativeSubscriptionUrl: string,
    canConnect: boolean,
): boolean {
    return enabled && canConnect && nativeSubscriptionUrl.startsWith('https://');
}

/** Native links for newly created shop accounts only, bound to the verified shop API identity.
 * No update/renewal path calls this: manually disabling native links remains authoritative.
 */
export function shouldEnableShopNativeLinks(
    shopTokenUuid: string | undefined,
    shopUsernamePrefix: string,
    actor: { role: string; uuid: string | null },
    username: string,
): boolean {
    if (!shopTokenUuid || actor.role !== 'API' || actor.uuid !== shopTokenUuid) return false;
    if (!/^[a-z0-9_]{1,16}$/.test(shopUsernamePrefix)) return false;
    if (!username.startsWith(shopUsernamePrefix)) return false;
    return /^\d+_[0-9a-f]{8}$/.test(username.slice(shopUsernamePrefix.length));
}
