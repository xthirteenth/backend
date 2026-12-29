import { request } from 'node:https';
import { isIPv4 } from 'node:net';

import { BadRequestException, BadGatewayException } from '@nestjs/common';

import { asRecord, publicIPv4 } from './aexva-cascade';
import { CascadeV2, normalizeRoutes, validPort, isHostname } from './cascade-v2-routes';

function privateAddress(ip: unknown): ip is string {
    if (typeof ip !== 'string' || !isIPv4(ip)) return false;
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
export async function provisionCascadeV2(
    nodeUuid: string,
    raw: unknown,
    nodeAddress: string,
): Promise<CascadeV2> {
    const {
        entryAddress,
        entryHostname,
        controlPort,
        token,
        certificate,
        countryCode,
        mode,
        routes,
        tunnelAddress,
    } = asRecord(raw);
    if (
        !publicIPv4(entryAddress) ||
        !publicIPv4(nodeAddress) ||
        entryAddress === nodeAddress ||
        !validPort(controlPort) ||
        controlPort < 1024 ||
        typeof token !== 'string' ||
        !/^[a-f0-9]{64}$/.test(token) ||
        typeof certificate !== 'string' ||
        certificate.length > 8192 ||
        !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/.test(certificate) ||
        typeof countryCode !== 'string' ||
        !/^[A-Z]{2}$/.test(countryCode) ||
        (mode !== 'only' && mode !== 'both') ||
        (entryHostname !== undefined && entryHostname !== '' && !isHostname(entryHostname)) ||
        (tunnelAddress !== undefined && tunnelAddress !== '' && !privateAddress(tunnelAddress))
    ) {
        throw new BadRequestException(
            'Invalid cascade v2 settings. Use a public entry IPv4, relay token and TLS certificate.',
        );
    }
    const normalized = normalizeRoutes(routes, controlPort);
    if (!normalized) throw new BadRequestException('Invalid or overlapping TCP/UDP port mappings.');
    const targetAddress =
        tunnelAddress && typeof tunnelAddress === 'string' ? tunnelAddress : nodeAddress;
    const payload = JSON.stringify({
        nodeUuid,
        routes: normalized.map((r) => ({
            address: targetAddress,
            port: r.exitPort,
            protocol: r.protocol,
            entryPort: r.entryPort,
        })),
    });
    try {
        await new Promise<void>((resolve, reject) => {
            const req = request(
                {
                    hostname: entryAddress,
                    port: controlPort,
                    path: '/v2/routes',
                    method: 'PUT',
                    ca: certificate,
                    rejectUnauthorized: true,
                    agent: false,
                    headers: {
                        Authorization: `Bearer ${token}`,
                        'Content-Type': 'application/json',
                        'Content-Length': Buffer.byteLength(payload),
                    },
                },
                (res) => {
                    res.resume();
                    res.on('end', () =>
                        res.statusCode === 200
                            ? resolve()
                            : reject(new Error('Relay rejected routes')),
                    );
                    res.on('error', reject);
                },
            );
            const timer = setTimeout(() => req.destroy(new Error('Relay timeout')), 8000);
            req.on('close', () => clearTimeout(timer));
            req.on('error', reject);
            req.end(payload);
        });
    } catch {
        throw new BadGatewayException(
            'Relay v2 rejected configuration. Verify target, ports, token and certificate.',
        );
    }
    // Never persist the bearer token, private key or TLS credentials in metadata.
    return {
        version: 2,
        enabled: true,
        entryAddress,
        ...(typeof entryHostname === 'string' && entryHostname ? { entryHostname } : {}),
        countryCode,
        exitAddress: nodeAddress,
        targetAddress,
        controlPort,
        mode,
        routes: normalized,
    };
}
