/** Public AEXVA v1 link; HTTPS remains internal transport. */
export function createAexvaSubscriptionLink(subPublicDomain: string, shortUuid: string): string {
    const endpoint = new URL(`https://${subPublicDomain}`);
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
        throw new Error('Invalid SUB_PUBLIC_DOMAIN.');
    }
    endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, '')}/${encodeURIComponent(shortUuid)}`;
    const payload = Buffer.from(endpoint.toString(), 'utf8').toString('base64url');
    return `aexva://import/v1/${payload}`;
}
