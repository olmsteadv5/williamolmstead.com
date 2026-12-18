// receives error notes from williamolmstead.com and writes one line to the worker's logs.
// no ip, no cookies, nothing stored besides the log line
const ALLOWED = ['https://williamolmstead.com', 'http://localhost:5173'];

export default {
	async fetch(req) {
		const origin = req.headers.get('origin') ?? '';
		const cors = {
			'access-control-allow-origin': ALLOWED.includes(origin) ? origin : ALLOWED[0],
			'access-control-allow-methods': 'POST'
		};
		if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
		if (req.method !== 'POST' || !ALLOWED.includes(origin))
			return new Response(null, { status: 403 });

		const text = (await req.text()).slice(0, 4000);
		let note;
		try {
			note = JSON.parse(text);
		} catch {
			return new Response(null, { status: 400, headers: cors });
		}
		console.log(JSON.stringify({ at: new Date().toISOString(), ...note }));
		return new Response(null, { status: 204, headers: cors });
	}
};
