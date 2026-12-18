# tiny low-res copy of static/brain/data.json, loaded first so the page has a brain to show right away
import base64, gzip, json, sys

src = sys.argv[1] if len(sys.argv) > 1 else 'static/brain/data.json'
dst = sys.argv[2] if len(sys.argv) > 2 else 'static/brain/preview.json'
f = 4  # downsample factor per axis

d = json.load(open(src))
X, Y, Z = d['dims']
raw = gzip.decompress(base64.b64decode(d['vol']))  # RG pairs, x fastest
nx, ny, nz = -(-X // f), -(-Y // f), -(-Z // f)
out = bytearray(nx * ny * nz * 2)
for z in range(nz):
    for y in range(ny):
        for x in range(nx):
            r = g = n = 0
            for zz in range(z * f, min(Z, z * f + f)):
                for yy in range(y * f, min(Y, y * f + f)):
                    base = (yy * X + zz * X * Y) * 2
                    for xx in range(x * f, min(X, x * f + f)):
                        i = base + xx * 2
                        r += raw[i]
                        g += raw[i + 1]
                        n += 1
            o = (x + nx * (y + ny * z)) * 2
            out[o] = r // n
            out[o + 1] = g // n

prev = dict(dims=[nx, ny, nz], vox=d['vox'] * f, origin_mm=d['origin_mm'],
            vol=base64.b64encode(gzip.compress(bytes(out), 9)).decode())
json.dump(prev, open(dst, 'w'), separators=(',', ':'))
print(dst, prev['dims'], len(json.dumps(prev)), 'bytes')
