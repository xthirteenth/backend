import { request } from 'node:https';
import { isIPv4 } from 'node:net';

import { BadRequestException, BadGatewayException } from '@nestjs/common';

export function publicIPv4(ip: unknown): ip is string {
    if (typeof ip !== 'string' || !isIPv4(ip)) return false;
    const [a, b, c] = ip.split('.').map(Number);
    return (
        a > 0 &&
        a < 224 &&
        !(
            a === 10 ||
            a === 127 ||
            (a === 169 && b === 254) ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 100 && b >= 64 && b <= 127) ||
            (a === 198 && (b === 18 || b === 19)) ||
            (a === 192 && b === 0) ||
            (a === 198 && b === 51 && c === 100) ||
            (a === 203 && b === 0 && c === 113)
        )
    );
}
export const asRecord = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
const isPort = (v: unknown): v is number =>
    typeof v === 'number' && Number.isInteger(v) && v >= 1024 && v <= 65535;

export async function provisionCascade(
    nodeUuid: string,
    raw: unknown,
    exitAddress: unknown,
    exitPort: unknown,
    protocol: unknown,
) {
    const { entryAddress, controlPort, entryPort, username, password, certificate, countryCode } =
        asRecord(raw);

    if (
        !publicIPv4(entryAddress) ||
        !publicIPv4(exitAddress) ||
        entryAddress === exitAddress ||
        !isPort(controlPort) ||
        !isPort(entryPort) ||
        controlPort === entryPort ||
        !(
            typeof exitPort === 'number' &&
            Number.isInteger(exitPort) &&
            exitPort >= 1 &&
            exitPort <= 65535
        ) ||
        (protocol !== 'TCP' && protocol !== 'UDP') ||
        typeof username !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(username) ||
        typeof password !== 'string' ||
        !/^[a-f0-9]{64}$/.test(password) ||
        typeof certificate !== 'string' ||
        certificate.length > 8192 ||
        !/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/.test(certificate) ||
        typeof countryCode !== 'string' ||
        !/^[A-Z]{2}$/.test(countryCode)
    ) {
        throw new BadRequestException(
            'Invalid cascade settings; public IPv4 and relay certificate required.',
        );
    }

    const payload = JSON.stringify({
        nodeUuid,
        address: exitAddress,
        port: exitPort,
        protocol,
        entryPort,
    });

    try {
        await new Promise<void>((resolve, reject) => {
            const req = request(
                {
                    hostname: entryAddress,
                    port: controlPort,
                    path: '/v1/route',
                    method: 'PUT',
                    ca: certificate,
                    rejectUnauthorized: true,
                    agent: false,
                    headers: {
                        Authorization:
                            'Basic ' + Buffer.from(username + ':' + password).toString('base64'),
                        'Content-Type': 'application/json',
                        'Content-Length': Buffer.byteLength(payload),
                    },
                },
                (res) => {
                    res.destroy();
                    if (res.statusCode === 200) resolve();
                    else reject(new Error('Relay rejected configuration'));
                },
            );
            const timer = setTimeout(() => req.destroy(new Error('Relay timeout')), 8000);
            req.on('close', () => clearTimeout(timer));
            req.on('error', reject);
            req.end(payload);
        });
    } catch {
        throw new BadGatewayException(
            'Relay configuration failed; verify IP, control port, credentials and certificate.',
        );
    }

    // Only public routing metadata is persisted. Never store control credentials.
    return { enabled: true, entryAddress, entryPort, countryCode, exitAddress, exitPort, protocol };
}
