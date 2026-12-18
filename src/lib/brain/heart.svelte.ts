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

// call every frame; returns ring phase 0..1, or -1 when there's no ring
export function beatPhase(now: number) {
	if (!heart.on) return -1;
	if (!heart.live && now >= next) beat(now);
	// a fast heart gets a quicker ring, so one wave always finishes before the next beat
	const ringMs = Math.min(RING_MS, (0.85 * 60000) / heart.bpm);
	const ph = (now - heart.lastBeat) / ringMs;
	return ph >= 0 && ph <= 1 ? ph : -1;
}

// one shared beat envelope: quick rise, peaks ~70ms after the beat, gone by ~450ms
export function beatEnvelope(now: number) {
	const t = now - heart.lastBeat;
	if (!heart.on || t < 0 || t > 450) return 0;
	return t < 70 ? t / 70 : Math.exp(-(t - 70) / 110);
}

// hold the simulated beats until a given time (startup waits for the brain to finish drawing)
export function holdBeats(until: number) {
	next = Math.max(next, until);
}
