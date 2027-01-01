export type NativeState = 'disabled' | 'idle' | 'online' | 'sync-required' | 'unknown';
export type NativeHealth = { mieru: NativeState; naive: NativeState };
export type ProtocolHealth = NativeHealth & { xray: 'online' | 'unknown'; checkedAt: string };
const allowed = new Set(['disabled', 'idle', 'online', 'sync-required']);

export function normalizeNativeHealth(value: unknown): NativeHealth {
    const data = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
    const parse = (v: unknown): NativeState =>
        typeof v === 'string' && allowed.has(v) ? (v as NativeState) : 'unknown';
    return { mieru: parse(data.mieru), naive: parse(data.naive) };
}

export function wantsNativeRecovery(health: NativeHealth): boolean {
    return health.mieru === 'sync-required' || health.naive === 'sync-required';
}

export const protocolHealthKey = (uuid: string) => 'aexva:protocol-health:' + uuid;
