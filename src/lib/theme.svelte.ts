import { browser } from '$app/env';

type Theme = 'light' | 'dark';

function initial(): Theme {
	if (!browser) return 'light';
	const t = document.documentElement.dataset.theme;
	if (t === 'light' || t === 'dark') return t;
	return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export const theme = $state({ current: initial() });

export function toggleTheme() {
	theme.current = theme.current === 'dark' ? 'light' : 'dark';
	document.documentElement.dataset.theme = theme.current;
	try {
		localStorage.setItem('theme', theme.current);
	} catch {
		// private mode etc, fine
	}
}

// follow the OS setting until someone picks a theme
if (browser && !document.documentElement.dataset.theme) {
	matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
		if (!document.documentElement.dataset.theme) theme.current = e.matches ? 'dark' : 'light';
	});
}
