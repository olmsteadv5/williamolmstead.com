<script lang="ts">
	import './layout.css';
	import type { LayoutProps } from './$types';
	// the two fonts on screen, fetched straight away so nothing flashes in a fallback
	import nameFont from '@fontsource-variable/familjen-grotesk/files/familjen-grotesk-latin-wght-normal.woff2?url';
	import rowFont from '@fontsource-variable/mona-sans/files/mona-sans-latin-wdth-normal.woff2?url';

	let { children }: LayoutProps = $props();
</script>

<svelte:head>
	<link rel="icon" type="image/svg+xml" href="/favicon.svg" />
	<link rel="icon" type="image/png" href="/favicon.png" />
	<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
	<link rel="preload" as="font" type="font/woff2" href={nameFont} crossorigin="anonymous" />
	<link rel="preload" as="font" type="font/woff2" href={rowFont} crossorigin="anonymous" />
</svelte:head>

{@render children()}
