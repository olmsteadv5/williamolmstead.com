import { browser } from '$app/env';

type Theme = 'light' | 'dark';

const NIGHT_FROM = 19;
const NIGHT_TO = 7;

function saved(): Theme | null {
	try {
		const t = localStorage.getItem('theme');
		return t === 'light' || t === 'dark' ? t : null;
	} catch {
		return null;
	}
}

// dark between NIGHT_FROM and NIGHT_TO, local time
function byClock(): Theme {
	const h = new Date().getHours();
	return h >= NIGHT_FROM || h < NIGHT_TO ? 'dark' : 'light';
}

function initial(): Theme {
	if (!browser) return 'light';
	const t = document.documentElement.dataset.theme;
	if (t === 'light' || t === 'dark') return t;
	return saved() ?? byClock();
}

export const theme = $state({ current: initial() });

function apply(t: Theme) {
	theme.current = t;
	document.documentElement.dataset.theme = t;
}

export function toggleTheme() {
	apply(theme.current === 'dark' ? 'light' : 'dark');
	try {
		localStorage.setItem('theme', theme.current);
	} catch {
		// private mode etc, fine
	}
}

// until someone picks a theme, keep following the clock (catches the page staying open past 7)
if (browser) {
	setInterval(() => {
		if (!saved() && byClock() !== theme.current) apply(byClock());
	}, 60_000);
}
