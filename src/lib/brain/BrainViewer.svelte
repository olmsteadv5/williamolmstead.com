<script lang="ts">
	import { onMount } from 'svelte';
	import { asset } from '$app/paths';
	import {
		vertex,
		fragment,
		maskFragment,
		blurFragment,
		compositeFragment,
		wakeFragment
	} from './shader';
	import {
		planeFromNormal,
		camera,
		clamp,
		cutPlane,
		loadVolume,
		pick,
		tissuePoints,
		keptFraction,
		type Vec3,
		modes,
		type Mode,
		type Volume
	} from './view';
	import {
		heart,
		beatPhase,
		beatEnvelope,
		beatPeakMs,
		holdBeats,
		tune,
		ringDuration
	} from './heart.svelte';
	import Rolling from './Rolling.svelte';
	import { report, watchErrors } from '../report';
	import { replaceState } from '$app/navigation';
	import { theme, toggleTheme } from '../theme.svelte';

	// lensed name tunables (css px unless noted)
	const LENS_STRENGTH = 60; // max push of the letters near the outline
	const LENS_RADIUS = 40; // blur sigma of the brain mask, sets how far the bend reaches
	const SQUEEZE = 2.2; // pull right at the outline, as a multiple of the lens strength
	const SQUEEZE_REACH = 14; // css px: how quickly that squeeze lets go moving away from the brain
	const GAP_PX = 6; // empty space between the brain's outline and the letters
	const GAP_LEVEL = 0.12; // gap edge sits where the blurred outline falls to this
	const GAP_SIGMAS = 1.17; // ...which is this many blur sigmas outside the outline
	const NAME_OPACITY = 1; // 1 = full ink, lower fades the letters toward the paper
	const FRINGE = 0.2; // color split along bent edges, as a fraction of how far they're pushed (0 = off)

	// ascii wake tunables (css px unless noted)
	const WAKE_REACH = 56; // how wide a path the cursor leaves
	const WAKE_TRAIL_MS = 1200; // how long the trail takes to settle back to dots
	const WAKE_PULL = 22; // how far glyphs get dragged along the motion
	const GLYPH_COLS = 105; // trail glyph cells across the name block's width: higher is smaller
	const GLYPHS = ' .:-=+*#%@'; // sparse to dense, picked by the brain's shading
	const WAKE_DIV = 4; // wake buffer is this many css px per texel
	// the trail is drawn by a brush on a spring behind the cursor, so it has weight: it swings wide on turns and overshoots a bit
	const BRUSH_HZ = 3.5; // spring frequency, lower feels heavier
	const BRUSH_DAMP = 0.55; // 1 = no overshoot, lower = bouncier
	const IMPACT_MS = 700; // the dent when the cursor lands on the brain
	const FIELD_IDLE_MS = 300; // cursor resting this long on the brain's shell raises its force field
	const FIELD_RADIUS = 46; // css px
	const FIELD_EASE_MS = 260;
	const MORPH_MS = 480; // switching planes rotates the cut over instead of jumping
	const FLIP_MS = 340; // turning the brain past side-on swings the cut around to the other side
	const SCATTER_SPEED = 0.0012; // cut speed (k per ms) where the cut face's dots are fully scattered
	const SETTLE_RELEASE = 0.18; // how fast the cut's measured speed lets go (drives the flinch)
	const SCATTER_HOLD_MS = 120; // the cut face stays scattered this long after the cut slows...
	const SCATTER_FADE_MS = 450; // ...then falls back into the pattern over this long
	const FLINCH_MS = 420; // ...and the gap around the brain briefly opens and closes
	const FLINCH = 0.45; // how much the gap opens
	const LEAN_EASE_MS = 200; // letters swelling toward the cursor
	const BREATH_K = 0.0025; // the cut nudges this deep (a fraction of a slice) on each heartbeat
	const HOLD_MS = 300; // press and hold on the brain this long and it starts scanning through
	const SCAN_SPEED = 0.00035; // cut depth per ms while scanning
	const SCAN_RETURN_MS = 650; // letting go springs the cut back
	const SPIN_FULL = 1.6; // drag speed (px per ms) where the rim is fully ascii
	const SPIN_DECAY_MS = 160;
	const OVER_MAX = 0.06; // how far past the cut's ends you can push, in cut depth
	const SQUASH = 0.55; // overscroll to squash, kept gentle
	const OVER_HZ = 4.2; // overscroll spring
	const OVER_DAMP = 0.42;
	const FLOOD_MS = 900; // theme switch spreading out from the brain
	// mirrors layout.css, so the flood can paint the new theme before the page flips
	const PALETTE = {
		light: { ink: '#141414', paper: '#f3f1ec' },
		dark: { ink: '#e9e7e1', paper: '#0e0f12' }
	};
	const NAME_WAKE = 3; // how far the trail nudges the name, much gentler than the brain
	const GLIDE_MS = 140; // scroll momentum on the cut: higher glides longer
	const HASH_DELAY_MS = 400; // wait this long after the view settles before updating the link
	const BRAIN_DOTS = 450; // dither dots across the name block's width: lower is chunkier, same on every screen and zoom
	const MAX_DPR = 2;
	const IDLE_FPS = 30; // when only the sway or the pulse is moving, draw at this rate to save battery
	// quality steps for slow devices: coarser ray steps, then a lower canvas resolution
	const QUALITY = [
		{ step: 1, dpr: 2 },
		{ step: 1.4, dpr: 1.5 },
		{ step: 1.9, dpr: 1 }
	];
	const MASK_DIV = 2; // mask is this many times smaller than the brain buffer
	const NAME_LINES = ['WILLIAM', 'OLMSTEAD'];
	const NAME_WEIGHT = 700;
	const NAME_TRACKING = -0.03; // em, tighter than the font's default
	const NAME_MARGIN = 0.06; // clear border around the name, as a fraction of the stage's short side
	const NAME_LINE_GAP = 0.02; // fraction of the block's height between the two words
	const NAME_ASPECT = 1.2; // the name block's width per unit of height on wide screens
	const NAME_ASPECT_TALL = 0.7; // ...and on tall phone screens, so the letters stretch up instead of looking squat
	const BRAIN_FILL = 0.78; // brain's side-on width as a fraction of the block's width
	// the info line under the name
	const SCAN_LABEL = 'My 2019 MRI brain scan';
	const SCAN_SHORT = 'My 2019 MRI';
	const HEART_SOURCE = 'Live · Oura Ring';
	// the line's text is this fraction of the name block's width, so it keeps the same proportions at any zoom
	const INFO_SIZE = 0.0118;
	const INFO_MIN = 7; // below this the line switches to short labels at INFO_SMALL px
	const INFO_SMALL = 10.5;

	// boot: a tiny preview types in as ascii, then resolves into dither once the full scan is in
	const BOOT_TYPE_MS = 900; // ascii growing out from the center
	const BOOT_HOLD_MS = 300; // the finished ascii brain holds this long before resolving, even on a fast connection
	const BOOT_REVEAL_MS = 1000; // cells resolving into dither
	const NAME_IN_MS = 1800; // the name bleeding in, same pace however fast the scan loads

	// interaction tunables
	const LENS_MIN_MASS = 0.2; // lens strength left when almost all the brain is cut away
	const FOLLOW_YAW = 22; // degrees the brain turns toward the cursor, edge to edge
	const FOLLOW_PITCH = 12;
	const FOLLOW_MS = 400; // how lazily it follows
	const SWAY_BEATS = 24; // with no cursor the brain sways once every this many heartbeats, in step with them
	const TILT_RANGE = 20; // on phones: degrees of tilt that count as moving the cursor edge to edge
	const PROBE_MS = 700; // how long the click ring takes to spread

	const FONT = '"Fraunces 72", Georgia, serif';

	let stage: HTMLDivElement;
	let canvas: HTMLCanvasElement;

	let mode = $state<Mode>('sag');
	let status = $state('');
	let touched = $state(false);
	// where the name block sits, in css px, so the info line can tuck under it
	let block = $state({ x: 0, y: 0, w: 0, h: 0 });
	const infoPx = $derived(block.w * INFO_SIZE);
	const compact = $derived(infoPx < INFO_MIN);

	// view state the render loop reads directly
	let yaw = 155;
	let pitch = 18;
	// yaw/pitch = where you've turned it (base) + a small lean toward the cursor (off)
	let baseYaw = 155;
	let basePitch = 18;
	let offYaw = 0;
	let offPitch = 0;
	let k = 0.3;
	let dirty = true;
	// set once you turn the brain yourself; the slice link only carries the angle after that
	let rotated = false;
	let probe: { p: Vec3; t0: number } | null = null;
	let kVel = 0; // cut speed from scrolling, in k per ms
	// press-and-hold scanning, and the spring back when you let go
	let hold: { t0: number; x: number; y: number; k0: number; active: boolean; dir: number } | null =
		null;
	let scanBack: { from: number; to: number; t0: number } | null = null;
	// fast-spin rim: screen direction of the drag and how strong it is
	const spin = { x: 0, y: 0, a: 0, lastX: 0, lastY: 0, lastT: 0 };
	// overscroll past the cut's ends, on a spring
	let over = 0;
	let overVel = 0;
	// theme flood in progress
	let flood: {
		t0: number;
		inkOld: string;
		paperOld: string;
		oldDark: boolean;
		newDark: boolean;
		flipped: boolean;
	} | null = null;
	const cursor = { nx: 0, ny: 0, inside: false };
	// copy-link: set up in onMount, flashes the left chip when done
	let copyLink: (() => void) | null = null;
	let copied = $state(false);
	// ?tune in the address shows a panel for dialing in the heartbeat timing
	let tuning = $state(false);
	let tuneCopied = $state(false);
	function copyTune() {
		const t = `delay ${tune.delay} · length ${tune.length} · peakAt ${tune.peakAt} · nudge ${tune.nudge}`;
		navigator.clipboard?.writeText(t).then(() => {
			tuneCopied = true;
			setTimeout(() => (tuneCopied = false), 1200);
		});
	}
	// set up in onMount once the volume is in: what's under a screen point, and the current plane
	let pickAt: ((cx: number, cy: number) => ReturnType<typeof pick>) | null = null;

	function setCut(next: number) {
		next = clamp(next, 0, 1);
		k = next;
		touched = true;
		dirty = true;
	}

	function markDirty() {
		dirty = true;
	}

	function setMode(m: Mode) {
		mode = m;
		touched = true;
		dirty = true;
	}

	// the tab icon blinks a small blue dot in its corner on each heartbeat, like the live dot in the bottom row
	let iconLink: HTMLLinkElement | null = null;
	let iconBase = '';
	let iconBeat = '';
	function buildIcons() {
		iconLink = document.querySelector('link[rel="icon"][type="image/svg+xml"]');
		if (!iconLink) return;
		// always from the real file; the link's current href may have been swapped by something else
		iconBase = asset('favicon.svg');
		fetch(iconBase)
			.then((r) => r.text())
			.then((svg) => {
				const dot = '<circle cx="29" cy="3.5" r="2.5" fill="#3d55ff"/></svg>';
				iconBeat = 'data:image/svg+xml,' + encodeURIComponent(svg.replace('</svg>', dot));
			})
			.catch(() => {});
	}
	let iconTimer = 0;
	$effect(() => {
		// track each beat
		void heart.lastBeat;
		if (!iconLink || !iconBeat || !heart.on) return;
		// blink at the shared peak, when the wave reaches the brain's edge
		clearTimeout(iconTimer);
		iconTimer = window.setTimeout(() => {
			if (!iconLink) return;
			iconLink.href = iconBeat;
			iconTimer = window.setTimeout(() => iconLink && (iconLink.href = iconBase), 200);
		}, beatPeakMs());
	});

	// redraw when the theme or mode flips
	$effect(() => {
		void theme.current;
		void mode;
		dirty = true;
	});

	onMount(() => {
		const gl = canvas.getContext('webgl2', { antialias: false });
		const unwatch = watchErrors();
		if (!gl) {
			status = 'This needs WebGL2, which your browser has turned off.';
			report('webgl', 'no webgl2');
			return unwatch;
		}
		// the gpu can drop the context (driver reset, too many tabs); note it so it shows up in the logs
		canvas.addEventListener('webglcontextlost', () => report('webgl', 'context lost'));

		const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
		tuning = new URLSearchParams(location.search).has('tune');
		if (reduced) heart.on = false;
		else buildIcons();

		let vol: Volume;
		let raf = 0;
		let gone = false;
		let ro: ResizeObserver | undefined;

		type Prog = { p: WebGLProgram; u: (n: string) => WebGLUniformLocation | null };
		let main: Prog, mask: Prog, blur: Prog, comp: Prog, wakeP: Prog;
		let buf: WebGLBuffer | null = null;
		let volTex: WebGLTexture | null = null;
		let nameTex: WebGLTexture | null = null;
		// 0,1: low-res mask, blurred A -> B -> A for the lens
		// 2,3: brain-res outline, lightly blurred for the gap so it hugs the dips
		const field: { tex: WebGLTexture; fbo: WebGLFramebuffer }[] = [];
		// brain renders at low res into its own target, the name stays full res
		let brainT: { tex: WebGLTexture; fbo: WebGLFramebuffer } | null = null;
		let brainW = 1;
		let brainH = 1;
		let dpr = 1;
		let dot = 2; // css px per dither dot, set on resize from BRAIN_DOTS
		let cell = 10; // css px per trail glyph, set on resize from GLYPH_COLS
		let maskW = 1;
		let maskH = 1;
		let maskKey = '';
		const nameCanvas = document.createElement('canvas');
		const glyphCanvas = document.createElement('canvas');
		let glyphTex: WebGLTexture | null = null;
		// wake ping-pongs between two buffers; wakeCur is the latest
		const wake: { tex: WebGLTexture; fbo: WebGLFramebuffer }[] = [];
		let wakeCur = 0;
		let wakeW = 1;
		let wakeH = 1;
		let lastFrame = 0;
		let brainKey = '';
		// the resting cursor's force field, eased in and out
		let force = 0;
		// which theme the brain buffer was last drawn in
		let bufDark = 0;
		// plane morph: the normal last drawn, and the switch in progress
		let drawnMode: Mode | null = null;
		let drawnN: [number, number, number] | null = null;
		// w: for a side flip, the direction the normal bows through so it swings instead of shrinking through zero
		let morph: {
			from: [number, number, number];
			t0: number;
			ms: number;
			w: number[] | null;
		} | null = null;
		// the unmorphed cut normal last frame, to notice when turning flips it to the other side
		let sideN: [number, number, number] | null = null;
		const dot3 = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
		// cut settle and gap flinch, driven by how fast the cut is moving
		let lastK = -1;
		let lastKAt = 0;
		let cutSpeed = 0; // k per ms, smoothed
		let scatter = 0; // how scattered the cut face is, 0..1, held and faded on its own clock
		let scatterAt = 0;
		let cutMoving = false;
		let flinchAt = -1e9;
		// letters leaning toward the cursor
		let lean = 0;
		// adaptive quality: watch frame times while animating, step down if the device struggles
		let quality = 0;
		let slowFrames = 0;
		let fastFrames = 0;
		let lastQualityChange = 0;
		function watchFrame(dt: number, now: number) {
			if (dt > 26) slowFrames++;
			else slowFrames = Math.max(0, slowFrames - 1);
			if (dt < 18) fastFrames++;
			else fastFrames = 0;
			if (now - lastQualityChange < 3000) return;
			if (slowFrames > 20 && quality < QUALITY.length - 1) setQuality(quality + 1, now);
			else if (fastFrames > 400 && quality > 0) setQuality(quality - 1, now);
		}
		function setQuality(q: number, now: number) {
			quality = q;
			slowFrames = fastFrames = 0;
			lastQualityChange = now;
			brainKey = maskKey = '';
			resize();
		}
		// boot timing: when the preview went up, and when the full scan landed
		let bootT0 = 0;
		let fullAt = 0;
		let booting = true;
		function bootNow(now: number): [number, number] {
			if (!booting) return [1, 0];
			const typed = reduced ? 1 : clamp((now - bootT0) / BOOT_TYPE_MS, 0, 1);
			let ascii = 1;
			if (fullAt) {
				const start = Math.max(fullAt, bootT0 + BOOT_TYPE_MS + BOOT_HOLD_MS);
				ascii = reduced ? 0 : 1 - clamp((now - start) / BOOT_REVEAL_MS, 0, 1);
			}
			if (ascii <= 0 && nameIn(now) >= 1) {
				booting = false;
				// first heartbeat a beat after the dither settles, never mid-boot
				holdBeats(now + 450);
			}
			return [typed, ascii];
		}
		function nameIn(now: number) {
			if (reduced) return 1;
			const t = clamp((now - bootT0) / NAME_IN_MS, 0, 1);
			return 1 - (1 - t) ** 3;
		}
		let tissue = new Float32Array(0);

		const hex = (s: string) => {
			let h = s.trim().replace('#', '');
			if (h.length === 3) h = [...h].map((c) => c + c).join('');
			return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
		};
		const cssVar = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n);

		function compile(type: number, src: string) {
			const s = gl!.createShader(type)!;
			gl!.shaderSource(s, src);
			gl!.compileShader(s);
			if (!gl!.getShaderParameter(s, gl!.COMPILE_STATUS))
				throw new Error(gl!.getShaderInfoLog(s) ?? '');
			return s;
		}

		function program(fs: string): Prog {
			const p = gl!.createProgram()!;
			const v = compile(gl!.VERTEX_SHADER, vertex);
			const f = compile(gl!.FRAGMENT_SHADER, fs);
			gl!.attachShader(p, v);
			gl!.attachShader(p, f);
			gl!.bindAttribLocation(p, 0, 'a');
			gl!.linkProgram(p);
			if (!gl!.getProgramParameter(p, gl!.LINK_STATUS))
				throw new Error(gl!.getProgramInfoLog(p) ?? '');
			gl!.deleteShader(v);
			gl!.deleteShader(f);
			const cache: Record<string, WebGLUniformLocation | null> = {};
			return { p, u: (n) => (n in cache ? cache[n] : (cache[n] = gl!.getUniformLocation(p, n))) };
		}

		function tex2d(filter: number) {
			const t = gl!.createTexture()!;
			gl!.bindTexture(gl!.TEXTURE_2D, t);
			gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MIN_FILTER, filter);
			gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_MAG_FILTER, filter);
			gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_S, gl!.CLAMP_TO_EDGE);
			gl!.texParameteri(gl!.TEXTURE_2D, gl!.TEXTURE_WRAP_T, gl!.CLAMP_TO_EDGE);
			return t;
		}

		function setup() {
			main = program(fragment);
			mask = program(maskFragment);
			blur = program(blurFragment);
			comp = program(compositeFragment);
			wakeP = program(wakeFragment);

			// one big triangle covers the screen
			buf = gl!.createBuffer();
			gl!.bindBuffer(gl!.ARRAY_BUFFER, buf);
			gl!.bufferData(gl!.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl!.STATIC_DRAW);
			gl!.enableVertexAttribArray(0);
			gl!.vertexAttribPointer(0, 2, gl!.FLOAT, false, 0, 0);

			// units: 0 volume, 1 blurred mask, 2 name, 3 scratch for the blur passes, 4 brain
			gl!.pixelStorei(gl!.UNPACK_ALIGNMENT, 1);
			volTex = gl!.createTexture();
			gl!.activeTexture(gl!.TEXTURE0);
			gl!.bindTexture(gl!.TEXTURE_3D, volTex);
			for (const p of [gl!.TEXTURE_MIN_FILTER, gl!.TEXTURE_MAG_FILTER])
				gl!.texParameteri(gl!.TEXTURE_3D, p, gl!.LINEAR);
			for (const p of [gl!.TEXTURE_WRAP_S, gl!.TEXTURE_WRAP_T, gl!.TEXTURE_WRAP_R])
				gl!.texParameteri(gl!.TEXTURE_3D, p, gl!.CLAMP_TO_EDGE);

			for (let i = 0; i < 4; i++) {
				gl!.activeTexture(gl!.TEXTURE3);
				const tex = tex2d(gl!.LINEAR);
				const fbo = gl!.createFramebuffer()!;
				field.push({ tex, fbo });
			}
			gl!.activeTexture(gl!.TEXTURE2);
			nameTex = tex2d(gl!.LINEAR);
			gl!.activeTexture(gl!.TEXTURE4);
			brainT = { tex: tex2d(gl!.NEAREST), fbo: gl!.createFramebuffer()! };
			// units: 6 wake, 7 glyph sheet
			gl!.activeTexture(gl!.TEXTURE6);
			for (let i = 0; i < 2; i++)
				wake.push({ tex: tex2d(gl!.LINEAR), fbo: gl!.createFramebuffer()! });
			gl!.activeTexture(gl!.TEXTURE7);
			glyphTex = tex2d(gl!.LINEAR);

			for (const pr of [main, mask]) {
				gl!.useProgram(pr.p);
				gl!.uniform1i(pr.u('uVol'), 0);
			}
			gl!.useProgram(main.p);
			gl!.useProgram(comp.p);
			gl!.uniform1i(comp.u('uField'), 1);
			gl!.uniform1i(comp.u('uName'), 2);
			gl!.uniform1i(comp.u('uBrain'), 4);
			gl!.uniform1i(comp.u('uGapField'), 5);
			gl!.uniform1f(comp.u('uGapLevel'), GAP_LEVEL);
			gl!.uniform1f(comp.u('uNameOpacity'), NAME_OPACITY);
			gl!.uniform1f(comp.u('uFringe'), FRINGE);
			gl!.uniform1i(comp.u('uWake'), 6);
			gl!.uniform1i(comp.u('uGlyphs'), 7);
			gl!.uniform1f(comp.u('uPull'), WAKE_PULL);
			gl!.uniform1f(comp.u('uGlyphN'), GLYPHS.length);
			gl!.useProgram(wakeP.p);
			gl!.uniform1i(wakeP.u('uPrev'), 3);
			gl!.uniform1f(wakeP.u('uReach'), WAKE_REACH);
			gl!.uniform1f(wakeP.u('uDiv'), WAKE_DIV);
			gl!.useProgram(blur.p);
			gl!.uniform1i(blur.u('uSrc'), 3);
		}

		// the name block: fixed aspect, as big as fits inside the border, centered
		function nameBlock(w: number, h: number) {
			const m = Math.min(w, h) * NAME_MARGIN;
			// follows the screen's shape between the two limits
			const aspect = clamp((w / h) * 1.1, NAME_ASPECT_TALL, NAME_ASPECT);
			const bw = Math.min(w - 2 * m, (h - 2 * m) * aspect);
			const bh = bw / aspect;
			return { x: (w - bw) / 2, y: (h - bh) / 2, w: bw, h: bh };
		}

		// a small ascii brain in the console, drawn from the scan itself (side view, tissue summed through)
		function hello(v: Volume) {
			const [X, Y, Z] = v.dims;
			const ramp = ' .:-=+*#%@';
			const rows: string[] = [];
			for (let z = Z - 1; z >= 0; z -= 2) {
				let row = '';
				for (let y = 0; y < Y; y++) {
					let n = 0;
					for (let x = 0; x < X; x++) if (v.data[(x + X * (y + Y * z)) * 2 + 1] > 127) n++;
					row += ramp[Math.min(ramp.length - 1, Math.round((n / X) * 1.35 * (ramp.length - 1)))];
				}
				if (row.trim()) rows.push(row.replace(/\s+$/, ''));
			}
			console.log(
				'%c' +
					rows.join('\n') +
					'\n\nhi, you found the console.\nthis brain is ray-marched and dithered live on your gpu.\n- william',
				'font-family: ui-monospace, monospace; line-height: 1.15'
			);
		}

		// put a volume on the gpu: the preview first, then the full scan in its place
		function useVolume(v: Volume) {
			vol = v;
			gl!.activeTexture(gl!.TEXTURE0);
			gl!.bindTexture(gl!.TEXTURE_3D, volTex);
			const [X, Y, Z] = v.dims;
			gl!.texImage3D(gl!.TEXTURE_3D, 0, gl!.RG8, X, Y, Z, 0, gl!.RG, gl!.UNSIGNED_BYTE, v.data);
			for (const pr of [main, mask]) {
				gl!.useProgram(pr.p);
				gl!.uniform3fv(pr.u('uH'), v.half);
				gl!.uniform3fv(pr.u('uDims'), v.dims);
			}
			tissue = tissuePoints(v);
			maskKey = '';
			brainKey = '';
			dirty = true;
		}

		// the name, drawn once per size into a 2d canvas and uploaded as a texture.
		// each word is stretched to fill its half of the stage edge to edge
		function drawName() {
			const w = canvas.width;
			const h = canvas.height;
			nameCanvas.width = w;
			nameCanvas.height = h;
			const c = nameCanvas.getContext('2d')!;
			c.clearRect(0, 0, w, h);
			c.fillStyle = '#fff';
			c.textAlign = 'left';
			c.textBaseline = 'alphabetic';
			c.font = `${NAME_WEIGHT} 200px ${FONT}`;
			c.letterSpacing = `${NAME_TRACKING * 200}px`;
			const b = nameBlock(w, h);
			const gap = b.h * NAME_LINE_GAP;
			const rowH = (b.h - gap) / 2;
			NAME_LINES.forEach((word, i) => {
				const m = c.measureText(word);
				const L = m.actualBoundingBoxLeft;
				const A = m.actualBoundingBoxAscent;
				const sx = b.w / (L + m.actualBoundingBoxRight);
				const sy = rowH / (A + m.actualBoundingBoxDescent);
				const top = b.y + i * (rowH + gap);
				c.setTransform(sx, 0, 0, sy, b.x + L * sx, top + A * sy);
				c.fillText(word, 0, 0);
			});
			c.setTransform(1, 0, 0, 1, 0, 0);
			gl!.activeTexture(gl!.TEXTURE2);
			gl!.bindTexture(gl!.TEXTURE_2D, nameTex);
			gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, nameCanvas);
			dirty = true;
		}

		// one row of glyph cells at device res, sampled by the wake
		function drawGlyphs() {
			const px = Math.round(cell * dpr);
			glyphCanvas.width = px * GLYPHS.length;
			glyphCanvas.height = px;
			const c = glyphCanvas.getContext('2d')!;
			c.clearRect(0, 0, glyphCanvas.width, px);
			c.fillStyle = '#fff';
			c.textAlign = 'center';
			c.textBaseline = 'middle';
			c.font = `700 ${px}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
			[...GLYPHS].forEach((g, i) => c.fillText(g, (i + 0.5) * px, px * 0.55));
			gl!.activeTexture(gl!.TEXTURE7);
			gl!.bindTexture(gl!.TEXTURE_2D, glyphTex);
			gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, glyphCanvas);
		}

		// fade the wake and stamp the cursor's path since last frame
		// the brush chasing the cursor on a spring, and the dent it makes landing on the brain
		const brush = {
			p: null as P2 | null,
			v: [0, 0] as P2,
			last: [0, 0] as P2,
			inside: false
		};
		let impact: { x: number; y: number; t0: number; s: number } | null = null;

		function stepBrush(dt: number) {
			const w = 2 * Math.PI * BRUSH_HZ * 0.001; // per ms
			const K = w * w;
			const D = 2 * BRUSH_DAMP * w;
			if (hover.b) {
				if (!brush.p) {
					brush.p = [...hover.b];
					brush.v = [0, 0];
					brush.last = [...hover.b];
				}
				// small steps keep the spring stable on slow frames
				const n = Math.max(1, Math.ceil(dt / 8));
				const h = dt / n;
				for (let i = 0; i < n; i++)
					for (const j of [0, 1]) {
						brush.v[j] += (K * (hover.b[j] - brush.p[j]) - D * brush.v[j]) * h;
						brush.p[j] += brush.v[j] * h;
					}
			} else if (brush.p) {
				// cursor left: coast to a stop
				const f = Math.exp(-dt / 120);
				brush.v = [brush.v[0] * f, brush.v[1] * f];
				brush.p = [brush.p[0] + brush.v[0] * dt, brush.p[1] + brush.v[1] * dt];
				if (Math.hypot(...brush.v) < 0.005) brush.p = null;
			}
		}

		// fade the wake and stamp the brush's path since last frame
		function updateWake(now: number) {
			const dt = Math.min(64, now - (lastFrame || now));
			stepBrush(dt);
			const prev = wake[wakeCur];
			wakeCur = 1 - wakeCur;
			const next = wake[wakeCur];
			gl!.activeTexture(gl!.TEXTURE6);
			gl!.bindTexture(gl!.TEXTURE_2D, null);
			gl!.activeTexture(gl!.TEXTURE3);
			gl!.bindTexture(gl!.TEXTURE_2D, prev.tex);
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, next.fbo);
			gl!.viewport(0, 0, wakeW, wakeH);
			gl!.useProgram(wakeP.p);
			gl!.uniform1f(wakeP.u('uDecay'), Math.exp(-dt / (WAKE_TRAIL_MS / 3)));
			const p = brush.p;
			const moved = p && Math.hypot(p[0] - brush.last[0], p[1] - brush.last[1]) > 0.3;
			gl!.uniform1f(wakeP.u('uOn'), moved ? 1 : 0);
			if (p && moved) {
				const sp = Math.hypot(...brush.v);
				const dir = Math.min(1, sp / 0.8) / (sp || 1);
				gl!.uniform2f(wakeP.u('uA'), brush.last[0], brush.last[1]);
				gl!.uniform2f(wakeP.u('uB'), p[0], p[1]);
				gl!.uniform2f(wakeP.u('uVel'), brush.v[0] * dir, brush.v[1] * dir);
				brush.last = [p[0], p[1]];
				hover.until = now + WAKE_TRAIL_MS * 1.3;
				// landing on the brain from outside leaves a dent, harder the faster you come in
				const r = canvas.getBoundingClientRect();
				const on = !!pickAt?.(r.left + p[0], r.top + r.height - p[1]);
				if (on && !brush.inside && !reduced)
					impact = { x: p[0], y: p[1], t0: now, s: clamp(0.35 + sp * 0.9, 0.35, 1.3) };
				brush.inside = on;
			}
			gl!.drawArrays(gl!.TRIANGLES, 0, 3);
			gl!.bindTexture(gl!.TEXTURE_2D, null);
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, null);
		}

		// size the brain to the name block, so the words always frame it
		const viewScale = () => brainH / (2 * BRAIN_FILL * nameBlock(brainW, brainH).w);

		// warp distances are tuned for a ~700px stage, shrink them on phones
		const lensScale = () => clamp((nameBlock(brainW, brainH).h * dot) / 600, 0.45, 1.3);

		// canvas at device res for a smooth name; brain buffer at one texel per dither dot
		function resize() {
			const r = stage.getBoundingClientRect();
			dpr = Math.min(devicePixelRatio || 1, MAX_DPR, QUALITY[quality].dpr);
			canvas.width = Math.max(2, Math.round(r.width * dpr));
			canvas.height = Math.max(2, Math.round(r.height * dpr));
			// whole device pixels per dot keeps every dot the same size
			const cb = nameBlock(r.width, r.height);
			// rounded down, so raising BRAIN_DOTS always gets finer
			dot = Math.max(2, Math.floor((cb.w * dpr) / BRAIN_DOTS)) / dpr;
			cell = Math.max(4, Math.round((cb.w * dpr) / GLYPH_COLS)) / dpr;
			brainW = Math.max(2, Math.round(r.width / dot));
			brainH = Math.max(2, Math.round(r.height / dot));
			const nb = nameBlock(brainW, brainH);
			block = { x: nb.x * dot, y: nb.y * dot, w: nb.w * dot, h: nb.h * dot };
			maskW = Math.max(1, Math.round(brainW / MASK_DIV));
			maskH = Math.max(1, Math.round(brainH / MASK_DIV));
			gl!.activeTexture(gl!.TEXTURE4);
			gl!.bindTexture(gl!.TEXTURE_2D, brainT!.tex);
			gl!.texImage2D(
				gl!.TEXTURE_2D,
				0,
				gl!.RGBA8,
				brainW,
				brainH,
				0,
				gl!.RGBA,
				gl!.UNSIGNED_BYTE,
				null
			);
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, brainT!.fbo);
			gl!.framebufferTexture2D(
				gl!.FRAMEBUFFER,
				gl!.COLOR_ATTACHMENT0,
				gl!.TEXTURE_2D,
				brainT!.tex,
				0
			);
			gl!.activeTexture(gl!.TEXTURE3);
			for (const [i, f] of field.entries()) {
				gl!.bindTexture(gl!.TEXTURE_2D, f.tex);
				gl!.texImage2D(
					gl!.TEXTURE_2D,
					0,
					gl!.R8,
					i < 2 ? maskW : brainW,
					i < 2 ? maskH : brainH,
					0,
					gl!.RED,
					gl!.UNSIGNED_BYTE,
					null
				);
				gl!.bindFramebuffer(gl!.FRAMEBUFFER, f.fbo);
				gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, f.tex, 0);
			}
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, null);
			// wake buffers start empty at the new size
			wakeW = Math.max(1, Math.round(r.width / WAKE_DIV));
			wakeH = Math.max(1, Math.round(r.height / WAKE_DIV));
			gl!.activeTexture(gl!.TEXTURE6);
			for (const f of wake) {
				gl!.bindTexture(gl!.TEXTURE_2D, f.tex);
				gl!.texImage2D(
					gl!.TEXTURE_2D,
					0,
					gl!.RGBA8,
					wakeW,
					wakeH,
					0,
					gl!.RGBA,
					gl!.UNSIGNED_BYTE,
					null
				);
				gl!.bindFramebuffer(gl!.FRAMEBUFFER, f.fbo);
				gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, f.tex, 0);
			}
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, null);
			maskKey = '';
			brainKey = '';
			gl!.useProgram(comp.p);
			gl!.uniform1f(comp.u('uCell'), cell);
			drawGlyphs();
			drawName();
		}

		function setView(
			pr: Prog,
			cam: ReturnType<typeof camera>,
			pl: ReturnType<typeof cutPlane>,
			w: number,
			h: number
		) {
			gl!.useProgram(pr.p);
			gl!.uniform3fv(pr.u('uR'), cam.r);
			gl!.uniform3fv(pr.u('uU'), cam.u);
			gl!.uniform3fv(pr.u('uF'), cam.f);
			gl!.uniform2f(pr.u('uRes'), w, h);
			gl!.uniform1f(pr.u('uScale'), viewScale());
			gl!.uniform4f(pr.u('uPl'), pl.n[0], pl.n[1], pl.n[2], pl.d);
			gl!.uniform1f(pr.u('uStep'), QUALITY[quality].step);
			gl!.uniform1f(pr.u('uSquash'), over * SQUASH);
		}

		// separable blur of src into dst via tmp; chan picks which channel of src to read
		function blur2(
			src: WebGLTexture,
			tmp: (typeof field)[number],
			dst: (typeof field)[number],
			w: number,
			h: number,
			sigma: number,
			chan: [number, number, number, number]
		) {
			gl!.viewport(0, 0, w, h);
			gl!.useProgram(blur.p);
			gl!.uniform1f(blur.u('uSigma'), sigma);
			gl!.activeTexture(gl!.TEXTURE3);
			gl!.bindTexture(gl!.TEXTURE_2D, src);
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, tmp.fbo);
			gl!.uniform4fv(blur.u('uChan'), chan);
			gl!.uniform2f(blur.u('uStep'), 1 / w, 0);
			gl!.drawArrays(gl!.TRIANGLES, 0, 3);
			gl!.bindTexture(gl!.TEXTURE_2D, tmp.tex);
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, dst.fbo);
			gl!.uniform4fv(blur.u('uChan'), [1, 0, 0, 0]);
			gl!.uniform2f(blur.u('uStep'), 0, 1 / h);
			gl!.drawArrays(gl!.TRIANGLES, 0, 3);
			gl!.bindTexture(gl!.TEXTURE_2D, null);
		}

		// lens field and gap outline, only when the silhouette can have changed
		function updateField(cam: ReturnType<typeof camera>, pl: ReturnType<typeof cutPlane>) {
			const key = [yaw, pitch, ...pl.n, pl.d, brainW, brainH, over.toFixed(4)].join();
			if (key === maskKey) return;
			maskKey = key;
			// nothing below may sample a texture it's also drawing into
			for (const unit of [1, 5]) {
				gl!.activeTexture(gl!.TEXTURE0 + unit);
				gl!.bindTexture(gl!.TEXTURE_2D, null);
			}

			gl!.viewport(0, 0, maskW, maskH);
			setView(mask, cam, pl, maskW, maskH);
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, field[0].fbo);
			gl!.drawArrays(gl!.TRIANGLES, 0, 3);
			// sigma in mask pixels: css -> brain (/dot) -> mask (/MASK_DIV)
			const sigma = Math.max(0.5, (LENS_RADIUS * lensScale()) / dot / MASK_DIV);
			blur2(field[0].tex, field[1], field[0], maskW, maskH, sigma, [1, 0, 0, 0]);

			// the brain target's alpha is the exact outline; blur it just enough to make a smooth band
			blur2(
				brainT!.tex,
				field[2],
				field[3],
				brainW,
				brainH,
				GAP_PX / GAP_SIGMAS / dot,
				[0, 0, 0, 1]
			);
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, null);
		}

		function draw(beat: number, now: number) {
			const cam = camera(yaw, pitch);
			// the cut breathes half a slice deeper on each heartbeat
			const breath =
				!booting && !reduced && k > 0.01 && k < 0.99 ? BREATH_K * beatEnvelope(now) : 0;
			const kd = clamp(k + breath, 0, 1);
			let pl = cutPlane(mode, cam, vol.half, kd);
			// a plane switch rotates the normal over from the old plane
			if (mode !== drawnMode) {
				if (drawnN && drawnMode && !reduced) morph = { from: drawnN, t0: now, ms: MORPH_MS, w: null };
				drawnMode = mode;
			} else if (sideN && drawnN && !reduced && dot3(pl.n, sideN) < 0) {
				// turned far enough that the cut swaps sides: swing it around through the camera instead of popping
				const c = cam.c;
				const cf = dot3(c, drawnN);
				let w = [c[0] - cf * drawnN[0], c[1] - cf * drawnN[1], c[2] - cf * drawnN[2]];
				if (Math.hypot(...w) < 0.2) w = [...cam.u];
				const wl = Math.hypot(...w);
				morph = {
					from: drawnN,
					t0: now,
					ms: FLIP_MS,
					w: dot3(drawnN, pl.n) < -0.5 ? [w[0] / wl, w[1] / wl, w[2] / wl] : null
				};
			}
			sideN = [pl.n[0], pl.n[1], pl.n[2]];
			let morphT = 0;
			if (morph) {
				const t = clamp((now - morph.t0) / morph.ms, 0, 1);
				morphT = t;
				const e = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
				const bow = morph.w ? Math.sin(Math.PI * e) : 0;
				const m = [0, 1, 2].map(
					(i) => morph!.from[i] + (pl.n[i] - morph!.from[i]) * e + (morph!.w?.[i] ?? 0) * bow
				);
				const len = Math.hypot(...m) || 1;
				if (t < 1) pl = planeFromNormal([m[0] / len, m[1] / len, m[2] / len], vol.half, kd);
				else morph = null;
			}
			drawnN = [pl.n[0], pl.n[1], pl.n[2]];
			// slicing: remember when k last moved
			const frameMs = Math.min(100, Math.max(1, now - lastKAt));
			let inst = lastK < 0 ? 0 : Math.abs(k - lastK) / Math.max(1, now - lastKAt);
			// a plane morph counts as the cut moving too, strongest mid-turn, so the face scatters as it rotates
			if (morph) inst = Math.max(inst, SCATTER_SPEED * Math.sin(Math.PI * morphT));
			lastK = k;
			lastKAt = now;
			// picks up speed quickly, lets go a touch slower so the dots take a beat to settle
			cutSpeed += (inst - cutSpeed) * (inst > cutSpeed ? 0.3 : SETTLE_RELEASE);
			if (cutSpeed < 1e-6) cutSpeed = 0;
			if (cutSpeed > SCATTER_SPEED * 0.15) cutMoving = true;
			else if (cutMoving && cutSpeed < SCATTER_SPEED * 0.03) {
				cutMoving = false;
				if (!reduced) flinchAt = now;
			}
			// the dots scatter with the cut's speed, hang on a moment once it slows, then fall into place
			const want = clamp(cutSpeed / SCATTER_SPEED, 0, 1);
			if (want >= scatter) {
				scatter = want;
				scatterAt = now;
			} else if (now - scatterAt > SCATTER_HOLD_MS)
				scatter = Math.max(want, scatter - frameMs / SCATTER_FADE_MS);
			if (scatter < 1e-3) scatter = 0;
			const settle = reduced ? 1 : 1 - scatter;
			// a fresh scatter for each scan slice the cut crosses (and through a plane morph)
			const axisN = vol.dims[mode === 'sag' ? 0 : mode === 'cor' ? 1 : 2];
			const seed = (Math.floor(k * axisN) + Math.floor(morphT * 40) * 1000) % 65536;
			const ft = (now - flinchAt) / FLINCH_MS;
			const flinch = ft >= 0 && ft < 1 ? Math.sin(Math.PI * Math.min(1, ft * 2.2)) * (1 - ft) : 0;
			const probePh = probe ? (now - probe.t0) / PROBE_MS : -1;
			if (probePh > 1) probe = null;
			const ink = hex(cssVar('--ink'));
			const paper = hex(cssVar('--paper'));

			// brain, dithered, into its low-res target. skipped when only the wake moved
			const dark = theme.current === 'dark' ? 1 : 0;
			const fieldKey = force > 0.001 && hover.b ? [force.toFixed(3), ...hover.b] : 0;
			const bk = [
				yaw,
				pitch,
				kd,
				over.toFixed(4),
				...pl.n,
				brainW,
				brainH,
				beat,
				dark,
				probePh,
				seed,
				fieldKey,
				settle
			].join();
			if (bk !== brainKey) {
				brainKey = bk;
				gl!.activeTexture(gl!.TEXTURE4);
				gl!.bindTexture(gl!.TEXTURE_2D, null);
				gl!.bindFramebuffer(gl!.FRAMEBUFFER, brainT!.fbo);
				gl!.viewport(0, 0, brainW, brainH);
				setView(main, cam, pl, brainW, brainH);
				gl!.uniform1f(main.u('uBeat'), beat);
				gl!.uniform1f(main.u('uDark'), dark);
				gl!.uniform1f(main.u('uSettle'), settle);
				// the scatter only reshuffles as the cut moves, so a slowing cut calms instead of flickering
				gl!.uniform1f(main.u('uSeed'), seed);
				bufDark = dark;
				if (hover.b && force > 0.001)
					gl!.uniform4f(
						main.u('uCursor'),
						hover.b[0] / dot,
						hover.b[1] / dot,
						force,
						FIELD_RADIUS / dot
					);
				else gl!.uniform4f(main.u('uCursor'), 0, 0, 0, 1);
				gl!.uniform3fv(main.u('uPulseFrom'), [0, 0, 0]);
				gl!.uniform1f(main.u('uPulseCut'), k > 0.02 && k < 0.98 ? 1 : 0);
				if (probe && probePh <= 1) gl!.uniform4f(main.u('uProbe'), ...probe.p, probePh);
				else gl!.uniform4f(main.u('uProbe'), 0, 0, 0, -1);
				gl!.drawArrays(gl!.TRIANGLES, 0, 3);
				// the lens ignores the breathing nudge, no need to rebuild it every beat
				updateField(cam, breath ? planeFromNormal(pl.n, vol.half, k) : pl);
			}

			const wakeLive = now < hover.until || !!brush.p;
			if (wakeLive) updateWake(now);
			lastFrame = now;

			// composite at full res: brain dots on top, lensed name behind
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, null);
			gl!.viewport(0, 0, canvas.width, canvas.height);
			gl!.activeTexture(gl!.TEXTURE1);
			gl!.bindTexture(gl!.TEXTURE_2D, field[0].tex);
			gl!.activeTexture(gl!.TEXTURE5);
			gl!.bindTexture(gl!.TEXTURE_2D, field[3].tex);
			gl!.activeTexture(gl!.TEXTURE4);
			gl!.bindTexture(gl!.TEXTURE_2D, brainT!.tex);
			gl!.activeTexture(gl!.TEXTURE6);
			gl!.bindTexture(gl!.TEXTURE_2D, wake[wakeCur].tex);
			gl!.activeTexture(gl!.TEXTURE7);
			gl!.bindTexture(gl!.TEXTURE_2D, glyphTex);
			gl!.useProgram(comp.p);
			gl!.uniform1f(comp.u('uDpr'), dpr);
			// the heartbeat wave, carried into the letters with the same geometry as on the brain
			gl!.uniform3fv(comp.u('uCR'), cam.r);
			gl!.uniform3fv(comp.u('uCU'), cam.u);
			gl!.uniform1f(comp.u('uCScale'), viewScale());
			gl!.uniform4f(comp.u('uCPl'), pl.n[0], pl.n[1], pl.n[2], pl.d);
			gl!.uniform1f(comp.u('uRipple'), reduced ? 0 : tune.nudge * lensScale());
			gl!.uniform2f(comp.u('uWave'), booting ? -1 : beat, k > 0.02 && k < 0.98 ? 1 : 0);
			gl!.uniform2f(comp.u('uBrainRes'), brainW, brainH);
			gl!.uniform3f(comp.u('uSpin'), spin.x, spin.y, reduced ? 0 : spin.a);
			// theme flood: new palette inside the front, old outside
			if (flood) {
				const ft = clamp((now - flood.t0) / FLOOD_MS, 0, 1);
				const fe = ft < 0.5 ? 2 * ft * ft : 1 - (-2 * ft + 2) ** 2 / 2;
				const np = PALETTE[flood.newDark ? 'dark' : 'light'];
				gl!.uniform3fv(comp.u('uInk'), hex(np.ink));
				gl!.uniform3fv(comp.u('uPaper'), hex(np.paper));
				gl!.uniform3fv(comp.u('uInkOld'), hex(flood.inkOld));
				gl!.uniform3fv(comp.u('uPaperOld'), hex(flood.paperOld));
				gl!.uniform2f(comp.u('uFlood'), fe * 1.4 - 0.05, 1);
				gl!.uniform1f(comp.u('uNewDark'), flood.newDark ? 1 : 0);
				gl!.uniform1f(comp.u('uOldDark'), flood.oldDark ? 1 : 0);
				// the page itself flips when the wave is about halfway out, around when it reaches the bottom row
				if (!flood.flipped && ft > 0.55) {
					flood.flipped = true;
					toggleTheme();
				}
				if (ft >= 1) flood = null;
			} else {
				gl!.uniform2f(comp.u('uFlood'), 0, 0);
				gl!.uniform1f(comp.u('uNewDark'), bufDark);
				gl!.uniform1f(comp.u('uOldDark'), bufDark);
			}
			gl!.uniform1f(comp.u('uBufDark'), bufDark);
			gl!.uniform2f(comp.u('uBoot'), ...bootNow(now));
			gl!.uniform1f(comp.u('uNameIn'), booting ? nameIn(now) : 1);
			gl!.uniform1f(comp.u('uGapLevel'), GAP_LEVEL * (1 - FLINCH * flinch));
			if (hover.b && lean > 0.001) gl!.uniform3f(comp.u('uMouse'), hover.b[0], hover.b[1], lean);
			else gl!.uniform3f(comp.u('uMouse'), 0, 0, 0);
			const iph = impact ? (now - impact.t0) / IMPACT_MS : -1;
			if (impact && iph <= 1) gl!.uniform4f(comp.u('uImpact'), impact.x, impact.y, iph, impact.s);
			else {
				impact = null;
				gl!.uniform4f(comp.u('uImpact'), 0, 0, -1, 0);
			}
			gl!.uniform1f(comp.u('uNameWake'), NAME_WAKE * dpr);
			// less brain left, less bend
			const mass = LENS_MIN_MASS + (1 - LENS_MIN_MASS) * keptFraction(tissue, pl);
			gl!.uniform1f(comp.u('uLens'), LENS_STRENGTH * mass * lensScale() * dpr);
			gl!.uniform2f(comp.u('uSqueeze'), SQUEEZE * LENS_STRENGTH * mass * lensScale() * dpr, SQUEEZE_REACH * lensScale() * dpr);
			gl!.uniform1f(comp.u('uLensSigma'), LENS_RADIUS * lensScale() * dpr);
			gl!.uniform2f(comp.u('uRes'), canvas.width, canvas.height);
			if (!flood) {
				gl!.uniform3fv(comp.u('uInk'), ink);
				gl!.uniform3fv(comp.u('uPaper'), paper);
			}
			gl!.drawArrays(gl!.TRIANGLES, 0, 3);

			if (touched && fullAt) {
				const h = hashFor(cutPlane(mode, cam, vol.half, k));
				if (h !== lastHash && h !== pendingHash) {
					pendingHash = h;
					hashAt = now + HASH_DELAY_MS;
				}
			}
		}

		// slice link: #sag-36@155,18 is mode, slice number, then yaw,pitch
		let lastHash = '';
		let pendingHash: string | null = null;
		let hashAt = 0;
		const axisOf = (m: Mode) => (m === 'sag' ? 0 : m === 'cor' ? 1 : 2);

		function hashFor(pl: ReturnType<typeof cutPlane>) {
			const i = axisOf(mode);
			const tx = (pl.n[i] * pl.d) / (2 * vol.half[i]) + 0.5;
			const pos = clamp(Math.round(tx * vol.dims[i]), 0, vol.dims[i]);
			// the angle only counts once you've turned it yourself; the idle drift would never settle
			if (!rotated) return `#${mode}-${pos}`;
			const y = Math.round(((baseYaw % 360) + 360) % 360);
			return `#${mode}-${pos}@${y},${Math.round(basePitch)}`;
		}

		function applyHash(h: string) {
			const m = /^#(sag|cor|axi)-(\d+)(?:@(-?\d+),(-?\d+))?$/.exec(h);
			if (!m) return false;
			mode = m[1] as Mode;
			if (m[3] !== undefined) {
				baseYaw = yaw = +m[3];
				basePitch = pitch = clamp(+m[4], -80, 80);
				offYaw = offPitch = 0;
				rotated = true;
			}
			const pos = +m[2];
			// slice number back to k: the cut peels from whichever side the camera is on
			const i = axisOf(mode);
			const s = camera(yaw, pitch).c[i] >= 0 ? 1 : -1;
			k = clamp((1 - s * ((2 * pos) / vol.dims[i] - 1)) / 2, 0, 1);
			kVel = 0;
			touched = true;
			dirty = true;
			return true;
		}

		// returning visitors land on the plane, depth and angle they left
		function saveView() {
			try {
				localStorage.setItem(
					'brain-view',
					JSON.stringify({ mode, k, yaw: baseYaw, pitch: basePitch, rotated })
				);
			} catch {
				// private mode, fine
			}
		}
		function restoreView() {
			try {
				const v = JSON.parse(localStorage.getItem('brain-view') ?? 'null');
				if (!v || !['sag', 'cor', 'axi'].includes(v.mode)) return;
				mode = v.mode;
				k = clamp(+v.k || 0, 0, 1);
				if (v.rotated) {
					baseYaw = yaw = +v.yaw || 155;
					basePitch = pitch = clamp(+v.pitch || 18, -80, 80);
					rotated = true;
				}
			} catch {
				// bad or missing, start fresh
			}
		}

		function onHashChange() {
			if (location.hash !== lastHash && applyHash(location.hash)) lastHash = location.hash;
		}

		const t0 = performance.now();
		let lastBeat = -1;
		let lastLoop = t0;
		let lastDraw = 0;
		// idle sway phase, advanced in heartbeats so it moves in step with the pulse
		let swayPhase = 0;
		function loop(now: number) {
			const dt = Math.min(64, now - lastLoop);
			lastLoop = now;
			swayPhase += ((dt * heart.bpm) / 60000 / SWAY_BEATS) * 2 * Math.PI;
			// lean toward the cursor wherever it is on the page, or sway gently without one.
			// held still mid-drag so the lean doesn't fight your hand
			if (!reduced && !drag?.moved) {
				const ty = cursor.inside ? cursor.nx * FOLLOW_YAW : Math.sin(swayPhase) * 12;
				const tp = cursor.inside ? cursor.ny * FOLLOW_PITCH : 0;
				const a = 1 - Math.exp(-dt / FOLLOW_MS);
				offYaw += (ty - offYaw) * a;
				offPitch += (tp - offPitch) * a;
			}
			const ny = baseYaw + offYaw;
			const np = clamp(basePitch + offPitch, -85, 85);
			if (Math.abs(ny - yaw) + Math.abs(np - pitch) > 1e-3) {
				yaw = ny;
				pitch = np;
				dirty = true;
			}
			if (probe || booting) dirty = true;
			// cursor resting on the shell raises the field; any movement or leaving drops it
			// keep drawing while a plane morph, cut settle or gap flinch is playing
			if (morph || cutSpeed > 0 || scatter > 0 || now - flinchAt < FLINCH_MS + 20) dirty = true;
			// letters lean toward a cursor that's over the name rather than the brain
			const wantLean = !reduced && !!hover.b && !hover.brain && !drag ? 1 : 0;
			if (Math.abs(wantLean - lean) > 0.001) {
				lean += (wantLean - lean) * (1 - Math.exp(-dt / LEAN_EASE_MS));
				if (Math.abs(wantLean - lean) <= 0.001) lean = wantLean;
				dirty = true;
			}
			const wantField =
				!reduced && !!hover.b && hover.shell && !drag && now - hover.t > FIELD_IDLE_MS ? 1 : 0;
			if (Math.abs(wantField - force) > 0.001) {
				force += (wantField - force) * (1 - Math.exp(-dt / FIELD_EASE_MS));
				if (Math.abs(wantField - force) <= 0.001) force = wantField;
				dirty = true;
			}
			// press and hold: after a moment the cut scans through on its own, bouncing off the ends
			if (hold && !hold.active && now - hold.t0 > HOLD_MS) {
				hold.active = true;
				hold.dir = hold.k0 < 0.6 ? 1 : -1;
				kVel = 0;
			}
			if (hold?.active) {
				let nk = k + hold.dir * SCAN_SPEED * dt;
				if (nk > 0.97 || nk < 0.02) {
					hold.dir *= -1;
					nk = clamp(nk, 0.02, 0.97);
				}
				k = nk;
				touched = true;
				dirty = true;
			}
			if (scanBack) {
				const t = clamp((now - scanBack.t0) / SCAN_RETURN_MS, 0, 1);
				k = scanBack.from + (scanBack.to - scanBack.from) * (1 - (1 - t) ** 3);
				if (t >= 1) scanBack = null;
				dirty = true;
			}
			// the spin rim fades as the drag slows or stops
			if (spin.a > 0) {
				spin.a *= Math.exp(-dt / SPIN_DECAY_MS);
				if (spin.a < 0.01) spin.a = 0;
				dirty = true;
			}
			// overscroll springs back, with a little bounce
			if (over !== 0 || overVel !== 0) {
				const w = 2 * Math.PI * OVER_HZ * 0.001;
				overVel += (-w * w * over - 2 * OVER_DAMP * w * overVel) * dt;
				over += overVel * dt;
				if (Math.abs(over) < 1e-4 && Math.abs(overVel) < 1e-6) over = overVel = 0;
				dirty = true;
			}
			if (flood) dirty = true;
			// scroll momentum
			if (kVel !== 0) {
				const nk = clamp(k + kVel * dt, 0, 1);
				if (nk === 0 || nk === 1) {
					// hitting an end with speed bounces off it
					if (!reduced) overVel += kVel * 0.5;
					kVel = 0;
				}
				k = nk;
				kVel *= Math.exp(-dt / GLIDE_MS);
				// end the glide once it's too slow to see, no creeping tail
				if (Math.abs(kVel) < 4e-5) kVel = 0;
				dirty = true;
			}
			if (pendingHash && now >= hashAt) {
				lastHash = pendingHash;
				pendingHash = null;
				try {
					replaceState(lastHash, {});
				} catch {
					// router not ready yet, next change will catch up
				}
				saveView();
			}
			// no pulses until the boot is done
			const beat = booting ? -1 : beatPhase(now);
			if (
				beat >= 0 ||
				lastBeat >= 0 ||
				beatEnvelope(now) > 0 ||
				now < hover.until ||
				impact ||
				brush.p
			)
				dirty = true;
			lastBeat = beat;
			// only ambient motion (sway, pulse, boot)? then a lower frame rate is plenty
			const ambient = !hover.b && !drag && !pinch && kVel === 0 && !probe && !impact;
			if (dirty && !(ambient && now - lastDraw < 1000 / IDLE_FPS - 2)) {
				// only judge speed at full frame rate; idle frames are spaced out on purpose
				if (!ambient && lastDraw && now - lastDraw < 100) watchFrame(now - lastDraw, now);
				draw(beat, now);
				lastDraw = now;
				dirty = false;
			}
			raf = requestAnimationFrame(loop);
		}

		// the tiny preview first so there's a brain almost at once; fall back to the full file if it's missing
		loadVolume(asset('brain/preview.json'))
			.catch(() => loadVolume(asset('brain/data.json')))
			.then((v) => {
				if (gone) return;
				vol = v;
				setup();
				useVolume(v);
				// a shared link wins; otherwise pick up where this visitor left off
				if (!/^#(sag|cor|axi)-/.test(location.hash)) restoreView();
				bootT0 = performance.now();
				hello(v);
				copyLink = () => {
					const cam = camera(yaw, pitch);
					const h = hashFor(cutPlane(mode, cam, vol.half, k));
					lastHash = h;
					try {
						replaceState(lastHash, {});
					} catch {
						// router not ready, the copied link is still right
					}
					navigator.clipboard?.writeText(location.origin + location.pathname + h).then(() => {
						copied = true;
						setTimeout(() => (copied = false), 1400);
					});
				};
				ro = new ResizeObserver(resize);
				ro.observe(stage);
				resize();
				// redraw the name once the real font is in
				document.fonts
					.load(`${NAME_WEIGHT} 100px ${FONT}`)
					.then(() => document.fonts.ready)
					.then(() => {
						if (!gone) drawName();
					});
				addEventListener('hashchange', onHashChange);
				addEventListener('pointermove', trackCursor);
				// touches on the brain are ours: no magnifier, selection or long-press menu
				canvas.addEventListener('touchstart', blockTouch, { passive: false });
				addEventListener('keydown', onDigit);
				// phones: android sends tilt straight away, ios after askTilt on the first tap
				if (matchMedia('(pointer: coarse)').matches) {
					const D = (globalThis as unknown as { DeviceOrientationEvent?: OrientPerm })
						.DeviceOrientationEvent;
					if (D && typeof D.requestPermission !== 'function')
						addEventListener('deviceorientation', onOrient);
					else addEventListener('touchend', askTilt, { once: true });
				}
				document.documentElement.addEventListener('pointerleave', cursorGone);
				pickAt = (cx, cy) => {
					const r = canvas.getBoundingClientRect();
					const fx = (cx - r.left) / r.width;
					const fy = 1 - (cy - r.top) / r.height;
					const cam = camera(yaw, pitch);
					const pl = cutPlane(mode, cam, vol.half, k);
					return pick(vol, cam, pl, viewScale(), (fx * 2 - 1) * (r.width / r.height), fy * 2 - 1);
				};
				raf = requestAnimationFrame(loop);
				return loadVolume(asset('brain/data.json'));
			})
			.then((full) => {
				if (gone || !full) return;
				if (full !== vol) useVolume(full);
				fullAt = performance.now();
				// a shared link lands on its exact slice and angle (needs the full scan's slice count)
				if (applyHash(location.hash)) lastHash = location.hash;
			})
			.catch((err) => {
				console.error(err);
				report('load', String(err?.message ?? err), err?.stack ?? '');
				status = 'The brain failed to load. Reload to try again.';
			});

		return () => {
			unwatch();
			gone = true;
			clearTimeout(iconTimer);
			if (iconLink && iconBase) iconLink.href = iconBase;
			removeEventListener('hashchange', onHashChange);
			removeEventListener('pointermove', trackCursor);
			canvas.removeEventListener('touchstart', blockTouch);
			removeEventListener('keydown', onDigit);
			removeEventListener('deviceorientation', onOrient);
			removeEventListener('touchend', askTilt);
			document.documentElement.removeEventListener('pointerleave', cursorGone);
			pickAt = null;
			cancelAnimationFrame(raf);
			ro?.disconnect();
			for (const f of field) {
				gl.deleteFramebuffer(f.fbo);
				gl.deleteTexture(f.tex);
			}
			for (const t of [volTex, nameTex]) if (t) gl.deleteTexture(t);
			for (const f of wake) {
				gl.deleteFramebuffer(f.fbo);
				gl.deleteTexture(f.tex);
			}
			if (glyphTex) gl.deleteTexture(glyphTex);
			if (brainT) {
				gl.deleteFramebuffer(brainT.fbo);
				gl.deleteTexture(brainT.tex);
			}
			if (buf) gl.deleteBuffer(buf);
			for (const pr of [main, mask, blur, comp, wakeP]) if (pr) gl.deleteProgram(pr.p);
			gl.getExtension('WEBGL_lose_context')?.loseContext();
		};
	});

	// drag rotates, two fingers slide the cut up/down or turn it sideways
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain lookup, nothing renders from it
	const pointers = new Map<number, { x: number; y: number }>();
	let drag: { x: number; y: number; yaw: number; pitch: number; moved: boolean } | null = null;
	// axis: which way the two-finger gesture locked once it started moving
	let pinch: { x: number; y: number; k: number; yaw: number; axis: 'x' | 'y' | null } | null = null;
	// trackpad swipes lock to one direction per gesture the same way
	let wheelAxis: 'x' | 'y' | null = null;
	let wheelAt = 0;
	let dragging = $state(false);

	// mouse hover feeds the ascii wake. positions are css px from the canvas' bottom left
	type P2 = [number, number];
	const hover = {
		a: null as P2 | null,
		b: null as P2 | null,
		vel: [0, 0] as P2,
		t: 0,
		fresh: false,
		until: 0,
		shell: false, // over the brain's outer surface
		brain: false // over any of the brain
	};

	function onHover(e: PointerEvent) {
		if (e.pointerType === 'touch' || drag || pinch) return;
		const r = canvas.getBoundingClientRect();
		const p: P2 = [e.clientX - r.left, r.height - (e.clientY - r.top)];
		const now = performance.now();
		if (hover.b) {
			const dt = Math.max(1, now - hover.t);
			const dx = p[0] - hover.b[0];
			const dy = p[1] - hover.b[1];
			const d = Math.hypot(dx, dy);
			if (d < 0.5) return;
			// direction, scaled up to 1 by speed (px per ms)
			const sp = Math.min(1, d / dt / 0.8);
			hover.vel = [(dx / d) * sp, (dy / d) * sp];
		} else {
			hover.a = null;
		}
		hover.b = p;
		hover.t = now;
		const hit = pickAt?.(e.clientX, e.clientY);
		hover.shell = hit?.kind === 1;
		hover.brain = !!hit;
		hover.fresh = true;
		hover.until = now + WAKE_TRAIL_MS * 1.3;
	}

	// the lean follows the mouse over the whole page, text and buttons included
	function trackCursor(e: PointerEvent) {
		if (e.pointerType === 'touch' || !canvas) return;
		const r = canvas.getBoundingClientRect();
		cursor.nx = clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
		cursor.ny = clamp(1 - ((e.clientY - r.top) / r.height) * 2, -1, 1);
		cursor.inside = true;
	}
	function cursorGone() {
		cursor.inside = false;
	}

	// phones: tilt stands in for the cursor. the rest position slowly drifts to however
	// you're holding it, so only changes in tilt make the brain lean
	const tilt = { g0: 0, b0: 0, ready: false, asked: false };
	function onOrient(e: DeviceOrientationEvent) {
		if (e.beta == null || e.gamma == null) return;
		let x = e.gamma;
		let y = e.beta;
		// keep left/right meaning left/right when the phone is turned sideways
		const a = screen.orientation?.angle ?? 0;
		if (a === 90) [x, y] = [y, -x];
		else if (a === 270) [x, y] = [-y, x];
		else if (a === 180) [x, y] = [-x, -y];
		if (!tilt.ready) {
			tilt.g0 = x;
			tilt.b0 = y;
			tilt.ready = true;
		}
		tilt.g0 += (x - tilt.g0) * 0.003;
		tilt.b0 += (y - tilt.b0) * 0.003;
		cursor.nx = clamp((x - tilt.g0) / TILT_RANGE, -1, 1);
		// top tipped away from you reads as looking from above
		cursor.ny = clamp((tilt.b0 - y) / TILT_RANGE, -1, 1);
		cursor.inside = true;
	}

	// ios only hands out tilt after a tap, and only if the visitor allows it
	type OrientPerm = { requestPermission?: () => Promise<string> };
	function askTilt() {
		if (tilt.asked) return;
		const D = (globalThis as unknown as { DeviceOrientationEvent?: OrientPerm })
			.DeviceOrientationEvent;
		if (!D?.requestPermission) return;
		tilt.asked = true;
		D.requestPermission()
			.then((r) => {
				if (r === 'granted') addEventListener('deviceorientation', onOrient);
			})
			// not a gesture safari accepts (or a hiccup): let the next tap try again
			.catch(() => (tilt.asked = false));
	}

	function onLeave() {
		hover.a = null;
		hover.b = null;
		hover.fresh = false;
	}

	const avgY = () => [...pointers.values()].reduce((s, p) => s + p.y, 0) / pointers.size;
	const avgX = () => [...pointers.values()].reduce((s, p) => s + p.x, 0) / pointers.size;

	function startDrag(x: number, y: number) {
		drag = { x, y, yaw: baseYaw, pitch: basePitch, moved: false };
	}

	function onDown(e: PointerEvent) {
		if (e.pointerType === 'touch') askTilt();
		try {
			canvas.setPointerCapture(e.pointerId);
		} catch {
			// pointer already gone, carry on without capture
		}
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pointers.size === 1) {
			startDrag(e.clientX, e.clientY);
			dragging = true;
			spin.lastX = e.clientX;
			spin.lastY = e.clientY;
			spin.lastT = performance.now();
			// held still on the brain, this turns into a scan
			if (pickAt?.(e.clientX, e.clientY) && !calm())
				hold = { t0: performance.now(), x: e.clientX, y: e.clientY, k0: k, active: false, dir: 1 };
		} else {
			drag = null;
			hold = null;
			pinch = { x: avgX(), y: avgY(), k, yaw: baseYaw, axis: null };
		}
	}
	const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

	function onMove(e: PointerEvent) {
		onHover(e);
		if (!pointers.has(e.pointerId)) return;
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pinch && pointers.size >= 2) {
			const dx = avgX() - pinch.x;
			const dy = avgY() - pinch.y;
			if (!pinch.axis && Math.hypot(dx, dy) > 8) pinch.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
			if (pinch.axis === 'x') {
				baseYaw = pinch.yaw - dx * 0.4;
				rotated = true;
			} else if (pinch.axis === 'y') {
				kVel = 0;
				setCut(pinch.k - dy * 0.003);
			}
			touched = true;
			dirty = true;
			return;
		}
		if (hold && Math.hypot(e.clientX - hold.x, e.clientY - hold.y) > 6) {
			// moved off a hold: if it was scanning, spring back
			if (hold.active) scanBack = { from: k, to: hold.k0, t0: performance.now() };
			hold = null;
		}
		if (hold?.active) return;
		if (!drag) return;
		const dx = e.clientX - drag.x;
		const dy = e.clientY - drag.y;
		if (Math.abs(dx) + Math.abs(dy) > 4) {
			drag.moved = true;
			touched = true;
			rotated = true;
		}
		if (drag.moved) {
			baseYaw = drag.yaw - dx * 0.4;
			basePitch = clamp(drag.pitch + dy * 0.3, -80, 80);
			dirty = true;
			// fast spins break the rim into ascii, smeared the way you're dragging
			const now = performance.now();
			const t = Math.max(1, now - spin.lastT);
			const vx = (e.clientX - spin.lastX) / t;
			const vy = -(e.clientY - spin.lastY) / t;
			const sp = Math.hypot(vx, vy);
			if (sp > 0.01) {
				spin.x = vx / sp;
				spin.y = vy / sp;
				spin.a = Math.max(spin.a, clamp(sp / SPIN_FULL, 0, 1));
			}
			spin.lastX = e.clientX;
			spin.lastY = e.clientY;
			spin.lastT = now;
		}
	}

	function onUp(e: PointerEvent) {
		// ios grants tilt from a finger lifting, so ask here too
		if (e.pointerType === 'touch') askTilt();
		// letting go of a scan springs the cut back to where it was
		const scanned = !!hold?.active;
		if (scanned) scanBack = { from: k, to: hold!.k0, t0: performance.now() };
		hold = null;
		// a click without a drag sends a ring out from that spot
		const still = drag && !drag.moved && !scanned;
		if (still && pointers.size === 1 && e.type === 'pointerup') {
			const hit = pickAt?.(e.clientX, e.clientY);
			if (hit) {
				probe = { p: hit.p, t0: performance.now() };
				dirty = true;
			}
		}
		pointers.delete(e.pointerId);
		if (pointers.size === 1) {
			// back to one finger: keep rotating from where it is
			pinch = null;
			const [p] = pointers.values();
			startDrag(p.x, p.y);
		} else if (pointers.size === 0) {
			drag = null;
			pinch = null;
			dragging = false;
		}
	}

	function onWheel(e: WheelEvent) {
		e.preventDefault();
		const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
		const now = performance.now();
		// a new gesture after a short pause picks its direction again
		if (now - wheelAt > 160) wheelAxis = null;
		wheelAt = now;
		if (!wheelAxis && (e.deltaX || e.deltaY))
			wheelAxis = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? 'x' : 'y';
		touched = true;
		dirty = true;
		// sideways swipe turns the brain, same feel as dragging
		if (wheelAxis === 'x') {
			const dx = -e.deltaX * unit;
			baseYaw -= dx * 0.4;
			rotated = true;
			const sp = Math.abs(dx) / 16;
			if (sp > 0.01) {
				spin.x = Math.sign(dx);
				spin.y = 0;
				spin.a = Math.max(spin.a, clamp(sp / SPIN_FULL, 0, 1));
			}
			return;
		}
		const dk = e.deltaY * unit * 0.0006;
		// pushing past either end squashes the brain against it instead; it springs back
		if (!calm() && ((k >= 1 && dk > 0) || (k <= 0 && dk < 0))) {
			over = clamp(over + dk * 0.5 * (1 - Math.abs(over) / OVER_MAX), -OVER_MAX, OVER_MAX);
			kVel = 0;
			return;
		}
		// glide: same total travel as before, eased out over GLIDE_MS
		if (calm()) setCut(k + dk);
		else kVel += dk / GLIDE_MS;
	}

	function blockTouch(e: TouchEvent) {
		if (e.cancelable) e.preventDefault();
	}

	// theme switch: the new theme floods out from the brain with an ascii edge; the page flips halfway
	function startFlood() {
		if (flood) return;
		if (calm()) {
			toggleTheme();
			return;
		}
		const css = getComputedStyle(document.documentElement);
		const oldDark = theme.current === 'dark';
		flood = {
			t0: performance.now(),
			inkOld: css.getPropertyValue('--ink').trim(),
			paperOld: css.getPropertyValue('--paper').trim(),
			oldDark,
			newDark: !oldDark,
			flipped: false
		};
		dirty = true;
	}

	// 1 / 2 / 3 switch planes from anywhere on the page
	function onDigit(e: KeyboardEvent) {
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.key === 'c' || e.key === 'C') {
			copyLink?.();
			return;
		}
		const m = ({ '1': 'sag', '2': 'cor', '3': 'axi' } as Record<string, Mode>)[e.key];
		if (m) setMode(m);
	}

	function onKey(e: KeyboardEvent) {
		const step: Record<string, [number, number]> = {
			ArrowLeft: [-6, 0],
			ArrowRight: [6, 0],
			ArrowUp: [0, 0.02],
			ArrowDown: [0, -0.02]
		};
		const s = step[e.key];
		if (!s) return;
		e.preventDefault();
		if (s[0]) rotated = true;
		kVel = 0;
		baseYaw += s[0];
		setCut(k + s[1]);
		touched = true;
		dirty = true;
	}
</script>

<main>
	<h1 class="sr-only">William Olmstead</h1>
	<div class="stage" bind:this={stage}>
		<canvas
			bind:this={canvas}
			class:dragging
			tabindex="0"
			aria-label="3D brain in front of the name William Olmstead. Drag to rotate, scroll or use the up and down arrow keys to slice through it."
			onpointerdown={onDown}
			onpointermove={onMove}
			onpointerup={onUp}
			onpointercancel={onUp}
			onpointerleave={onLeave}
			onwheel={onWheel}
			oncontextmenu={(e) => e.preventDefault()}
			onkeydown={onKey}
		></canvas>
		{#if status}
			<p class="status">{status}</p>
		{/if}

		{#if !status && block.w}
			<div
				class="info"
				class:compact
				style:font-size="{compact ? INFO_SMALL : infoPx}px"
				style:left="{block.x}px"
				style:top="{block.y + block.h}px"
				style:width="{block.w}px"
			>
				<span class="scan chip">
					<span class="sq" aria-hidden="true"></span>
					<span class="long">{copied ? 'Link copied' : SCAN_LABEL}</span>
					<span class="short">{copied ? 'Copied' : SCAN_SHORT}</span>
				</span>

				<span class="planes" role="group" aria-label="Cutting plane">
					{#each modes as m, i (m.id)}
						<button
							type="button"
							aria-pressed={mode === m.id}
							aria-label="{m.name} (key {i + 1})"
							title="{m.name} · press {i + 1}"
							onclick={() => setMode(m.id)}
						>
							{m.id}<kbd aria-hidden="true">{i + 1}</kbd>
						</button>
					{/each}
				</span>

				<button
					type="button"
					class="hr chip"
					aria-pressed={heart.on}
					aria-label="Heart rate {heart.bpm} bpm, {HEART_SOURCE}. {heart.on
						? 'Turn the pulse off'
						: 'Turn the pulse on'}"
					onclick={() => {
						heart.on = !heart.on;
						markDirty();
					}}
				>
					{#key heart.lastBeat}
						<span
							class="dot"
							class:beat={heart.on}
							style:animation-delay="{Math.max(0, beatPeakMs() - 80)}ms"
							aria-hidden="true"
						></span>
					{/key}
					<span class="num"><Rolling value={heart.bpm} dir={heart.trend} /></span>
					<span class="unit">bpm</span>
				</button>
			</div>
		{/if}
	</div>

	{#if tuning}
		<div class="tune">
			<b>Heartbeat timing</b>
			<label>
				<span>Wave delay</span>
				<input type="range" min="0" max="500" step="5" bind:value={tune.delay} />
				<i>{tune.delay} ms</i>
			</label>
			<label>
				<span>Wave length</span>
				<input type="range" min="400" max="1400" step="10" bind:value={tune.length} />
				<i
					>{tune.length} ms{Math.round(ringDuration()) < tune.length
						? ` (plays ${Math.round(ringDuration())})`
						: ''}</i
				>
			</label>
			<label>
				<span>Dot / icon / breath at</span>
				<input type="range" min="0" max="1200" step="5" bind:value={tune.peakAt} />
				<i>{tune.peakAt} ms</i>
			</label>
			<label>
				<span>Letter nudge</span>
				<input type="range" min="0" max="12" step="0.5" bind:value={tune.nudge} />
				<i>{tune.nudge} px</i>
			</label>
			<p>{heart.bpm} bpm · a beat every {Math.round(60000 / heart.bpm)} ms</p>
			<button type="button" onclick={copyTune}>{tuneCopied ? 'Copied' : 'Copy values'}</button>
		</div>
	{/if}

	<button
		type="button"
		class="theme link"
		aria-label="Copy a link to this slice (C)"
		title="Copy a link to this slice · C"
		onclick={() => copyLink?.()}
	>
		<svg viewBox="0 0 24 24" aria-hidden="true">
			<path
				d="M10 14a4.5 4.5 0 0 0 6.4 0l3.2-3.2a4.5 4.5 0 0 0-6.4-6.4L11.6 6M14 10a4.5 4.5 0 0 0-6.4 0l-3.2 3.2a4.5 4.5 0 0 0 6.4 6.4l1.6-1.6"
				fill="none"
				stroke="currentColor"
				stroke-width="1.7"
				stroke-linecap="round"
			/>
		</svg>
	</button>
	<button
		type="button"
		class="theme"
		aria-label={theme.current === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
		onclick={startFlood}
	>
		<svg viewBox="0 0 24 24" aria-hidden="true">
			<circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="1.6" />
			<path d="M12 4.5a7.5 7.5 0 0 1 0 15z" fill="currentColor" />
		</svg>
	</button>
</main>

<style>
	main {
		/* a long press is a scan, never a text selection */
		user-select: none;
		-webkit-user-select: none;
		-webkit-touch-callout: none;
		height: 100svh;
		display: flex;
		flex-direction: column;
		overflow: hidden;
	}

	.stage {
		position: relative;
		flex: 1;
		min-height: 0;
	}

	canvas {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		display: block;
		touch-action: none;
		cursor: grab;
		/* long-press is a scan, not a copy/save menu */
		-webkit-touch-callout: none;
		user-select: none;
		-webkit-user-select: none;
	}
	canvas.dragging {
		cursor: grabbing;
	}
	canvas:focus-visible {
		outline-offset: -4px;
	}

	.status {
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		margin: 0;
		color: var(--mute);
		font-size: 14px;
	}

	/* the strip under OLMSTEAD: condensed caps on flat blocks, one solid blue for the active plane */
	.info {
		position: absolute;
		/* equal side columns keep the plane selector dead center */
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		align-items: center;
		gap: 1em;
		padding-top: 0.5em;
		/* pulled in a little so the ends line up with the round O and D, not their bounding box */
		padding-inline: 1.6%;
		box-sizing: border-box;
		font-family: 'Mona Sans Variable', system-ui, sans-serif;
		font-weight: 400;
		font-stretch: 75%;
		line-height: 1;
		text-transform: uppercase;
		letter-spacing: 0.025em;
		color: var(--ink);
		white-space: nowrap;
		pointer-events: none;
		--block: color-mix(in srgb, var(--ink) 6%, transparent);
		--block-hover: color-mix(in srgb, var(--ink) 11%, transparent);
	}
	.info > * {
		pointer-events: auto;
	}

	button {
		font: inherit;
		color: inherit;
		background: none;
		border: 0;
		padding: 0;
		cursor: pointer;
		text-transform: inherit;
		letter-spacing: inherit;
		-webkit-tap-highlight-color: transparent;
	}

	/* flat tinted block, barely rounded */
	.chip {
		display: inline-flex;
		align-items: center;
		gap: 0.65em;
		padding: 0.95em 0.85em;
		background: var(--block);
		border-radius: 3px;
	}
	.scan {
		justify-self: start;
	}
	.sq {
		width: 0.42em;
		height: 0.42em;
		background: var(--acc-block);
	}

	/* segmented selector: blocks butted together, the active one solid blue */
	.planes {
		justify-self: center;
		display: inline-flex;
		border-radius: 3px;
		overflow: hidden;
	}
	.planes button {
		display: inline-flex;
		align-items: center;
		gap: 0.6em;
		padding: 0.95em 0.85em;
		background: var(--block);
		transition: background-color 0.12s;
	}
	.planes button:hover {
		background: var(--block-hover);
	}
	.planes button[aria-pressed='true'] {
		background: var(--acc-block);
		color: #fff;
	}
	/* key hints, plain system mono like a keyboard legend */
	kbd {
		display: inline-grid;
		place-items: center;
		min-width: 1.35em;
		height: 1.35em;
		padding: 0 0.2em;
		box-sizing: border-box;
		font:
			400 0.72em / 1 ui-monospace,
			SFMono-Regular,
			Menlo,
			Consolas,
			monospace;
		letter-spacing: 0;
		border: 1px solid currentColor;
		border-radius: 2px;
		opacity: 0.5;
	}

	.hr {
		justify-self: end;
		transition: background-color 0.12s;
	}
	.hr:hover {
		background: var(--block-hover);
	}
	.num {
		color: var(--ink);
	}
	.unit {
		color: var(--mute);
	}
	/* live dot, blinks on each beat */
	.dot {
		width: 0.45em;
		height: 0.45em;
		border-radius: 50%;
		background: var(--acc-block);
	}
	.hr[aria-pressed='false'] .dot {
		background: var(--mute);
	}
	.hr[aria-pressed='false'] .num {
		color: var(--mute);
	}
	.dot.beat {
		animation: thump 0.4s ease-out;
	}
	/* peaks 80ms into the animation; the delay lines that up with the wave reaching the brain's edge */
	@keyframes thump {
		20% {
			transform: scale(1.5);
		}
	}

	.short {
		display: none;
	}
	/* narrow name block: short labels, no key hints */
	.compact .long,
	.compact kbd {
		display: none;
	}
	.compact .short {
		display: inline;
	}

	/* the ?tune panel, dev only */
	.tune {
		position: fixed;
		top: 12px;
		left: 12px;
		z-index: 10;
		display: grid;
		gap: 10px;
		width: 270px;
		padding: 14px;
		font:
			12px/1.3 ui-monospace,
			SFMono-Regular,
			Menlo,
			monospace;
		color: var(--ink);
		background: color-mix(in srgb, var(--paper) 88%, transparent);
		border: 1px solid color-mix(in srgb, var(--ink) 20%, transparent);
		border-radius: 4px;
		backdrop-filter: blur(6px);
		user-select: none;
	}
	.tune label {
		display: grid;
		grid-template-columns: 1fr auto;
		gap: 4px 8px;
	}
	.tune input {
		grid-column: 1 / -1;
		accent-color: var(--acc);
	}
	.tune i {
		font-style: normal;
		color: var(--mute);
		grid-row: 1;
		grid-column: 2;
	}
	.tune p {
		margin: 0;
		color: var(--mute);
	}
	.tune button {
		padding: 6px;
		border-radius: 3px;
		background: var(--acc-block);
		color: #fff;
		text-transform: none;
	}

	/* theme toggle, up in the corner, outside the name's frame */
	.theme {
		position: fixed;
		top: 12px;
		right: 12px;
		width: 28px;
		height: 28px;
		display: grid;
		place-items: center;
		color: var(--mute);
		transition: color 0.15s;
	}
	.theme:hover {
		color: var(--ink);
	}
	.theme.link {
		right: 44px;
	}
	.theme svg {
		width: 16px;
		height: 16px;
	}

	@media (prefers-reduced-motion: reduce) {
		.dot.beat {
			animation: none;
		}
	}
</style>
