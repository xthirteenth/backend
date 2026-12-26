CREATE TABLE "naive_traffic_baselines" (
  "node_uuid" UUID PRIMARY KEY REFERENCES "nodes"("uuid") ON DELETE CASCADE,
  "counters" JSONB NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
