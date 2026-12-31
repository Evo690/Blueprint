/**
 * Deterministic RNG utilities for the Route Engine.
 *
 * Every random thing the engine does (what a shop offers, which random
 * rollouts it explores) is derived from the seed the player typed in. That
 * makes the whole search reproducible: the same seed always produces the same
 * route space and the same scores.
 */

/** FNV-1a, 32 bit. Stable across runs/platforms. */
export function hash32(str: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
        h ^= str.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

/** Mulberry32 PRNG - tiny, fast, good enough for a game engine. */
export function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return function next() {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Build a fresh stream from any number of key parts, e.g. stream(seed, 'shop', 3). */
export function stream(...parts: Array<string | number>): () => number {
    return mulberry32(hash32(parts.join('\u241f')));
}

export class Rng {
    private readonly next: () => number;

    constructor(source: string | number | Array<string | number>) {
        this.next =
            typeof source === 'number'
                ? mulberry32(source)
                : Array.isArray(source)
                  ? stream(...source)
                  : mulberry32(hash32(source));
    }

    /** float in [0, 1) */
    float(): number {
        return this.next();
    }

    /** int in [0, max) */
    int(max: number): number {
        return Math.floor(this.next() * max);
    }

    /** int in [min, max] inclusive */
    range(min: number, max: number): number {
        return min + this.int(max - min + 1);
    }

    chance(p: number): boolean {
        return this.next() < p;
    }

    pick<T>(items: ReadonlyArray<T>): T {
        return items[this.int(items.length)];
    }

    shuffle<T>(items: ReadonlyArray<T>): Array<T> {
        const out = items.slice();
        for (let i = out.length - 1; i > 0; i--) {
            const j = this.int(i + 1);
            [out[i], out[j]] = [out[j], out[i]];
        }
        return out;
    }

    /** Weighted pick. Weights must be positive. */
    weighted<T>(items: ReadonlyArray<T>, weight: (item: T) => number): T {
        let total = 0;
        for (const item of items) total += Math.max(0, weight(item));
        if (total <= 0) return items[0];
        let roll = this.next() * total;
        for (const item of items) {
            roll -= Math.max(0, weight(item));
            if (roll <= 0) return item;
        }
        return items[items.length - 1];
    }
}

/** Normalise whatever the user typed into a canonical seed string. */
export function normalizeSeed(raw: string): string {
    const cleaned = (raw || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    return cleaned;
}
