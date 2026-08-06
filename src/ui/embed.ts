// Point positioning for the visualizer: real semantic layout when an
// embedder is configured (cairn.toml [ui] embeddings_url/model), a
// deterministic hash-cluster layout when it isn't -- grouped by
// topic+star (or star alone for star/flare points) so related activity
// still reads as a neighborhood even with zero external services. Layout
// must never block a point's first appearance: every point gets a fallback
// position immediately; a real embedding, when it arrives, retargets it
// (the client already lerps position toward `pos` on every update, so this
// reads as the point drifting into its semantic neighborhood, not popping).

export type Vec3 = [number, number, number];

function fnv1a(str: string): number {
	let h = 2166136261;
	for (let i = 0; i < str.length; i++) {
		h ^= str.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

function hash3(seed: string): Vec3 {
	let h = fnv1a(seed);
	const r1 = ((h >>> 0) % 10000) / 10000;
	h = Math.imul(h ^ (h >>> 15), 2246822519);
	const r2 = ((h >>> 0) % 10000) / 10000;
	h = Math.imul(h ^ (h >>> 13), 3266489917);
	const r3 = ((h >>> 0) % 10000) / 10000;
	return [r1 * 2 - 1, r2 * 2 - 1, r3 * 2 - 1];
}

function clampUnit(v: number): number {
	return Math.max(-1, Math.min(1, v));
}

// Cluster center from `clusterKey` (e.g. "topic:star"), jittered by the
// point's own id so members of one cluster spread out instead of stacking.
export function hashClusterPosition(clusterKey: string, itemId: string): Vec3 {
	const c = hash3(clusterKey);
	const j = hash3(itemId);
	return [
		clampUnit(c[0] * 0.72 + j[0] * 0.24),
		clampUnit(c[1] * 0.72 + j[1] * 0.24),
		clampUnit(c[2] * 0.72 + j[2] * 0.24),
	];
}

function normalizeVec(v: Float64Array): void {
	let s = 0;
	for (let j = 0; j < v.length; j++) s += v[j] * v[j];
	s = Math.sqrt(s) || 1;
	for (let j = 0; j < v.length; j++) v[j] /= s;
}

function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
	let s = 0;
	for (let j = 0; j < a.length; j++) s += a[j] * b[j];
	return s;
}

const PCA_ITERS = 20;

type PcaBasis = { mean: number[]; components: number[][] };

function computePCA(vectors: number[][]): PcaBasis {
	const n = vectors.length;
	const d = vectors[0].length;
	const mean = new Float64Array(d);
	for (const v of vectors) for (let j = 0; j < d; j++) mean[j] += v[j] / n;
	const X = vectors.map((v) => {
		const c = new Float64Array(d);
		for (let j = 0; j < d; j++) c[j] = v[j] - mean[j];
		return c;
	});
	const components: Float64Array[] = [];
	for (let k = 0; k < 3; k++) {
		let vec = new Float64Array(d);
		for (let j = 0; j < d; j++) vec[j] = Math.random() - 0.5;
		normalizeVec(vec);
		for (let iter = 0; iter < PCA_ITERS; iter++) {
			const u = new Float64Array(n);
			for (let i = 0; i < n; i++) u[i] = dot(X[i], vec);
			const next = new Float64Array(d);
			for (let i = 0; i < n; i++) {
				const ui = u[i];
				const row = X[i];
				for (let j = 0; j < d; j++) next[j] += ui * row[j];
			}
			normalizeVec(next);
			vec = next;
		}
		components.push(vec);
		for (let i = 0; i < n; i++) {
			const c = dot(X[i], vec);
			const row = X[i];
			for (let j = 0; j < d; j++) row[j] -= c * vec[j];
		}
	}
	return { mean: Array.from(mean), components: components.map((v) => Array.from(v)) };
}

function projectRaw(embedding: number[], basis: PcaBasis): Vec3 {
	const { mean, components } = basis;
	const centered = new Float64Array(embedding.length);
	for (let j = 0; j < embedding.length; j++) centered[j] = embedding[j] - mean[j];
	return components.map((c) => dot(centered, c)) as Vec3;
}

export type EmbedConfig = { url: string; model: string };

// Embeds text incrementally (batched, debounced by natural arrival rate),
// maintains a PCA basis over everything embedded so far, and reports back
// through `onUpdate` whenever a point's projected position is ready or
// shifts (recomputing the basis moves everyone a little -- acceptable, the
// client lerps). Never throws: a dead or unconfigured endpoint just means
// callers keep using the hash-cluster fallback, reported via `isDown`.
export class Embedder {
	private cache = new Map<string, number[]>();
	private queue: Array<{ id: string; text: string }> = [];
	private flushing = false;
	private pcaBasis: PcaBasis | null = null;
	private pcaCount = 0;
	private mins: Vec3 = [Infinity, Infinity, Infinity];
	private maxs: Vec3 = [-Infinity, -Infinity, -Infinity];
	private down = false;

	constructor(
		private config: EmbedConfig | null,
		private onUpdate: (id: string, pos: Vec3) => void,
	) {}

	get configured(): boolean {
		return this.config !== null;
	}

	get isDown(): boolean {
		return this.down;
	}

	isProjected(id: string): boolean {
		return this.cache.has(id) && this.pcaBasis !== null;
	}

	request(id: string, text: string): void {
		if (!this.config || this.cache.has(id) || this.queue.some((q) => q.id === id)) return;
		this.queue.push({ id, text });
		void this.flush();
	}

	private async flush(): Promise<void> {
		if (this.flushing || this.queue.length === 0 || !this.config) return;
		this.flushing = true;
		const config = this.config;
		try {
			const batch = this.queue.splice(0, 16);
			const res = await fetch(config.url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ model: config.model, input: batch.map((b) => b.text) }),
				signal: AbortSignal.timeout(20000),
			});
			if (!res.ok) throw new Error(`embed endpoint returned ${res.status}`);
			const json = (await res.json()) as { data: Array<{ embedding: number[] }> };
			this.down = false;
			for (let i = 0; i < batch.length; i++) {
				this.cache.set(batch[i].id, json.data[i]!.embedding);
			}
			this.maybeRecomputePCA();
			for (const b of batch) {
				const pos = this.project(b.id);
				if (pos) this.onUpdate(b.id, pos);
			}
		} catch {
			this.down = true;
		} finally {
			this.flushing = false;
			if (this.queue.length > 0) void this.flush();
		}
	}

	private maybeRecomputePCA(): void {
		const n = this.cache.size;
		if (n < 4) return;
		if (this.pcaBasis && n <= this.pcaCount * 1.15) return;
		this.pcaBasis = computePCA([...this.cache.values()]);
		this.pcaCount = n;
		this.mins = [Infinity, Infinity, Infinity];
		this.maxs = [-Infinity, -Infinity, -Infinity];
		for (const emb of this.cache.values()) {
			const p = projectRaw(emb, this.pcaBasis);
			for (let j = 0; j < 3; j++) {
				if (p[j] < this.mins[j]) this.mins[j] = p[j];
				if (p[j] > this.maxs[j]) this.maxs[j] = p[j];
			}
		}
		for (const id of this.cache.keys()) {
			const pos = this.project(id);
			if (pos) this.onUpdate(id, pos);
		}
	}

	private project(id: string): Vec3 | null {
		if (!this.pcaBasis) return null;
		const emb = this.cache.get(id);
		if (!emb) return null;
		const raw = projectRaw(emb, this.pcaBasis);
		return [0, 1, 2].map((j) => {
			const range = this.maxs[j] - this.mins[j];
			return range > 1e-9 ? clampUnit((((raw[j] - this.mins[j]) / range) * 2 - 1)) : 0;
		}) as Vec3;
	}
}
