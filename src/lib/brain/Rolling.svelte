<script lang="ts">
	import { fly } from 'svelte/transition';
	import { cubicOut } from 'svelte/easing';

	// a number whose changed digits roll up (dir 1) or down (dir -1)
	let { value, dir = 1 }: { value: number; dir?: number } = $props();

	const reduced =
		typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
	const dur = reduced ? 0 : 320;
	const digits = $derived(String(value).split(''));
</script>

<span class="roll" aria-label={String(value)}>
	{#each digits as d, i (digits.length - i)}
		<span class="slot" aria-hidden="true">
			{#key d}
				<span
					class="dg"
					in:fly={{ y: 12 * dir, duration: dur, easing: cubicOut }}
					out:fly={{ y: -12 * dir, duration: dur, easing: cubicOut }}>{d}</span
				>
			{/key}
		</span>
	{/each}
</span>

<style>
	.roll {
		display: inline-flex;
		font-variant-numeric: tabular-nums;
	}
	/* old and new digit share one cell while they pass each other */
	.slot {
		display: inline-grid;
		overflow: hidden;
		height: 1.25em;
		line-height: 1.25em;
	}
	.dg {
		grid-area: 1 / 1;
	}
</style>
