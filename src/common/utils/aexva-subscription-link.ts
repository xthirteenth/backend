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
