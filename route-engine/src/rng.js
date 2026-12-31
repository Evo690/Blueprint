/*
 * Deterministic RNG plumbing.
 *
 * Everything the engine rolls is derived from the seed + a "channel" (a small
 * array of integers/strings). That means:
 *   - the same seed always produces the same shops, tags, bosses and packs
 *   - the engine can re-roll *uncertain* things (draws, pack hits) independently
 *     per sampled world without touching the seed's fixed layout
 */

/** FNV-1a 32-bit hash of a string. */
export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/** Mix a 32-bit integer. */
export function mix(h) {
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

/** fast non-crypto PRNG */
export function mulberry32(a) {
  let t = a >>> 0;
  return function next() {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = t;
    r = Math.imul(r ^ (r >>> 15), r | 1);
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

/** Turn any list of channel parts into a 32-bit stream id. */
export function channelId(seedHash, ...parts) {
  let h = seedHash >>> 0;
  for (const part of parts) {
    const n = typeof part === 'number' ? part | 0 : hashString(String(part));
    h = mix((h ^ n) >>> 0);
  }
  return h >>> 0;
}

/**
 * A deterministic random stream. Cheap to create: create one per channel.
 */
export class Stream {
  constructor(seedHash, ...parts) {
    this.id = channelId(seedHash, ...parts);
    this._next = mulberry32(this.id);
  }
  /** float in [0, 1) */
  f() {
    return this._next();
  }
  /** integer in [0, n) */
  int(n) {
    return Math.floor(this._next() * n);
  }
  /** float in [a, b) */
  range(a, b) {
    return a + this._next() * (b - a);
  }
  chance(p) {
    return this._next() < p;
  }
  pick(arr) {
    return arr[this.int(arr.length)];
  }
  /** weighted pick: items = [[value, weight], ...] */
  weighted(items) {
    let total = 0;
    for (const [, w] of items) total += w;
    let r = this._next() * total;
    for (const [v, w] of items) {
      r -= w;
      if (r <= 0) return v;
    }
    return items[items.length - 1][0];
  }
  shuffle(arr) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
  /** k distinct entries, or as many as available */
  sample(arr, k) {
    return this.shuffle(arr).slice(0, Math.min(k, arr.length));
  }
  /** roughly normal(0,1) sample */
  gauss() {
    const u = Math.max(1e-9, this._next());
    const v = this._next();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
}

export function makeStream(seedHash, ...parts) {
  return new Stream(seedHash, ...parts);
}

/** Deterministic float in [0,1) for an arbitrary channel (no object churn). */
export function roll(seedHash, ...parts) {
  const s = new Stream(seedHash, ...parts);
  return s.f();
}
