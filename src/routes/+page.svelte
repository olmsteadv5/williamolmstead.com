<script lang="ts">
	import BrainViewer from '#lib/brain/BrainViewer.svelte';
</script>

<svelte:head>
	<title>William Olmstead</title>
	<meta
		name="description"
		content="William Olmstead. A dithered MRI brain you can turn and slice."
	/>
	<meta name="theme-color" content="#0e0f12" media="(prefers-color-scheme: dark)" />
	<meta name="theme-color" content="#f3f1ec" media="(prefers-color-scheme: light)" />
	<link rel="canonical" href="https://williamolmstead.com/" />

	<!-- link previews: imessage, slack, linkedin, x, discord -->
	<meta property="og:type" content="website" />
	<meta property="og:url" content="https://williamolmstead.com/" />
	<meta property="og:site_name" content="William Olmstead" />
	<meta property="og:title" content="William Olmstead" />
	<meta property="og:description" content="A dithered MRI brain you can turn and slice." />
	<meta property="og:image" content="https://williamolmstead.com/og.png" />
	<meta property="og:image:width" content="1200" />
	<meta property="og:image:height" content="630" />
	<meta
		property="og:image:alt"
		content="A dithered 3D brain in front of the name William Olmstead"
	/>
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content="William Olmstead" />
	<meta name="twitter:description" content="A dithered MRI brain you can turn and slice." />
	<meta name="twitter:image" content="https://williamolmstead.com/og.png" />
</svelte:head>

<BrainViewer />
