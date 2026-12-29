import type { CascadeHostRoute } from '@modules/metadata/cascade-v2-routes';

import { HostsEntity } from './hosts.entity';

export interface IHostMieruServer {
    nodeUuid: string;
    entryCountryCode?: string;
    nodeName: string;
    countryCode: string;
    address: string;
    port: number;
    protocol: 'TCP' | 'UDP';
    extraPortBindings?: import('@common/helpers/xray-config/native-protocol-options').MieruPortBinding[];
    mtu?: number;
    multiplexing?: import('@common/helpers/xray-config/native-protocol-options').MieruMultiplexing;
    handshakeMode?: import('@common/helpers/xray-config/native-protocol-options').MieruHandshake;
}

type HostWithRawInboundConstructorData = {
    rawInbound: object | null;
    inboundTag: string;
    xrayJsonTemplate: object | null;
    mieruServers?: IHostMieruServer[];
    naiveAvailable?: boolean;
    cascadeRoute?: CascadeHostRoute;
} & ConstructorParameters<typeof HostsEntity>[0];

export class HostWithRawInbound extends HostsEntity {
    public rawInbound: object | null;
    public inboundTag: string;
    public xrayJsonTemplate: object | null;
    public mieruServers: IHostMieruServer[];
    public naiveAvailable: boolean;
    public cascadeRoute?: CascadeHostRoute;

    constructor(data: HostWithRawInboundConstructorData) {
        super(data);

        this.rawInbound = data.rawInbound;
        this.inboundTag = data.inboundTag;
        this.xrayJsonTemplate = data.xrayJsonTemplate;
        this.mieruServers = data.mieruServers ?? [];
        this.naiveAvailable = data.naiveAvailable === true;
        this.cascadeRoute = data.cascadeRoute;
    }
}
