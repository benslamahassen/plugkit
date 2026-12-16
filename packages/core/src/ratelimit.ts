import type { KvNamespace, RateLimitBinding, RateLimitDecision, RateLimitPolicy } from "./types.js";

export interface RateLimiter {
  consume(key: string, policy: RateLimitPolicy, now: number): Promise<RateLimitDecision>;
}

export function assertRateLimitPolicy(policy: RateLimitPolicy, label: string): void {
  if (!Number.isInteger(policy.limit) || policy.limit < 1 || policy.limit > 100_000) {
    throw new Error(`${label} limit must be an integer from 1 to 100000`);
  }
  if (
    !Number.isInteger(policy.windowMs) ||
    policy.windowMs < 1_000 ||
    policy.windowMs > 86_400_000
  ) {
    throw new Error(`${label} windowMs must be an integer from 1000 to 86400000`);
  }
}

export function memoryRateLimiter(): RateLimiter {
  const buckets = new Map<string, { start: number; count: number }>();
  return {
    async consume(key, policy, now) {
      assertRateLimitPolicy(policy, "rate limit");
      prune(buckets, now);
      const start = now - (now % policy.windowMs);
      const bucketKey = `${policy.limit}:${policy.windowMs}:${key}`;
      const existing = buckets.get(bucketKey);
      if (!existing || existing.start !== start) {
        buckets.set(bucketKey, { start, count: 1 });
        return decision(true, policy, policy.limit - 1, start);
      }
      if (existing.count >= policy.limit) {
        return decision(false, policy, 0, existing.start);
      }
      existing.count += 1;
      return decision(true, policy, policy.limit - existing.count, existing.start);
    },
  };
}

/**
 * Fixed-window counter in KV. Concurrent requests can under-count because KV
 * writes are not a compare-and-swap. Use this for coarse limits; use the
 * Workers Rate Limiting binding or a Durable Object when the cap must hold
 * across isolates.
 */
export function kvRateLimiter(kv: KvNamespace): RateLimiter {
  return {
    async consume(key, policy, now) {
      assertRateLimitPolicy(policy, "rate limit");
      const start = now - (now % policy.windowMs);
      const storageKey = `rl:${encodeURIComponent(key)}:${start}`;
      const raw = await kv.get(storageKey);
      const count = raw === null ? 0 : Number(raw);
      if (!Number.isFinite(count) || count >= policy.limit) {
        return decision(false, policy, 0, start);
      }
      const next = count + 1;
      const ttlSeconds = Math.max(60, Math.ceil(policy.windowMs / 1000) + 10);
      await kv.put(storageKey, String(next), { expirationTtl: ttlSeconds });
      return decision(next <= policy.limit, policy, Math.max(0, policy.limit - next), start);
    },
  };
}

/**
 * The binding's limit and period come from wrangler.jsonc, not from `policy`.
 * `policy` is stored on the decision so callers can describe the intended cap.
 * `remaining` is null because the binding does not return a counter.
 */
export function cloudflareRateLimiter(binding: RateLimitBinding): RateLimiter {
  return {
    async consume(key, policy, now) {
      assertRateLimitPolicy(policy, "rate limit");
      const result = await binding.limit({ key: key.slice(0, 512) });
      const start = now - (now % policy.windowMs);
      return {
        allowed: result.success,
        limit: policy.limit,
        remaining: null,
        resetAt: start + policy.windowMs,
      };
    },
  };
}

function decision(
  allowed: boolean,
  policy: RateLimitPolicy,
  remaining: number,
  start: number,
): RateLimitDecision {
  return {
    allowed,
    limit: policy.limit,
    remaining,
    resetAt: start + policy.windowMs,
  };
}

function prune(buckets: Map<string, { start: number; count: number }>, now: number): void {
  if (buckets.size < 5_000) return;
  for (const [key, bucket] of buckets) {
    if (bucket.start + 86_400_000 < now) buckets.delete(key);
  }
}
