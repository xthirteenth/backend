import { parseMieruOptions } from '@common/helpers/xray-config/native-protocol-options';

import { asRecord } from './aexva-cascade';
import { type CascadePort, type CascadeTransport, validPort } from './cascade-v2-routes';

export type RelayHost = {
    address: string;
    port: number;
    type: string;
    raw: unknown;
    xhttpExtraParams: unknown;
};

/** Only published, unambiguously assigned host endpoints are passed by the caller. */
export function deriveRelayRoutes(hosts: RelayHost[], exitAddress: string): CascadePort[] {
    const routes = new Map<string, CascadePort>();
    const add = (protocol: CascadeTransport, port: unknown) => {
        if (!validPort(port)) throw new Error('Invalid published port');
        routes.set(protocol + ':' + port, { protocol, exitPort: port, entryPort: port });
        if (routes.size > 64) throw new Error('Relay supports at most 64 TCP/UDP bindings');
    };
    for (const host of hosts) {
        const raw = asRecord(host.raw);
        const settings = asRecord(raw.settings);
        const stream = asRecord(raw.streamSettings);
        if (host.type === 'mieru') {
            if (settings.transport !== 'TCP' && settings.transport !== 'UDP') {
                throw new Error('Invalid Mieru transport');
            }
            add(settings.transport, host.port);
            if (raw.port === host.port) {
                for (const binding of parseMieruOptions(host.port, settings).bindings) {
                    const [first, last] = binding.portRange
                        ? binding.portRange.split('-').map(Number)
                        : [binding.port, binding.port];
                    if (!validPort(first) || !validPort(last))
                        throw new Error('Invalid Mieru range');
                    for (let port = first; port <= last; port++) add(binding.protocol, port);
                }
            }
        } else if (host.type === 'naive') {
            add(settings.naiveTransport === 'h3' ? 'UDP' : 'TCP', host.port);
        } else if (host.type === 'vless') {
            add(stream.network === 'kcp' ? 'UDP' : 'TCP', host.port);
            if (stream.network === 'xhttp' || stream.network === 'splithttp') {
                const override = asRecord(host.xhttpExtraParams);
                const extra = Object.keys(override).length
                    ? override
                    : asRecord(asRecord(stream.xhttpSettings ?? stream.splithttpSettings).extra);
                const leg = asRecord(extra.downloadSettings ?? extra.download_settings);
                if (Object.keys(leg).length) {
                    if (leg.address !== host.address && leg.address !== exitAddress) {
                        throw new Error('XHTTP download endpoint must belong to this node');
                    }
                    add('TCP', leg.port);
                }
            }
        }
    }
    if (!routes.size) throw new Error('No supported published host ports');
    return [...routes.values()].sort(
        (a, b) => a.protocol.localeCompare(b.protocol) || a.exitPort - b.exitPort,
    );
}
