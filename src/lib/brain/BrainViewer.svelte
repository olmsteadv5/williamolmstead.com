<script lang="ts">
	import { onMount } from 'svelte';
	import { asset } from '$app/paths';
	import { vertex, fragment, maskFragment, blurFragment, compositeFragment } from './shader';
	import {
		camera,
		clamp,
		cutPlane,
		loadVolume,
		mmToBox,
		modes,
		readout,
		type Mode,
		type Volume
	} from './view';
	import { heart, beatPhase, beatEnvelope } from './heart.svelte';
	import { theme, toggleTheme } from '../theme.svelte';

	// lensed name tunables (css px unless noted)
	const LENS_STRENGTH = 60; // max push of the letters near the outline
	const LENS_RADIUS = 40; // blur sigma of the brain mask, sets how far the bend reaches
	const GAP = 0.4; // mask level where letters stop; the outline itself sits at 0.5
	const NAME_OPACITY = 1; // 1 = full ink, lower fades the letters toward the paper
	const BEAT_KICK = 18; // extra push on each heartbeat
	const DOT = 2; // css px per brain dither dot
	const MAX_DPR = 2;
	const MASK_DIV = 2; // mask is this many times smaller than the brain buffer
	const NAME_LINES = ['WILLIAM', 'OLMSTEAD'];
	const NAME_WEIGHT = 800;
	const NAME_MARGIN = 0.015; // fraction of the stage kept clear at the edges
	const NAME_LINE_GAP = 0.02; // fraction of the height between the two words
	const FONT = '"Hanken Grotesk Variable", "Hanken Grotesk", system-ui, sans-serif';

	let stage: HTMLDivElement;
	let canvas: HTMLCanvasElement;

	let mode = $state<Mode>('sag');
	let status = $state('Loading brain…');
	let touched = $state(false);
	let coarse = $state(false);
	let readName = $state('');
	let readDetail = $state('');

	// view state the render loop reads directly
	let yaw = 155;
	let pitch = 18;
	let k = 0.3;
	let dirty = true;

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

	// redraw when the theme or mode flips
	$effect(() => {
		void theme.current;
		void mode;
		dirty = true;
	});

	onMount(() => {
		const gl = canvas.getContext('webgl2', { antialias: false });
		if (!gl) {
			status = 'This needs WebGL2, which your browser has turned off.';
			return;
		}

		const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
		if (reduced) heart.on = false;
		coarse = matchMedia('(pointer: coarse)').matches;

		let vol: Volume;
		let raf = 0;
		let gone = false;
		let ro: ResizeObserver | undefined;

		type Prog = { p: WebGLProgram; u: (n: string) => WebGLUniformLocation | null };
		let main: Prog, mask: Prog, blur: Prog, comp: Prog;
		let buf: WebGLBuffer | null = null;
		let volTex: WebGLTexture | null = null;
		let nameTex: WebGLTexture | null = null;
		// mask renders into A, blur goes A -> B (horizontal) -> A (vertical)
		const field: { tex: WebGLTexture; fbo: WebGLFramebuffer }[] = [];
		// brain renders at low res into its own target, the name stays full res
		let brainT: { tex: WebGLTexture; fbo: WebGLFramebuffer } | null = null;
		let brainW = 1;
		let brainH = 1;
		let dpr = 1;
		let maskW = 1;
		let maskH = 1;
		let maskKey = '';
		const nameCanvas = document.createElement('canvas');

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
			const [X, Y, Z] = vol.dims;
			gl!.texImage3D(gl!.TEXTURE_3D, 0, gl!.RG8, X, Y, Z, 0, gl!.RG, gl!.UNSIGNED_BYTE, vol.data);
			for (const p of [gl!.TEXTURE_MIN_FILTER, gl!.TEXTURE_MAG_FILTER])
				gl!.texParameteri(gl!.TEXTURE_3D, p, gl!.LINEAR);
			for (const p of [gl!.TEXTURE_WRAP_S, gl!.TEXTURE_WRAP_T, gl!.TEXTURE_WRAP_R])
				gl!.texParameteri(gl!.TEXTURE_3D, p, gl!.CLAMP_TO_EDGE);

			for (let i = 0; i < 2; i++) {
				gl!.activeTexture(gl!.TEXTURE3);
				const tex = tex2d(gl!.LINEAR);
				const fbo = gl!.createFramebuffer()!;
				field.push({ tex, fbo });
			}
			gl!.activeTexture(gl!.TEXTURE2);
			nameTex = tex2d(gl!.LINEAR);
			gl!.activeTexture(gl!.TEXTURE4);
			brainT = { tex: tex2d(gl!.NEAREST), fbo: gl!.createFramebuffer()! };

			for (const pr of [main, mask]) {
				gl!.useProgram(pr.p);
				gl!.uniform1i(pr.u('uVol'), 0);
				gl!.uniform3fv(pr.u('uH'), vol.half);
				gl!.uniform3fv(pr.u('uDims'), vol.dims);
			}
			gl!.useProgram(main.p);
			gl!.uniform3fv(main.u('uBS'), mmToBox(vol, [0, -28, -36]));
			gl!.useProgram(comp.p);
			gl!.uniform1i(comp.u('uField'), 1);
			gl!.uniform1i(comp.u('uName'), 2);
			gl!.uniform1i(comp.u('uBrain'), 4);
			gl!.uniform1f(comp.u('uGap'), GAP);
			gl!.uniform1f(comp.u('uNameOpacity'), NAME_OPACITY);
			gl!.useProgram(blur.p);
			gl!.uniform1i(blur.u('uSrc'), 3);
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
			c.letterSpacing = '0px';
			const mx = w * NAME_MARGIN;
			const my = h * NAME_MARGIN;
			const gap = h * NAME_LINE_GAP;
			const rowH = (h - 2 * my - gap) / 2;
			NAME_LINES.forEach((word, i) => {
				const m = c.measureText(word);
				const L = m.actualBoundingBoxLeft;
				const A = m.actualBoundingBoxAscent;
				const sx = (w - 2 * mx) / (L + m.actualBoundingBoxRight);
				const sy = rowH / (A + m.actualBoundingBoxDescent);
				const top = my + i * (rowH + gap);
				c.setTransform(sx, 0, 0, sy, mx + L * sx, top + A * sy);
				c.fillText(word, 0, 0);
			});
			c.setTransform(1, 0, 0, 1, 0, 0);
			gl!.activeTexture(gl!.TEXTURE2);
			gl!.bindTexture(gl!.TEXTURE_2D, nameTex);
			gl!.texImage2D(gl!.TEXTURE_2D, 0, gl!.RGBA, gl!.RGBA, gl!.UNSIGNED_BYTE, nameCanvas);
			dirty = true;
		}

		// warp distances are tuned for a ~700px stage, shrink them on phones
		const lensScale = () => clamp((Math.min(brainW, brainH) * DOT) / 700, 0.45, 1.3);

		// canvas at device res for a smooth name; brain buffer at one texel per dither dot
		function resize() {
			const r = stage.getBoundingClientRect();
			dpr = Math.min(devicePixelRatio || 1, MAX_DPR);
			canvas.width = Math.max(2, Math.round(r.width * dpr));
			canvas.height = Math.max(2, Math.round(r.height * dpr));
			brainW = Math.max(2, Math.round(r.width / DOT));
			brainH = Math.max(2, Math.round(r.height / DOT));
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
			for (const f of field) {
				gl!.bindTexture(gl!.TEXTURE_2D, f.tex);
				gl!.texImage2D(
					gl!.TEXTURE_2D,
					0,
					gl!.R8,
					maskW,
					maskH,
					0,
					gl!.RED,
					gl!.UNSIGNED_BYTE,
					null
				);
				gl!.bindFramebuffer(gl!.FRAMEBUFFER, f.fbo);
				gl!.framebufferTexture2D(gl!.FRAMEBUFFER, gl!.COLOR_ATTACHMENT0, gl!.TEXTURE_2D, f.tex, 0);
			}
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, null);
			maskKey = '';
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
			gl!.uniform1f(pr.u('uScale'), brainW / brainH < 1 ? 0.6 / (brainW / brainH) : 0.6);
			gl!.uniform4f(pr.u('uPl'), pl.n[0], pl.n[1], pl.n[2], pl.d);
		}

		// mask + blur, only when the silhouette can have changed
		function updateField(cam: ReturnType<typeof camera>, pl: ReturnType<typeof cutPlane>) {
			const key = [yaw, pitch, k, mode, brainW, brainH].join();
			if (key === maskKey) return;
			maskKey = key;
			gl!.viewport(0, 0, maskW, maskH);
			setView(mask, cam, pl, maskW, maskH);
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, field[0].fbo);
			gl!.drawArrays(gl!.TRIANGLES, 0, 3);

			// sigma in mask pixels: css -> brain (/DOT) -> mask (/MASK_DIV)
			const sigma = Math.max(0.5, (LENS_RADIUS * lensScale()) / DOT / MASK_DIV);
			gl!.useProgram(blur.p);
			gl!.uniform1f(blur.u('uSigma'), sigma);
			gl!.activeTexture(gl!.TEXTURE3);
			const pass = (src: number, dst: number, sx: number, sy: number) => {
				gl!.bindTexture(gl!.TEXTURE_2D, field[src].tex);
				gl!.bindFramebuffer(gl!.FRAMEBUFFER, field[dst].fbo);
				gl!.uniform2f(blur.u('uStep'), sx, sy);
				gl!.drawArrays(gl!.TRIANGLES, 0, 3);
			};
			// unit 1 holds field A, unbind it while A is a render target
			gl!.activeTexture(gl!.TEXTURE1);
			gl!.bindTexture(gl!.TEXTURE_2D, null);
			gl!.activeTexture(gl!.TEXTURE3);
			pass(0, 1, 1 / maskW, 0);
			pass(1, 0, 0, 1 / maskH);
			gl!.bindTexture(gl!.TEXTURE_2D, null);
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, null);
		}

		function draw(beat: number, now: number) {
			const cam = camera(yaw, pitch);
			const pl = cutPlane(mode, cam, vol.half, k);
			updateField(cam, pl);

			const ink = hex(cssVar('--ink'));
			const paper = hex(cssVar('--paper'));

			// brain, dithered, into its low-res target
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, brainT!.fbo);
			gl!.viewport(0, 0, brainW, brainH);
			setView(main, cam, pl, brainW, brainH);
			gl!.uniform1f(main.u('uBeat'), beat);
			gl!.uniform1f(main.u('uDark'), theme.current === 'dark' ? 1 : 0);
			gl!.uniform3fv(main.u('uInk'), ink);
			gl!.uniform3fv(main.u('uPaper'), paper);
			gl!.drawArrays(gl!.TRIANGLES, 0, 3);

			// composite at full res: brain dots on top, lensed name behind
			gl!.bindFramebuffer(gl!.FRAMEBUFFER, null);
			gl!.viewport(0, 0, canvas.width, canvas.height);
			gl!.activeTexture(gl!.TEXTURE1);
			gl!.bindTexture(gl!.TEXTURE_2D, field[0].tex);
			gl!.activeTexture(gl!.TEXTURE4);
			gl!.bindTexture(gl!.TEXTURE_2D, brainT!.tex);
			gl!.useProgram(comp.p);
			const kick = reduced ? 0 : BEAT_KICK * beatEnvelope(now);
			gl!.uniform1f(comp.u('uLens'), (LENS_STRENGTH + kick) * lensScale() * dpr);
			gl!.uniform2f(comp.u('uRes'), canvas.width, canvas.height);
			gl!.uniform3fv(comp.u('uInk'), ink);
			gl!.uniform3fv(comp.u('uPaper'), paper);
			gl!.drawArrays(gl!.TRIANGLES, 0, 3);

			const r = readout(mode, vol, pl, k);
			readName = r.name;
			readDetail = r.detail;
		}

		const t0 = performance.now();
		let lastBeat = -1;
		function loop(now: number) {
			if (!touched && !reduced) {
				yaw = 155 + Math.sin((now - t0) / 4000) * 12;
				dirty = true;
			}
			const beat = beatPhase(now);
			if (beat >= 0 || lastBeat >= 0) dirty = true;
			lastBeat = beat;
			if (dirty) {
				draw(beat, now);
				dirty = false;
			}
			raf = requestAnimationFrame(loop);
		}

		loadVolume(asset('brain/data.json'))
			.then((v) => {
				if (gone) return;
				vol = v;
				setup();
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
				status = '';
				raf = requestAnimationFrame(loop);
			})
			.catch((err) => {
				console.error(err);
				status = 'The brain failed to load. Reload to try again.';
			});

		return () => {
			gone = true;
			cancelAnimationFrame(raf);
			ro?.disconnect();
			for (const f of field) {
				gl.deleteFramebuffer(f.fbo);
				gl.deleteTexture(f.tex);
			}
			for (const t of [volTex, nameTex]) if (t) gl.deleteTexture(t);
			if (brainT) {
				gl.deleteFramebuffer(brainT.fbo);
				gl.deleteTexture(brainT.tex);
			}
			if (buf) gl.deleteBuffer(buf);
			for (const pr of [main, mask, blur, comp]) if (pr) gl.deleteProgram(pr.p);
			gl.getExtension('WEBGL_lose_context')?.loseContext();
		};
	});

	// drag rotates, two fingers slide the cut
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- plain lookup, nothing renders from it
	const pointers = new Map<number, { x: number; y: number }>();
	let drag: { x: number; y: number; yaw: number; pitch: number; moved: boolean } | null = null;
	let pinch: { y: number; k: number } | null = null;
	let dragging = $state(false);

	const avgY = () => [...pointers.values()].reduce((s, p) => s + p.y, 0) / pointers.size;

	function startDrag(x: number, y: number) {
		drag = { x, y, yaw, pitch, moved: false };
	}

	function onDown(e: PointerEvent) {
		canvas.setPointerCapture(e.pointerId);
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pointers.size === 1) {
			startDrag(e.clientX, e.clientY);
			dragging = true;
		} else {
			drag = null;
			pinch = { y: avgY(), k };
		}
	}

	function onMove(e: PointerEvent) {
		if (!pointers.has(e.pointerId)) return;
		pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pinch && pointers.size >= 2) {
			setCut(pinch.k - (avgY() - pinch.y) * 0.003);
			touched = true;
			dirty = true;
			return;
		}
		if (!drag) return;
		const dx = e.clientX - drag.x;
		const dy = e.clientY - drag.y;
		if (Math.abs(dx) + Math.abs(dy) > 4) {
			drag.moved = true;
			touched = true;
		}
		if (drag.moved) {
			yaw = drag.yaw - dx * 0.4;
			pitch = clamp(drag.pitch + dy * 0.3, -80, 80);
			dirty = true;
		}
	}

	function onUp(e: PointerEvent) {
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
		setCut(k + e.deltaY * unit * 0.0006);
		touched = true;
		dirty = true;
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
		yaw += s[0];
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
			onwheel={onWheel}
			onkeydown={onKey}
		></canvas>
		{#if status}
			<p class="status">{status}</p>
		{/if}
	</div>

	<div class="bar">
		<p class="read" aria-live="polite">
			{#if !touched}
				Drag to turn · {coarse ? 'two fingers' : 'scroll'} to slice
			{:else if readName}
				<b>{readName}</b> · {readDetail}
			{/if}
		</p>

		<div class="modes" role="group" aria-label="Cutting plane">
			{#each modes as m (m.id)}
				<button type="button" aria-pressed={mode === m.id} onclick={() => setMode(m.id)}>
					{m.name}
				</button>
			{/each}
		</div>

		<div class="tools">
			<button
				type="button"
				class="pill"
				aria-pressed={heart.on}
				aria-label={heart.on ? 'Turn heartbeat off' : 'Turn heartbeat on'}
				title={heart.live ? 'Live heart rate' : 'Simulated heart rate'}
				onclick={() => {
					heart.on = !heart.on;
					markDirty();
				}}
			>
				{#key heart.lastBeat}
					<svg class="heart" class:beat={heart.on} viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M12 20.5s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.6a4.3 4.3 0 0 1 7.5 2.7c0 5.6-7.5 10.2-7.5 10.2z"
						/>
					</svg>
				{/key}
				<span class="bpm">{heart.bpm}</span>
			</button>
			<button
				type="button"
				class="round"
				aria-label={theme.current === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
				onclick={toggleTheme}
			>
				<svg viewBox="0 0 24 24" aria-hidden="true">
					<circle cx="12" cy="12" r="7.5" fill="none" stroke="currentColor" stroke-width="1.6" />
					<path d="M12 4.5a7.5 7.5 0 0 1 0 15z" fill="currentColor" />
				</svg>
			</button>
		</div>
	</div>
</main>

<style>
	main {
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

	.bar {
		display: grid;
		grid-template-columns: 1fr auto 1fr;
		align-items: center;
		gap: 16px;
		padding: 12px clamp(16px, 3vw, 32px) max(20px, env(safe-area-inset-bottom));
		font-size: 13px;
	}

	.read {
		margin: 0;
		color: var(--mute);
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.read b {
		color: var(--ink);
		font-weight: 500;
	}

	button {
		font: inherit;
		color: inherit;
		background: none;
		border: 0;
		cursor: pointer;
		-webkit-tap-highlight-color: transparent;
	}

	.modes {
		display: flex;
		padding: 3px;
		border: 1px solid var(--line);
		border-radius: 999px;
	}
	.modes button {
		padding: 7px 14px;
		border-radius: 999px;
		color: var(--mute);
		letter-spacing: 0.01em;
		transition:
			color 0.15s,
			background-color 0.15s;
	}
	.modes button:hover {
		color: var(--ink);
	}
	.modes button[aria-pressed='true'] {
		background: var(--ink);
		color: var(--paper);
	}

	.tools {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
	}
	.pill,
	.round {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		height: 36px;
		border: 1px solid var(--line);
		border-radius: 999px;
		color: var(--mute);
		transition:
			color 0.15s,
			border-color 0.15s;
	}
	.pill {
		gap: 6px;
		padding: 0 13px 0 11px;
	}
	.round {
		width: 36px;
	}
	.pill:hover,
	.round:hover {
		color: var(--ink);
		border-color: var(--mute);
	}
	.pill[aria-pressed='true'] {
		color: var(--ink);
	}
	svg {
		width: 16px;
		height: 16px;
	}
	.heart {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.8;
	}
	.pill[aria-pressed='true'] .heart {
		fill: var(--acc);
		stroke: var(--acc);
	}
	.heart.beat {
		animation: thump 0.4s ease-out;
	}
	/* peaks ~80ms in, same as the ring and the letter kick */
	@keyframes thump {
		20% {
			transform: scale(1.25);
		}
	}
	.bpm {
		font-variant-numeric: tabular-nums;
	}
	.pill[aria-pressed='false'] .bpm {
		text-decoration: line-through;
	}

	@media (prefers-reduced-motion: reduce) {
		.heart.beat {
			animation: none;
		}
	}

	@media (max-width: 640px) {
		.bar {
			grid-template-columns: 1fr auto;
			row-gap: 12px;
		}
		.read {
			grid-row: 1;
		}
		.tools {
			grid-row: 1;
		}
		.modes {
			grid-row: 2;
			grid-column: 1 / -1;
			justify-self: center;
		}
		.modes button {
			padding: 7px 11px;
		}
	}
</style>
