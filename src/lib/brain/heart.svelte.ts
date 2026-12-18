// shared pulse state. simulated for now, a live source just sets bpm (or calls beat() per real beat)
export const heart = $state({
	on: true,
	bpm: 64,
	trend: 1, // +1 if the last bpm change went up, -1 if down
	live: false,
	lastBeat: -Infinity // performance.now() of the latest beat
});

// use this for every bpm change, live data included, so the display knows which way to roll
export function setBpm(v: number) {
	v = Math.round(v);
	if (v === heart.bpm) return;
	heart.trend = v > heart.bpm ? 1 : -1;
	heart.bpm = v;
}

// simulated heart: drifts a beat or two now and then, pulled back toward 64
function wander() {
	if (Math.random() > 0.3) return;
	const pull = (64 - heart.bpm) * 0.25;
	setBpm(
		Math.min(
			74,
			Math.max(
				56,
				heart.bpm + Math.sign(Math.random() - 0.5 + pull * 0.2) * (1 + Math.round(Math.random()))
			)
		)
	);
}

const RING_MS = 780; // one ring per beat, slow enough to read as a travelling wave
let next = 0;

export function beat(now = performance.now()) {
	heart.lastBeat = now;
	if (!heart.live) wander();
	next = now + 60000 / heart.bpm;
}

// how long one wave takes. a fast heart gets a quicker wave, so one always finishes before the next beat
export function ringDuration() {
	return Math.min(RING_MS, (0.85 * 60000) / heart.bpm);
}

// everything that answers the heartbeat (letters, cut, dot, tab icon) peaks together,
// at the moment the wave reaches the brain's edge: halfway through the wave
export function beatPeakMs() {
	return ringDuration() * 0.5;
}

// call every frame; returns ring phase 0..1, or -1 when there's no ring
export function beatPhase(now: number) {
	if (!heart.on) return -1;
	if (!heart.live && now >= next) beat(now);
	const ph = (now - heart.lastBeat) / ringDuration();
	return ph >= 0 && ph <= 1 ? ph : -1;
}

// the shared kick: eases up to the peak (when the wave reaches the edge), then lets go
export function beatEnvelope(now: number) {
	const t = now - heart.lastBeat;
	if (!heart.on || t < 0) return 0;
	const T = beatPeakMs();
	const rise = 110;
	if (t < T - rise) return 0;
	if (t < T) {
		const x = (t - (T - rise)) / rise;
		return x * x * (3 - 2 * x);
	}
	const d = Math.exp(-(t - T) / 120);
	return d < 0.01 ? 0 : d;
}

// hold the simulated beats until a given time (startup waits for the brain to finish drawing)
export function holdBeats(until: number) {
	next = Math.max(next, until);
}
