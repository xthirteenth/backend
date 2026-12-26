import { PrismaService } from '@common/database/prisma.service';

import { calculateNaiveUsage, NaiveCumulativeUser } from './naive-accounting';

/** An existing node must either have an assigned Naive inbound or previously
 * stored counters. Older nodes are not polled for an unsupported endpoint. */
export async function shouldPollNaive(prisma: PrismaService, nodeUuid: string): Promise<boolean> {
    const rows = await prisma.$queryRaw<{ enabled: boolean }[]>`SELECT EXISTS (
      SELECT 1 FROM config_profile_inbounds_to_nodes r JOIN config_profile_inbounds i ON i.uuid = r.config_profile_inbound_uuid
      WHERE r.node_uuid = ${nodeUuid}::uuid AND i.type = 'naive'
      UNION ALL SELECT 1 FROM naive_traffic_baselines WHERE node_uuid = ${nodeUuid}::uuid
    ) AS enabled`;
    return rows[0]?.enabled === true;
}

/** Commit user usage, node history and the acknowledgement baseline together.
 * A network retry cannot count an already-committed sample twice. */
export async function recordNaiveUsage(
    prisma: PrismaService,
    nodeUuid: string,
    samples: NaiveCumulativeUser[],
    multiplier: string,
): Promise<void> {
    const scale = BigInt(multiplier);
    if (scale < 0n) throw new Error('Invalid Naive consumption multiplier');
    await prisma.$transaction(
        async (tx) => {
            const nodes = await tx.$queryRaw<
                { id: bigint }[]
            >`SELECT id FROM nodes WHERE uuid = ${nodeUuid}::uuid FOR UPDATE`;
            if (nodes.length !== 1) throw new Error('Naive node no longer exists');
            const rows = await tx.$queryRaw<
                { counters: NaiveCumulativeUser[] }[]
            >`SELECT counters FROM naive_traffic_baselines WHERE node_uuid = ${nodeUuid}::uuid`;
            const { baseline, usage } = calculateNaiveUsage(rows[0]?.counters ?? [], samples);
            // Stable ordering prevents deadlocks across multiple nodes billing one user.
            usage.sort((a, b) => (BigInt(a.username) < BigInt(b.username) ? -1 : 1));
            let up = 0n,
                down = 0n;
            for (const user of usage) {
                const raw = BigInt(user.uplink) + BigInt(user.downlink);
                const charged = (raw * scale) / 1000000000n;
                up += BigInt(user.uplink);
                down += BigInt(user.downlink);
                const id = BigInt(user.username);
                const changed =
                    await tx.$executeRaw`UPDATE user_traffic SET used_traffic_bytes = used_traffic_bytes + ${charged}, lifetime_used_traffic_bytes = lifetime_used_traffic_bytes + ${charged}, online_at = NOW(), first_connected_at = COALESCE(first_connected_at,NOW()), last_connected_node_uuid = ${nodeUuid}::uuid WHERE id = ${id}`;
                if (changed)
                    await tx.$executeRaw`INSERT INTO nodes_user_usage_history (node_id,user_id,total_bytes,created_at,updated_at) VALUES (${nodes[0].id},${id},${raw},CURRENT_DATE,NOW()) ON CONFLICT (node_id,created_at,user_id) DO UPDATE SET total_bytes = nodes_user_usage_history.total_bytes + EXCLUDED.total_bytes, updated_at = NOW()`;
            }
            if (up || down) {
                await tx.$executeRaw`UPDATE nodes SET traffic_used_bytes = COALESCE(traffic_used_bytes,0) + (trunc(((${up + down})::numeric * node_consumption_multiplier) / 1000000000))::bigint WHERE uuid = ${nodeUuid}::uuid`;
                await tx.$executeRaw`INSERT INTO nodes_usage_history (node_uuid,upload_bytes,download_bytes,total_bytes,created_at,updated_at) VALUES (${nodeUuid}::uuid,${up},${down},${up + down},date_trunc('hour',NOW()),NOW()) ON CONFLICT (node_uuid,created_at) DO UPDATE SET upload_bytes=nodes_usage_history.upload_bytes+EXCLUDED.upload_bytes,download_bytes=nodes_usage_history.download_bytes+EXCLUDED.download_bytes,total_bytes=nodes_usage_history.total_bytes+EXCLUDED.total_bytes,updated_at=NOW()`;
            }
            await tx.$executeRaw`INSERT INTO naive_traffic_baselines (node_uuid,counters,updated_at) VALUES (${nodeUuid}::uuid,${JSON.stringify(baseline)}::jsonb,NOW()) ON CONFLICT(node_uuid) DO UPDATE SET counters=EXCLUDED.counters,updated_at=NOW()`;
        },
        { timeout: 30000 },
    );
}
