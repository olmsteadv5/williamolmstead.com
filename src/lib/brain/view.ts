export type Vec3 = [number, number, number];
export type Mode = 'sag' | 'cor' | 'axi' | 'view';

export const modes: { id: Mode; name: string }[] = [
	{ id: 'sag', name: 'Sagittal' },
	{ id: 'cor', name: 'Coronal' },
	{ id: 'axi', name: 'Axial' },
	{ id: 'view', name: 'View plane' }
];

export type Volume = {
	dims: Vec3;
	vox: number;
	origin_mm: Vec3;
	data: Uint8Array; // RG: T1 intensity, tissue probability
	half: Vec3; // box half-extents, longest side = 1
};

const rad = (a: number) => (a * Math.PI) / 180;
export const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

async function gunzip(b64: string) {
	const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
	const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function loadVolume(url: string): Promise<Volume> {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`${url}: ${res.status}`);
	const j = await res.json();
	const m = Math.max(...j.dims);
	return {
		dims: j.dims,
		vox: j.vox,
		origin_mm: j.origin_mm,
		data: await gunzip(j.vol),
		half: j.dims.map((x: number) => (x / m) * 0.5) as Vec3
	};
}

// MNI mm -> box coords
export function mmToBox(v: Volume, mm: Vec3): Vec3 {
	return mm.map(
		(x, i) => ((x - v.origin_mm[i]) / (v.dims[i] * v.vox) - 0.5) * 2 * v.half[i]
	) as Vec3;
}

// orthographic camera orbiting a z-up box
export function camera(yaw: number, pitch: number) {
	const c: Vec3 = [
		Math.cos(rad(pitch)) * Math.cos(rad(yaw)),
		Math.cos(rad(pitch)) * Math.sin(rad(yaw)),
		Math.sin(rad(pitch))
	];
	const f: Vec3 = [-c[0], -c[1], -c[2]];
	const l = Math.hypot(f[1], f[0]) || 1;
	const r: Vec3 = [f[1] / l, -f[0] / l, 0];
	const u: Vec3 = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
	return { c, f, r, u };
}

const axis = (mode: Mode): Vec3 =>
	mode === 'sag' ? [1, 0, 0] : mode === 'cor' ? [0, 1, 0] : [0, 0, 1];

// k in [0,1]: 0 = uncut, 1 = cut all the way through. tilt, when set, replaces the mode's normal
export function cutPlane(
	mode: Mode,
	cam: ReturnType<typeof camera>,
	half: Vec3,
	k: number,
	tilt: Vec3 | null = null
) {
	let n: Vec3;
	if (tilt) {
		const s = dot(tilt, cam.c) >= 0 ? 1 : -1;
		n = [tilt[0] * s, tilt[1] * s, tilt[2] * s];
	} else if (mode === 'view') n = cam.c;
	else {
		const a = axis(mode);
		// flip so the cut always peels toward the viewer
		const s = dot(a, cam.c) >= 0 ? 1 : -1;
		n = [a[0] * s, a[1] * s, a[2] * s];
	}
	const ext = Math.abs(n[0]) * half[0] + Math.abs(n[1]) * half[1] + Math.abs(n[2]) * half[2];
	return { n, ext, d: ext * (1 - 2 * k) };
}

export function readout(
	mode: Mode,
	v: Volume,
	plane: ReturnType<typeof cutPlane>,
	k: number,
	tilted = false
) {
	if (tilted) return { name: 'Tilted cut', detail: `${Math.round(k * 100)}% deep` };
	const name = modes.find((m) => m.id === mode)!.name;
	if (k <= 0.001) return { name, detail: 'uncut' };
	if (mode === 'view') return { name, detail: `${Math.round(k * 100)}% deep` };
	const i = mode === 'sag' ? 0 : mode === 'cor' ? 1 : 2;
	const tx = (plane.n[i] * plane.d) / (2 * v.half[i]) + 0.5;
	const mm = Math.round(v.origin_mm[i] + tx * v.dims[i] * v.vox);
	const slice = clamp(Math.round(tx * v.dims[i]), 0, v.dims[i]);
	const sign = mm > 0 ? '+' : mm < 0 ? '−' : '';
	return {
		name,
		detail: `${'xyz'[i]} = ${sign}${Math.abs(mm)} mm · slice ${slice} of ${v.dims[i]}`
	};
}

// rotate v around a unit axis
export function rotate(v: Vec3, axis: Vec3, ang: number): Vec3 {
	const c = Math.cos(ang);
	const s = Math.sin(ang);
	const d = dot(axis, v) * (1 - c);
	return [
		v[0] * c + (axis[1] * v[2] - axis[2] * v[1]) * s + axis[0] * d,
		v[1] * c + (axis[2] * v[0] - axis[0] * v[2]) * s + axis[1] * d,
		v[2] * c + (axis[0] * v[1] - axis[1] * v[0]) * s + axis[2] * d
	];
}

const tissueAt = (v: Volume, p: number[]) => {
	const [X, Y, Z] = v.dims;
	const x = clamp(Math.floor((p[0] / (2 * v.half[0]) + 0.5) * X), 0, X - 1);
	const y = clamp(Math.floor((p[1] / (2 * v.half[1]) + 0.5) * Y), 0, Y - 1);
	const z = clamp(Math.floor((p[2] / (2 * v.half[2]) + 0.5) * Z), 0, Z - 1);
	return v.data[(x + X * (y + Y * z)) * 2 + 1] > 127;
};

// same march as the shader, on the cpu, for one screen point.
// ux, uy are the shader's uv (aspect already applied). kind: 1 = surface, 2 = cut face
export function pick(
	v: Volume,
	cam: ReturnType<typeof camera>,
	plane: ReturnType<typeof cutPlane>,
	scale: number,
	ux: number,
	uy: number
): { kind: 1 | 2; p: Vec3 } | null {
	const ro = [0, 1, 2].map((i) => -cam.f[i] * 2 + cam.r[i] * ux * scale + cam.u[i] * uy * scale);
	const rd = cam.f;
	let tn = -1e9;
	let tf = 1e9;
	for (let i = 0; i < 3; i++) {
		const iv = 1 / (rd[i] || 1e-9);
		const a = (-v.half[i] - ro[i]) * iv;
		const b = (v.half[i] - ro[i]) * iv;
		tn = Math.max(tn, Math.min(a, b));
		tf = Math.min(tf, Math.max(a, b));
	}
	if (tf <= tn) return null;
	const dt = 0.6 / Math.max(...v.dims);
	const at = (t: number): Vec3 => [ro[0] + rd[0] * t, ro[1] + rd[1] * t, ro[2] + rd[2] * t];
	let removed = false;
	for (let t = tn; t <= tf; t += dt) {
		const p = at(t);
		const kept = dot(p, plane.n) <= plane.d;
		if (kept) {
			if (removed) {
				const dn = dot(rd, plane.n);
				const tp = Math.abs(dn) > 1e-5 ? (plane.d - dot(ro, plane.n)) / dn : t;
				const pp = at(clamp(tp, t - dt, t));
				if (tissueAt(v, pp)) return { kind: 2, p: pp };
			}
			if (tissueAt(v, p)) return { kind: 1, p };
		}
		removed = !kept;
	}
	return null;
}

// a sparse cloud of tissue points, for asking how much brain is left on the kept side
export function tissuePoints(v: Volume, step = 3) {
	const [X, Y, Z] = v.dims;
	const pts: number[] = [];
	for (let z = 0; z < Z; z += step)
		for (let y = 0; y < Y; y += step)
			for (let x = 0; x < X; x += step)
				if (v.data[(x + X * (y + Y * z)) * 2 + 1] > 127)
					pts.push(
						((x + 0.5) / X - 0.5) * 2 * v.half[0],
						((y + 0.5) / Y - 0.5) * 2 * v.half[1],
						((z + 0.5) / Z - 0.5) * 2 * v.half[2]
					);
	return new Float32Array(pts);
}

export function keptFraction(pts: Float32Array, plane: ReturnType<typeof cutPlane>) {
	const [a, b, c] = plane.n;
	let kept = 0;
	for (let i = 0; i < pts.length; i += 3)
		if (pts[i] * a + pts[i + 1] * b + pts[i + 2] * c <= plane.d) kept++;
	return kept / Math.max(1, pts.length / 3);
}
