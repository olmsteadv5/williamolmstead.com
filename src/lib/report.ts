// tiny error reporter. sends a short anonymous note (message, browser, screen size, page) to a cloudflare worker.
// the worker lives in workers/errors/; empty ENDPOINT turns reporting off
const ENDPOINT = 'https://williamolmstead-errors.olmsteadv5.workers.dev';
const MAX_PER_VISIT = 5;

let sent = 0;
const seen = new Set<string>();

export function report(kind: string, message: string, detail = '') {
	if (!ENDPOINT || sent >= MAX_PER_VISIT || typeof navigator === 'undefined') return;
	const key = kind + message;
	if (seen.has(key)) return;
	seen.add(key);
	sent++;
	const body = JSON.stringify({
		kind,
		message: String(message).slice(0, 300),
		detail: String(detail).slice(0, 600),
		page: location.pathname + location.hash,
		ua: navigator.userAgent,
		screen: `${innerWidth}x${innerHeight}@${devicePixelRatio}`
	});
	// text/plain keeps it a simple request, no preflight
	navigator.sendBeacon?.(ENDPOINT, new Blob([body], { type: 'text/plain' }));
}

// catch anything that slips through
export function watchErrors() {
	if (typeof window === 'undefined') return () => {};
	const onError = (e: ErrorEvent) =>
		report('error', e.message, `${e.filename}:${e.lineno}:${e.colno} ${e.error?.stack ?? ''}`);
	const onReject = (e: PromiseRejectionEvent) =>
		report('rejection', String(e.reason?.message ?? e.reason), e.reason?.stack ?? '');
	addEventListener('error', onError);
	addEventListener('unhandledrejection', onReject);
	return () => {
		removeEventListener('error', onError);
		removeEventListener('unhandledrejection', onReject);
	};
}
