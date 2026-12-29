import { isIPv4 } from 'node:net';
export type CascadeTransport = 'TCP' | 'UDP';
export type CascadePort = { protocol: CascadeTransport; exitPort: number; entryPort: number };
export type CascadeV2 = {
    version: 2;
    enabled: true;
    entryAddress: string;
    entryHostname?: string;
    countryCode: string;
    exitAddress: string;
    targetAddress: string;
    controlPort: number;
    mode: 'only' | 'both';
    routes: CascadePort[];
};
export type CascadeHostRoute =
    | { blocked: true }
    | {
          blocked: false;
          address: string;
          port: number;
          mode: 'only' | 'both';
          countryCode: string;
          exitAddress: string;
          routes: CascadePort[];
      };

const record = (v: unknown): Record<string, unknown> =>
    v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
export const validPort = (v: unknown): v is number =>
    typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 65535;
export const isHostname = (v: unknown): v is string =>
    typeof v === 'string' &&
    /^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z][a-zA-Z0-9-]*$/.test(
        v,
    );
export function normalizeRoutes(value: unknown, controlPort: number): CascadePort[] | null {
    if (!Array.isArray(value) || !value.length || value.length > 64) return null;
    const entry = new Set<string>(),
        exit = new Set<string>();
    const result: CascadePort[] = [];
    for (const raw of value) {
        const { protocol, exitPort, entryPort } = record(raw);
        if (
            (protocol !== 'TCP' && protocol !== 'UDP') ||
            !validPort(exitPort) ||
            !validPort(entryPort) ||
            entryPort === controlPort
        )
            return null;
        const x = `${protocol}:${exitPort}`,
            e = `${protocol}:${entryPort}`;
        if (entry.has(e) || exit.has(x)) return null;
        entry.add(e);
        exit.add(x);
        result.push({ protocol, exitPort, entryPort });
    }
    return result;
}
export function enabledCascadeV2(value: unknown): boolean {
    const c = record(value);
    return c.version === 2 && c.enabled === true;
}
export function readCascadeV2(value: unknown): CascadeV2 | null {
    const c = record(value);
    if (
        !enabledCascadeV2(c) ||
        typeof c.entryAddress !== 'string' ||
        !isIPv4(c.entryAddress) ||
        typeof c.exitAddress !== 'string' ||
        typeof c.targetAddress !== 'string' ||
        typeof c.countryCode !== 'string' ||
        !/^[A-Z]{2}$/.test(c.countryCode) ||
        !validPort(c.controlPort) ||
        (c.mode !== 'only' && c.mode !== 'both') ||
        (c.entryHostname !== undefined && !isHostname(c.entryHostname))
    )
        return null;
    const routes = normalizeRoutes(c.routes, c.controlPort);
    if (!routes) return null;
    return {
        version: 2,
        enabled: true,
        entryAddress: c.entryAddress,
        entryHostname: c.entryHostname as string | undefined,
        countryCode: c.countryCode,
        exitAddress: c.exitAddress,
        targetAddress: c.targetAddress,
        controlPort: c.controlPort,
        mode: c.mode,
        routes,
    };
}
export function mapCascadePort(
    c: CascadeV2,
    port: number,
    transport: CascadeTransport,
): number | undefined {
    return c.routes.find((r) => r.exitPort === port && r.protocol === transport)?.entryPort;
}
export function resolveCascadeHost(
    c: CascadeV2,
    nodeAddress: string,
    port: number,
    transport: CascadeTransport,
    naive: boolean,
): CascadeHostRoute {
    const entryPort = mapCascadePort(c, port, transport);
    const address = naive ? c.entryHostname : c.entryAddress;
    if (!entryPort || !address || c.exitAddress !== nodeAddress) return { blocked: true };
    return {
        blocked: false,
        address,
        port: entryPort,
        mode: c.mode,
        countryCode: c.countryCode,
        exitAddress: c.exitAddress,
        routes: c.routes,
    };
}

// XHTTP may open a second connection using explicit downloadSettings.
export function remapCascadeDownload(
    extra: Record<string, unknown> | null,
    route: Extract<CascadeHostRoute, { blocked: false }>,
    originalAddress: string,
): { extra: Record<string, unknown> | null } | null {
    if (!extra) return { extra };
    const keys = ['downloadSettings', 'download_settings'].filter(
        (key) => extra[key] !== undefined,
    );
    if (!keys.length) return { extra };
    if (keys.length !== 1) return null;
    const key = keys[0],
        leg = record(extra[key]);
    if (
        (leg.address !== originalAddress && leg.address !== route.exitAddress) ||
        !validPort(leg.port)
    )
        return null;
    const port = route.routes.find(
        (r) => r.protocol === 'TCP' && r.exitPort === leg.port,
    )?.entryPort;
    if (!port) return null;
    const next = { ...leg, address: route.address, port };
    // Keep an implicit TLS hostname from the original download address.
    if (leg.security === 'tls' && isHostname(leg.address)) {
        const tlsKey = leg.tls_settings !== undefined ? 'tls_settings' : 'tlsSettings';
        const tls = record(leg[tlsKey]);
        if (!tls.serverName && !tls.server_name)
            Object.assign(next, { [tlsKey]: { ...tls, serverName: leg.address } });
    }
    return { extra: { ...extra, [key]: next } };
}

type Binding = { protocol: CascadeTransport; port?: number; portRange?: string };
// Only advertise explicitly provisioned relay ports; never leak unmapped exit bindings.
export function mapCascadeBindings(c: CascadeV2, bindings: Binding[] = []): Binding[] {
    const result: Binding[] = [];
    for (const binding of bindings) {
        const match = binding.portRange?.match(/^(\d+)-(\d+)$/);
        const first = binding.port ?? Number(match?.[1]),
            last = binding.port ?? Number(match?.[2]);
        if (!validPort(first) || !validPort(last) || last < first || last - first >= 64) continue;
        const values = [];
        for (let p = first; p <= last; p++) {
            const mapped = mapCascadePort(c, p, binding.protocol);
            if (mapped !== undefined) values.push(mapped);
        }
        values.sort((a, b) => a - b);
        for (let i = 0; i < values.length;) {
            let j = i;
            while (j + 1 < values.length && values[j + 1] === values[j] + 1) j++;
            result.push(
                j === i
                    ? { protocol: binding.protocol, port: values[i] }
                    : { protocol: binding.protocol, portRange: `${values[i]}-${values[j]}` },
            );
            i = j + 1;
        }
    }
    return result;
}
