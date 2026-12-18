export const vertex = `#version 300 es
in vec2 a;
void main() { gl_Position = vec4(a, 0., 1.); }`;

// raymarch the volume, peel at the cut plane, dither to two inks
export const fragment = `#version 300 es
precision highp float;
precision highp sampler3D;

uniform sampler3D uVol;
uniform vec3 uH, uDims, uR, uU, uF, uInk, uPaper, uBS;
uniform vec2 uRes;
uniform float uScale, uBeat, uDark;
uniform vec4 uPl;
out vec4 o;

// 8x8 bayer threshold
float bay(ivec2 p) {
  int x = p.x & 7, y = p.y & 7, a = x ^ y;
  int v = ((a & 1) << 5) | ((y & 1) << 4) | ((a & 2) << 2) | ((y & 2) << 1) | ((a & 4) >> 1) | ((y & 4) >> 2);
  return (float(v) + .5) / 64.;
}
vec2 S(vec3 p) { return texture(uVol, p / (2. * uH) + .5).rg; }
float G(vec3 p) { return texture(uVol, p / (2. * uH) + .5).g; }
bool K(vec3 p) { return dot(p, uPl.xyz) <= uPl.w; }

void main() {
  vec2 uv = gl_FragCoord.xy / uRes * 2. - 1.;
  uv.x *= uRes.x / uRes.y;
  vec3 ro = -uF * 2. + uR * uv.x * uScale + uU * uv.y * uScale, rd = uF;
  vec3 iv = 1. / rd, a0 = (-uH - ro) * iv, a1 = (uH - ro) * iv, mn = min(a0, a1), mx = max(a0, a1);
  float tn = max(max(mn.x, mn.y), mn.z), tf = min(min(mx.x, mx.y), mx.z);
  int kind = 0;
  vec3 hp;
  if (tf > tn) {
    float dt = .6 / max(max(uDims.x, uDims.y), uDims.z), t = tn;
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
          if (G(pp) > .5) { hp = pp; kind = 2; break; }
        }
        if (G(p) > .5) {
          float a = t - dt, b = t;
          for (int j = 0; j < 5; j++) {
            float m = .5 * (a + b);
            vec3 q = ro + rd * m;
            if (K(q) && G(q) > .5) b = m; else a = m;
          }
          hp = ro + rd * b;
          kind = 1;
          break;
        }
      }
      pr = !k;
      t += dt;
    }
  }
  if (kind == 0) { o = vec4(uPaper, 1.); return; }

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

  // heartbeat ring spreading out from the brainstem
  if (uBeat >= 0.) {
    float rr = length(hp - uBS);
    lum += .28 * (1. - uBeat) * exp(-pow((rr - uBeat * 1.05) / .05, 2.));
  }

  float dens = uDark > .5 ? .06 + .88 * lum : 1. - .86 * lum;
  o = vec4(dens > bay(ivec2(gl_FragCoord.xy)) ? uInk : uPaper, 1.);
}`;
