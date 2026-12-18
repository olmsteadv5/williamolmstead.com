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

// which side of the axis the camera is on right now; the cut peels from there
export function sideFacing(mode: Mode, cam: ReturnType<typeof camera>) {
	return dot(axis(mode), cam.c) >= 0 ? 1 : -1;
}

// k in [0,1]: 0 = uncut, 1 = cut all the way through. side stays fixed so turning around doesn't flip the cut
export function cutPlane(
	mode: Mode,
	cam: ReturnType<typeof camera>,
	half: Vec3,
	k: number,
	side: number
) {
	let n: Vec3;
	if (mode === 'view') n = cam.c;
	else {
		const a = axis(mode);
		n = [a[0] * side, a[1] * side, a[2] * side];
	}
	const ext = Math.abs(n[0]) * half[0] + Math.abs(n[1]) * half[1] + Math.abs(n[2]) * half[2];
	return { n, ext, d: ext * (1 - 2 * k) };
}

export function readout(mode: Mode, v: Volume, plane: ReturnType<typeof cutPlane>, k: number) {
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
