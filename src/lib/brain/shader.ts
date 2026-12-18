export const vertex = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0., 1.); }`;

// raymarch shared by the brain pass and the low-res mask pass
const march = `
precision highp float;
precision highp sampler3D;

uniform sampler3D uVol;
uniform vec3 uH, uDims, uR, uU, uF;
uniform vec2 uRes;
uniform float uScale, uStep; // uStep > 1 = coarser march on slow devices
uniform float uSquash; // overscroll: >0 squashes the brain against the limit, <0 stretches it
uniform vec4 uPl;

float G(vec3 p) { return texture(uVol, p / (2. * uH) + .5).g; }
bool K(vec3 p) { return dot(p, uPl.xyz) <= uPl.w; }

// 0 = miss, 1 = outer surface, 2 = cut face
int march(out vec3 hp) {
  vec2 uv = gl_FragCoord.xy / uRes * 2. - 1.;
  uv.x *= uRes.x / uRes.y;
  uv.y *= 1. + uSquash;
  uv.x *= 1. - uSquash * .5;
  vec3 ro = -uF * 2. + uR * uv.x * uScale + uU * uv.y * uScale, rd = uF;
  vec3 iv = 1. / rd, a0 = (-uH - ro) * iv, a1 = (uH - ro) * iv, mn = min(a0, a1), mx = max(a0, a1);
  float tn = max(max(mn.x, mn.y), mn.z), tf = min(min(mx.x, mx.y), mx.z);
  hp = vec3(0);
  if (tf <= tn) return 0;
  float dt = .6 * max(uStep, 1.) / max(max(uDims.x, uDims.y), uDims.z), t = tn;
  bool pr = false;
  for (int i = 0; i < 600; i++) {
    if (t > tf) break;
    vec3 p = ro + rd * t;
    bool k = K(p);
    if (k) {
      // just crossed the plane: is there tissue right on the cut face?
      if (pr) {
        float dn = dot(rd, uPl.xyz);
        float tp = abs(dn) > 1e-5 ? (uPl.w - dot(ro, uPl.xyz)) / dn : t;
        vec3 pp = ro + rd * clamp(tp, t - dt, t);
        if (G(pp) > .5) { hp = pp; return 2; }
      }
      if (G(p) > .5) {
        float a = t - dt, b = t;
        for (int j = 0; j < 5; j++) {
          float m = .5 * (a + b);
          vec3 q = ro + rd * m;
          if (K(q) && G(q) > .5) b = m; else a = m;
        }
        hp = ro + rd * b;
        return 1;
      }
    }
    pr = !k;
    t += dt;
  }
  return 0;
}
`;

// 1 where the ray hits kept tissue, 0 elsewhere
export const maskFragment = `#version 300 es
${march}
out vec4 o;
void main() {
  vec3 hp;
  o = vec4(march(hp) > 0 ? 1. : 0., 0., 0., 1.);
}`;

// one direction of a separable gaussian
export const blurFragment = `#version 300 es
precision highp float;
uniform sampler2D uSrc;
uniform vec2 uStep;
uniform vec4 uChan;
uniform float uSigma;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / vec2(textureSize(uSrc, 0));
  int r = int(ceil(uSigma * 3.));
  float s = 0., w = 0.;
  for (int i = -48; i <= 48; i++) {
    if (i < -r || i > r) continue;
    float k = exp(-float(i * i) / (2. * uSigma * uSigma));
    s += k * dot(texture(uSrc, uv + uStep * float(i)), uChan);
    w += k;
  }
  o = vec4(s / w, 0., 0., 1.);
}`;

// the dithered brain into its own low-res target; alpha 0 where there's no tissue
export const fragment = `#version 300 es
${march}
uniform vec3 uPulseFrom; // the brain's middle; the beat spreads out from it across the screen
uniform float uPulseCut; // 1 when sliced: the beat starts at the cut's rim instead
uniform float uBeat, uDark;
uniform vec4 uProbe; // xyz: where you clicked, w: ring phase or -1
uniform float uSettle, uSeed; // cut face: 0 = dots scattered while slicing, 1 = settled
uniform vec4 uCursor; // xy: resting cursor in this buffer's px, z: field strength 0..1, w: field radius px
out vec4 o;

// 8x8 bayer threshold
float bay(ivec2 p) {
  int x = p.x & 7, y = p.y & 7, a = x ^ y;
  int v = ((a & 1) << 5) | ((y & 1) << 4) | ((a & 2) << 2) | ((y & 2) << 1) | ((a & 4) >> 1) | ((y & 4) >> 2);
  return (float(v) + .5) / 64.;
}
vec2 S(vec3 p) { return texture(uVol, p / (2. * uH) + .5).rg; }

void main() {
  vec3 hp;
  int kind = march(hp);
  if (kind == 0) { o = vec4(0.); return; }

  float lum;
  if (kind == 1) {
    vec3 e = 2. * uH / uDims;
    vec3 g = vec3(
      G(hp + vec3(e.x, 0, 0)) - G(hp - vec3(e.x, 0, 0)),
      G(hp + vec3(0, e.y, 0)) - G(hp - vec3(0, e.y, 0)),
      G(hp + vec3(0, 0, e.z)) - G(hp - vec3(0, 0, e.z)));
    vec3 n = -normalize(g + 1e-6);
    vec3 lv = normalize(-uF * .7 + uU * .6 - uR * .35);
    float df = max(dot(n, lv), 0.);
    lum = .1 + .8 * df + .12 * pow(max(dot(reflect(-lv, n), -uF), 0.), 12.);
  } else {
    lum = .03 + .97 * smoothstep(.12, .95, S(hp).r);
  }

  // a resting cursor holds a little force field: the heartbeat slows and bends around it,
  // and the dots under it stay calm
  float shield = 1.;
  float bend = 0.;
  if (uCursor.z > 0. && kind == 1) {
    float d = length(gl_FragCoord.xy - uCursor.xy);
    float R = uCursor.w;
    bend = exp(-d * d / (R * R)) * uCursor.z;
    shield = 1. - .9 * uCursor.z * exp(-d * d / (R * R * .3));
  }

  // heartbeat ring from behind the brain, washing over the outer surface only, never the cut face.
  // the name still kicks on every beat, so you feel it even when the shell is cut away
  if (uBeat >= 0. && kind == 1) {
    // distance across the screen from the brain's middle (depth ignored), so each beat reads as a ring
    // travelling out over the surface to the edges instead of every point lighting at once
    vec3 v = hp - uPulseFrom;
    float rr = length(v - uF * dot(v, uF));
    // sliced: distance back from the cut plane, so the wave starts at the cut's rim and runs out over the shell
    if (uPulseCut > .5) rr = uPl.w - dot(hp, uPl.xyz);
    rr += bend * .2;
    // reaches the brain's edge about halfway through, when the letters and everything else kick
    float front = uBeat * .95;
    float band = exp(-pow((rr - front) / .045, 2.));
    // a soft wake just behind the front so it reads as a wave, not a line
    float tail = smoothstep(front - .16, front, rr) * step(rr, front) * .35;
    // strongest as it reaches the brain's outline (~45% through), then it carries on out into the letters
    float amp = pow(sin(3.14159 * pow(uBeat, .87)), 1.2);
    lum += .4 * amp * (band + tail) * shield;
  }
  // a ring from wherever you clicked, outer surface only like the heartbeat
  if (uProbe.w >= 0. && kind == 1) {
    float rr = length(hp - uProbe.xyz);
    lum += .4 * (1. - uProbe.w) * exp(-pow((rr - uProbe.w * 1.4) / .07, 2.));
  }

  float dens = uDark > .5 ? .06 + .88 * lum : 1. - .86 * lum;
  float th = bay(ivec2(gl_FragCoord.xy));
  // while slicing, the fresh cut face is loose random dots that fall into the ordered pattern once you stop
  if (kind == 2 && uSettle < 1.) {
    // integer hash with the seed mixed in, so a new seed is a whole new pattern rather than the old one shifted
    uvec2 ip = uvec2(gl_FragCoord.xy);
    uint h = ip.x * 1973u + ip.y * 9277u + uint(uSeed) * 26699u + 1u;
    h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15; h *= 0x846ca68bu; h ^= h >> 16;
    float rnd = float(h) / 4294967295.;
    th = mix(rnd, th, uSettle * uSettle);
  }
  // r: dithered ink bit, g: raw ink density for the ascii wake, a: hit
  o = vec4(dens > th ? 1. : 0., clamp(dens, 0., 1.), 0., 1.);
}`;

// full-res pass: crisp brain dots on top, smooth lensed name behind
export const compositeFragment = `#version 300 es
precision highp float;
uniform sampler2D uBrain, uField, uName, uGapField, uWake, uGlyphs;
uniform vec3 uInk, uPaper;
uniform vec2 uRes, uBrainRes;
uniform vec2 uSqueeze; // x: extra pull right at the outline (px), y: how fast it falls off (px)
uniform float uLensSigma; // blur of the lens field in px, to turn it back into a distance from the outline
uniform float uLens, uGapLevel, uNameOpacity, uFringe, uDpr, uCell, uPull, uGlyphN, uNameWake;
uniform vec2 uBoot; // x: how far the ascii brain has typed in, y: how much of it is still ascii
uniform float uNameIn; // 0..1, the name bleeding in on first load
uniform vec3 uMouse; // cursor over the name, css px, and how strongly the letters lean toward it
uniform vec4 uImpact; // where the cursor hit the brain (css px), ring phase 0..1 or -1, strength
// the heartbeat wave carried out into the letters: same front, same timing as on the brain
uniform vec3 uCR, uCU; // camera right / up
uniform vec4 uCPl; // cut plane
uniform float uCScale, uRipple;
uniform vec2 uWave; // x: beat phase 0..1 or -1, y: 1 when the wave starts from the cut
uniform vec3 uSpin; // fast drag rotation: screen direction and how much the rim turns to ascii
// theme flood: x = front (0..~1.3), y = 1 while flooding; the old palette outside the front
uniform vec2 uFlood;
uniform vec3 uInkOld, uPaperOld;
// which theme the brain buffer was drawn in, and which theme each side of the flood is
uniform float uBufDark, uNewDark, uOldDark;
out vec4 o;

float hash(vec2 c) { return fract(sin(dot(c, vec2(12.9898, 78.233))) * 43758.5453); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3. - 2. * f);
  return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
}
float bay(ivec2 p) {
  int x = p.x & 7, y = p.y & 7, a = x ^ y;
  int v = ((a & 1) << 5) | ((y & 1) << 4) | ((a & 2) << 2) | ((y & 2) << 1) | ((a & 4) >> 1) | ((y & 4) >> 2);
  return (float(v) + .5) / 64.;
}

// this pixel's palette, and whether the brain buffer's dots need reading the other way round
vec3 INK, PAPER;
bool FLIP;

// one ascii cell: glyph picked by the shading under it (d = ink density), keeping the cell's overall tone
vec3 glyphD(vec2 pc, float d) {
  bool inv = d > .5;
  // lean toward heavier glyphs so they actually read
  float t = clamp((inv ? (1. - d) * 2. : d * 2.) * 1.5 + .3, 0., 1.);
  float gi = min(floor(t * uGlyphN), uGlyphN - 1.);
  vec2 f = fract(pc / uCell);
  float cov = texture(uGlyphs, vec2((gi + f.x) / uGlyphN, 1. - f.y)).a;
  return inv ? mix(INK, PAPER, cov) : mix(PAPER, INK, cov);
}
vec3 glyph(vec2 pc, vec4 bc) { return glyphD(pc, FLIP ? 1. - bc.g : bc.g); }

void main() {
  vec2 uv = gl_FragCoord.xy / uRes;
  vec2 css = gl_FragCoord.xy / uDpr;
  bool hide = false;

  // theme flood: the new palette spreads out from the brain with a ragged edge; the edge itself is ascii
  INK = uInk;
  PAPER = uPaper;
  bool fresh = true;
  float floodBand = -1.;
  if (uFlood.y > 0.) {
    vec2 mid = uRes / uDpr * .5;
    float r = length(css - mid) / length(mid) + (vnoise(css / 60.) - .5) * .22;
    fresh = r < uFlood.x;
    floodBand = uFlood.x - r;
    if (!fresh) {
      INK = uInkOld;
      PAPER = uPaperOld;
    }
  }
  FLIP = (fresh ? uNewDark : uOldDark) != uBufDark;
  if (floodBand >= 0. && floodBand < .085) {
    vec2 cell = floor(css / uCell);
    vec2 cc = (cell + .5) * uCell;
    vec4 bc = texture(uBrain, cc * uDpr / uRes);
    float d;
    if (bc.a > .5) d = FLIP ? 1. - bc.g : bc.g;
    else {
      vec2 q = cc * uDpr / uRes;
      d = texture(uName, vec2(q.x, 1. - q.y)).a > .5 ? .85 : .12;
    }
    o = vec4(glyphD(css, d), 1.);
    return;
  }

  // the cursor landing on the brain dents it: dots pulled in toward the spot, a ripple running out
  vec2 dent = vec2(0.);
  float pool = 0.;
  if (uImpact.z >= 0.) {
    vec2 dv = css - uImpact.xy;
    float d = length(dv);
    float ph = uImpact.z;
    float R = 26. + ph * 70.;
    float amp = uImpact.w * (1. - ph) * (1. - ph) *
      (7. * exp(-d * d / (R * R)) + 4. * exp(-pow((d - ph * 130.) / 14., 2.)));
    if (d > .01) dent = dv / d * amp;
    // a little ink pools in the middle of the dent and drains away
    pool = .3 * uImpact.w * (1. - ph) * (1. - ph) * exp(-d * d / 160.);
  }

  // boot: the brain types in as ascii from the center out, then each cell resolves into dither
  if (uBoot.y > 0.) {
    vec2 cell = floor(css / uCell);
    vec2 cc = (cell + .5) * uCell;
    vec4 bc = texture(uBrain, cc * uDpr / uRes);
    vec2 mid = uRes / uDpr * .5;
    // grows out from the center; a little jitter keeps the front from being a perfect circle
    float order = length(cc - mid) / length(mid) * .92 + hash(cell) * .08;
    if (order >= 1. - uBoot.y) {
      if (order < uBoot.x && bc.a > .5) {
        o = vec4(glyph(css, bc), 1.);
        return;
      }
      // not typed yet, or an edge pixel of a cell that isn't brain: no brain here for now
      hide = true;
    }
  }

  float Mf = texture(uField, uv).r;

  // fast spins: the brain's rim breaks into ascii, smeared the way it's turning, and snaps back as it slows
  if (uSpin.z > .02 && !hide) {
    float rim = smoothstep(.5, .58, Mf) * (1. - smoothstep(.68, .86, Mf));
    if (rim > 0.) {
      vec2 pc = css - uSpin.xy * rim * uSpin.z * 14.;
      vec2 cell = floor(pc / uCell);
      if (rim * uSpin.z > .12 + .6 * hash(cell)) {
        vec4 bc = texture(uBrain, (cell + .5) * uCell * uDpr / uRes);
        if (bc.a > .5) {
          o = vec4(glyph(pc, bc), 1.);
          return;
        }
      }
    }
  }

  // ascii wake: where the cursor passed, brain cells turn into glyphs dragged along its path
  vec4 wk = texture(uWake, uv);
  float w = wk.r;
  if (w > .02 && !hide) {
    vec2 vel = wk.gb * 2. - 1.;
    // near the outline the trail slides along the edge and gets pressed in a little, instead of cutting across
    vec2 fe = 1.5 / vec2(textureSize(uField, 0));
    vec2 fg = vec2(
      texture(uField, uv + vec2(fe.x, 0)).r - texture(uField, uv - vec2(fe.x, 0)).r,
      texture(uField, uv + vec2(0, fe.y)).r - texture(uField, uv - vec2(0, fe.y)).r);
    if (length(fg) > 1e-5) {
      vec2 n = normalize(fg);
      float edge = smoothstep(.12, .5, Mf) * (1. - smoothstep(.5, .9, Mf));
      vel -= n * dot(vel, n) * edge * .85;
      vel += n * edge * length(vel) * .35;
    }
    // springy: as the trail fades the glyphs swing back past rest before settling
    float sw = w * (1. - 2.2 * (1. - w));
    vec2 pc = css + dent - vel * uPull * sw;
    vec2 cell = floor(pc / uCell);
    // each cell flips at its own level, so the trail dissolves unevenly
    if (w > .12 + .55 * hash(cell)) {
      vec4 bc = texture(uBrain, (cell + .5) * uCell * uDpr / uRes);
      if (bc.a > .5) {
        o = vec4(glyph(pc, bc), 1.);
        return;
      }
    }
  }

  vec2 bq = (gl_FragCoord.xy + dent * uDpr) / uRes;
  vec4 b = texture(uBrain, bq);
  if (b.a > .5 && !hide) {
    float bit = b.r;
    // pooled ink: re-dither this dot with a little extra ink (in the buffer's own terms, flipped below)
    if (pool > .002) bit = b.g + (FLIP ? -pool : pool) > bay(ivec2(floor(bq * uBrainRes))) ? 1. : 0.;
    if (FLIP) bit = 1. - bit;
    o = vec4(mix(PAPER, INK, bit), 1.);
    return;
  }

  float M = Mf;
  vec2 e = 1.5 / vec2(textureSize(uField, 0));
  vec2 g = vec2(
    texture(uField, uv + vec2(e.x, 0)).r - texture(uField, uv - vec2(e.x, 0)).r,
    texture(uField, uv + vec2(0, e.y)).r - texture(uField, uv - vec2(0, e.y)).r);
  vec2 dir = length(g) > 1e-6 ? normalize(g) : vec2(0);
  // pull samples from toward the brain, so letters bulge outward near the edge
  vec2 off = uLens * dir * smoothstep(0., .5, M) * (1. - M);
  // ...and right at the outline they get squeezed hard, pulled in from behind the brain, so strokes bend
  // to run along the edge like they're wrapping round its weight instead of being cut off by the gap
  float dOut = uLensSigma * sqrt(max(0., -2. * log(max(2. * min(M, .5), 1e-4)))) * .8;
  vec2 bendOff = off;
  off += uSqueeze.x * dir * exp(-dOut / uSqueeze.y);
  // letters under the cursor swell toward it, like a soft magnifier
  if (uMouse.z > 0.) {
    vec2 dm = uMouse.xy - css;
    off += dm * uDpr * uMouse.z * .2 * exp(-dot(dm, dm) / (85. * 85.));
  }
  // the heartbeat: the brain's wave keeps going out through the name and bends each letter as the front
  // passes it. distance is measured exactly like on the brain (across the screen from the middle, or back
  // from the cut), so the two can't drift apart
  if (uWave.x >= 0.) {
    float aspect = uRes.x / uRes.y;
    vec3 p3 = (uCR * ((uv.x * 2. - 1.) * aspect) + uCU * (uv.y * 2. - 1.)) * uCScale;
    float rr;
    vec2 away;
    if (uWave.y > .5) {
      float sd = uCPl.w - dot(p3, uCPl.xyz);
      rr = abs(sd);
      away = -sign(sd) * vec2(dot(uCR, uCPl.xyz), dot(uCU, uCPl.xyz));
    } else {
      rr = length(p3);
      away = css - uRes / uDpr * .5;
    }
    away = length(away) > 1e-4 ? normalize(away) : vec2(0.);
    float front = uWave.x * .95;
    float ring = exp(-pow((rr - front) / .06, 2.)) * pow(sin(3.14159 * pow(uWave.x, .87)), 1.2);
    // only the bits of letters right up against the brain give a little, the rest stays put
    float near = smoothstep(.22, .48, M);
    off -= away * ring * near * uRipple * uDpr;
  }
  // the hover trail drags the letters a little too, and a dent shoves them back
  off -= (wk.gb * 2. - 1.) * wk.r * uNameWake;
  off -= dent * uDpr * 1.4;
  // lens-like color split along bent edges: many taps spread from red (pushed further)
  // to blue (pushed less), each weighted by a broad smooth hue so the bands blend into one gradient
  vec3 a;
  float spread = length(bendOff) * uFringe;
  if (spread < .25) {
    vec2 q = (gl_FragCoord.xy + off) / uRes;
    a = vec3(texture(uName, vec2(q.x, 1. - q.y)).a);
  } else {
    vec3 acc = vec3(0.), wsum = vec3(0.);
    for (int i = 0; i < 16; i++) {
      float t = (float(i) + .5) / 16.;
      vec3 w = exp(-pow((vec3(t) - vec3(.15, .5, .85)) / .3, vec3(2.)));
      vec2 q = (gl_FragCoord.xy + off + bendOff * uFringe * (1. - 2. * t)) / uRes;
      acc += w * texture(uName, vec2(q.x, 1. - q.y)).a;
      wsum += w;
    }
    a = acc / wsum;
  }
  // first load: the name bleeds in like ink soaking into paper, from the middle out, with a ragged edge
  if (uNameIn < 1.) {
    vec2 mid = uRes / uDpr * .5;
    float r = length(css - mid) / length(mid);
    float n = vnoise(css / 70.) * .65 + vnoise(css / 16.) * .35;
    float front = uNameIn * 1.45 - .25;
    a *= 1. - smoothstep(front - .05, front, r * .8 + n * .35);
  }
  // thin empty gap that hugs the outline, dips included
  float gp = texture(uGapField, uv).r;
  a *= (1. - smoothstep(uGapLevel * .7, uGapLevel, gp)) * uNameOpacity;
  o = vec4(mix(PAPER, INK, a), 1.);

}`;

// cursor wake: r = strength, gb = motion direction. decays each frame, stamped along the cursor's path
export const wakeFragment = `#version 300 es
precision highp float;
uniform sampler2D uPrev;
uniform vec2 uA, uB, uVel;
uniform float uDecay, uReach, uDiv, uOn;
out vec4 o;

float seg(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  float t = clamp(dot(p - a, ab) / max(dot(ab, ab), 1e-6), 0., 1.);
  return length(p - a - ab * t);
}

void main() {
  vec4 pr = texture(uPrev, gl_FragCoord.xy / vec2(textureSize(uPrev, 0)));
  // the subtraction keeps 8-bit values from getting stuck just above zero
  float I = max(pr.r * uDecay - .004, 0.);
  vec2 v = pr.gb * 2. - 1.;
  if (uOn > .5) {
    float s = 1. - smoothstep(uReach * .3, uReach, seg(gl_FragCoord.xy * uDiv, uA, uB));
    if (s > 0.) {
      v = mix(v, uVel, s);
      I = max(I, s);
    }
  }
  if (I <= 0.) v = vec2(0.);
  o = vec4(I, v * .5 + .5, 1.);
}`;
