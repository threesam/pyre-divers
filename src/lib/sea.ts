import {
  type FieldBody,
  HEAD_PX,
  H_MIN,
  K,
  LANES,
  type Pose,
  R_START,
  TAU,
  dress,
  fieldSize,
  mulberry32,
} from './crowd';
export type SeaView = { cw: number; ch: number; dpr: number; fontPx: number };
export type SeaControls = {
  glDive: boolean;
  visible(on: boolean): void;
  release(): void;
  resize(view: SeaView): void;
};
export const contextOptions: WebGLContextAttributes = {
  alpha: true,
  antialias: false,
  premultipliedAlpha: true,
};
export type SeaMessage =
  | {
      type: 'start';
      canvas: OffscreenCanvas;
      view: SeaView;
      still: boolean;
      doDive: boolean;
    }
  | { type: 'resize'; view: SeaView }
  | { type: 'visible'; on: boolean }
  | { type: 'release' };
// ════════════════════════════════════════════════════════════════════════
// WebGL2: the field is a real particle sim (transform feedback, garden-style).
// The vortex is a steering force; "pyre" is a collision obstacle — bodies
// deflect off the letterforms, so the word stays carved out of the crowd.
// Per frame the CPU issues one update pass + two instanced draws.
// ════════════════════════════════════════════════════════════════════════
export function startSea(
  gl: WebGL2RenderingContext,
  initial: SeaView,
  still: boolean,
  doDive: boolean,
): SeaControls {
  let { cw, ch, dpr } = initial;
  let W = 0,
    H = 0,
    S = 0,
    Scss = 0;
  let seaVisible = true;
  let releaseAt = 0;
  const INK = [0x21 / 255, 0x26 / 255, 0x14 / 255]; // olive-black

  // ── flow model (shared by sim + fallback tuning): constant deceleration —
  // v² = V_E² + C2·(r − R_E), so every body sheds speed at one steady rate and
  // arrives at the disc edge moving at the disc's spin speed.
  const W_CORE = TAU / 24; // the disc's spin
  const V_RIM_W = (TAU / 70) * R_START; // angular pace anchor at the rim
  let R_CORE = 0.05,
    R_E = 0.046,
    V_E = 0.012,
    C2 = 0.02;
  function tune(fontDevPx: number) {
    R_CORE = (0.72 * fontDevPx) / S; // wide enough that the density ramp reads
    R_E = 0.92 * R_CORE;
    V_E = W_CORE * R_E;
    C2 = (V_RIM_W * V_RIM_W - V_E * V_E) / (R_START - R_E);
  }
  const speedN = (rn: number) =>
    Math.sqrt(Math.max(V_E * V_E + C2 * (rn - R_E), 0.25 * V_E * V_E));

  // field styles (physics-driven bodies)
  const field: FieldBody[] = [];
  function buildField() {
    if (field.length) {
      return;
    }
    const rand = mulberry32(777);
    const N = 6000; // dense enough that the carved letterforms stay crisp
    for (let i = 0; i < N; i++) {
      const dressed = dress({ lane: i % LANES, phi: 0, frac: 0 }, rand);
      dressed.frac = (i + 0.25 + rand() * 0.5) / N;
      field.push(dressed);
    }
  }

  buildField();
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = dbg
    ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
    : '';
  const soft = /swiftshader|llvmpipe|software|basic render/i.test(renderer);
  const N_F = field.length;
  const glDive = doDive && !soft; // scatter + gather need the live loop
  let gather = 0;
  let gatherArmed = glDive; // fires when releaseAt lands — the crowd follows him in

  const SIM_VS = `#version 300 es
    precision highp float;
    in vec2 a_position;
    in vec2 a_velocity;
    uniform vec2 u_res;        // css px
    uniform float u_dt;        // 60fps-frame units
    uniform vec2 u_center;
    uniform float u_Scss;
    uniform float u_VE;
    uniform float u_C2;
    uniform float u_RE;
    uniform float u_time;
    uniform float u_gather;
    out vec2 v_position;
    out vec2 v_velocity;
    const float K = ${K};

    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

    void main() {
      vec2 pos = a_position;
      vec2 vel = a_velocity;

      // steer toward the decelerating current (px per frame)
      vec2 rel = pos - u_center;
      float r = max(length(rel), 1e-3);
      float rn = r / u_Scss;
      vec2 radial = rel / r;
      vec2 tang = vec2(-radial.y, radial.x);
      // RANKINE VORTEX: a real whirlpool is a free vortex outside a core that
      // rotates as a solid body. Outside u_RE the deceleration law holds;
      // inside, omega goes constant so the crowd orbits as one mass instead of
      // whipping to infinite angular speed at the pinhole. The blend factor mixes the
      // two across a band, and the same factor tapers the spiral pitch to
      // zero — which is what stops everything draining into the middle and
      // lets the field settle at a steady density instead.
      float core = smoothstep(u_RE, u_RE * 2.4, rn);   // 0 in the core, 1 outside
      float vFree = sqrt(max(u_VE * u_VE + u_C2 * (rn - u_RE), 0.25 * u_VE * u_VE));
      float vSolid = (u_VE / max(u_RE, 1e-4)) * rn;    // omega * r
      float vmag = mix(vSolid, vFree, core);
      float vpf = vmag * u_Scss / 60.0;             // local current, px per frame
      // dive arrival: u_gather steepens the current's inward pitch and
      // over-drives it — the field vacuum-sucks toward the drain, then
      // relaxes into the steady vortex as gather decays to zero
      vec2 vdes = normalize(tang - radial * (K * core + u_gather)) * vpf * (1.0 + u_gather * 3.0);
      vel += (vdes - vel) * min(0.16 * u_dt, 1.0); // firm steering — the flow closes behind the letters
      // smooth per-body wander (not white noise — that made bodies twirl on their
      // axis): a gentle force whose direction eases to a new random heading every
      // ~1.5s, proportional to the local current. Wakes refill, headings stay calm.
      float id = float(gl_VertexID);
      float tt = u_time * 0.66;
      float ft = floor(tt), s = smoothstep(0.0, 1.0, fract(tt));
      vec2 n0 = vec2(hash(vec2(id, ft)),       hash(vec2(id + 7.0, ft)))       - 0.5;
      vec2 n1 = vec2(hash(vec2(id, ft + 1.0)), hash(vec2(id + 7.0, ft + 1.0))) - 0.5;
      vel += mix(n0, n1, s) * vpf * min(0.16 * u_dt, 1.0);

      pos += vel * u_dt;
      vel *= pow(0.97, u_dt); // bleed cursor impulse; steering re-energizes

      // only the rim escape remains — nothing is swallowed now, the core holds
      float rn2 = length(pos - u_center) / u_Scss;
      if (rn2 > 0.745) {
        float a = hash(pos + vel) * 6.2831853;
        vec2 dir = vec2(cos(a), sin(a));
        pos = u_center + dir * ${R_START} * u_Scss;
        vec2 t2 = vec2(-dir.y, dir.x);
        vel = normalize(t2 - dir * K) * sqrt(u_VE * u_VE + u_C2 * (${R_START} - u_RE)) * u_Scss / 60.0;
      }

      v_position = pos;
      v_velocity = vel;
      gl_Position = vec4(0.0);
    }`;

  const SIM_FS = `#version 300 es
    precision mediump float;
    out vec4 o;
    void main() { o = vec4(0.0); }`;

  const VS = `#version 300 es
    precision highp float;
    uniform vec2 uRes;      // device px
    uniform float uS;       // device px
    uniform float uDpr;
    uniform float uSpin;
    uniform float uFieldA;
    uniform float uRCORE;
    uniform float uRE;
    uniform float uSwimT;   // seconds — drives the gentle limb swim
    uniform float uSwim;    // 0 (reduced motion) or 1 — swim amplitude gate
    layout(location=0) in vec3 aTpl;  // segId, end(0|1), side(-1|1)
    layout(location=1) in vec4 aA;    // core: ang0, radFrac, 0, size · field: 0,0,0,size
    layout(location=2) in vec4 aB;    // core: rotC, rotS · field: cos(jit), sin(jit) · zw: armLen, legLen
    layout(location=3) in vec4 aC;    // armL dir, armR dir
    layout(location=4) in vec4 aD;    // legL dir, legR dir
    layout(location=5) in vec2 aPos;  // field only: css px (instanced, from the sim)
    layout(location=6) in vec2 aVel;  // field only
    out vec2 vLocal;
    out float vHalfLen;
    out float vHalfW;
    out float vHead;
    out float vFade;

    const float K = ${K};
    const float H_MIN = ${H_MIN};

    vec2 rot2(vec2 v, float a) {
      float c = cos(a), s = sin(a);
      return vec2(v.x * c - v.y * s, v.x * s + v.y * c);
    }

    void main() {
      // gentle swim: oscillate each limb a few degrees about its baked
      // pose. Phase from a stable per-instance attribute (aC) so the crowd
      // shimmers out of sync; amplitude gated by uSwim (0 = reduced motion).
      float swPhase = fract(sin(dot(aC.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
      float armSwim = 0.13 * sin(uSwimT * 1.6 + swPhase) * uSwim;       // ~7.5deg
      float legSwim = 0.07 * sin(uSwimT * 1.9 + swPhase + 1.7) * uSwim; // gentler flutter
      vec2 center;
      float h, cR, sR;
      vFade = 1.0;
      vec2 pC = aPos * uDpr;
      vec2 rel = pC - uRes * 0.5;
      float rn = max(length(rel), 1e-3) / uS;
      center = pC;
      h = max(0.052 * rn, H_MIN) * aA.w * uS;
      // head-first along the velocity, plus the personal jitter
      vec2 vdir = normalize(aVel + vec2(1e-5, 0.0));
      float c0 = -vdir.y, s0 = vdir.x;
      cR = c0 * aB.x - s0 * aB.y;
      sR = s0 * aB.x + c0 * aB.y;
      // The crowd stays fully opaque and goes solid at the drain. The tonal
      // ramp comes from DENSITY and SIZE alone, which is the only way the
      // middle ever actually fills.
      vFade = 1.0;
      vFade *= uFieldA;                    // dive arrival: hidden until the diver lands
      // No radial falloff here on purpose. Fading each body individually makes
      // every figure see-through, so overlapping limbs show through one
      // another and the crowd reads as stacked glass. The edges are veiled by
      // #splash::after instead — one translucent layer over the finished
      // crowd, which dims the field as a whole while each body stays solid.      }

      float w = max(uS * 0.0008, 0.09 * h);
      float halfW = w * 0.5 + 1.0;
      vHalfW = w * 0.5;

      int seg = int(aTpl.x + 0.5);
      vHead = seg == 5 ? 1.0 : 0.0;

      vec2 p0, p1;
      if      (seg == 0) { p0 = vec2(0.0, -0.21); p1 = vec2(0.0, 0.21); }
      else if (seg == 1) { p0 = vec2(0.0, -0.105); p1 = p0 + rot2(aC.xy,  armSwim) * aB.z; }
      else if (seg == 2) { p0 = vec2(0.0, -0.105); p1 = p0 + rot2(aC.zw, -armSwim) * aB.z; }
      else if (seg == 3) { p0 = vec2(0.0, 0.21);  p1 = p0 + rot2(aD.xy,  legSwim) * aB.w; }
      else if (seg == 4) { p0 = vec2(0.0, 0.21);  p1 = p0 + rot2(aD.zw, -legSwim) * aB.w; }
      else               { p0 = vec2(0.0, -0.32); p1 = p0; }

      mat2 R = mat2(cR, sR, -sR, cR);
      vec2 W0 = center + R * (p0 * h);
      vec2 W1 = center + R * (p1 * h);

      vec2 pos;
      if (seg == 5) {
        float headR = 0.11 * h;
        vHalfLen = headR;
        float ext = headR + halfW;
        vLocal = vec2(aTpl.z, aTpl.y * 2.0 - 1.0) * ext;
        pos = W0 + vLocal;
        if (h < float(${HEAD_PX})) pos = W0;
      } else {
        vec2 d = W1 - W0;
        float len = max(length(d), 1e-4);
        vec2 t = d / len;
        vec2 nrm = vec2(-t.y, t.x);
        vHalfLen = len * 0.5;
        float along = mix(-(vHalfLen + halfW), vHalfLen + halfW, aTpl.y);
        vLocal = vec2(along, aTpl.z * halfW);
        pos = (W0 + W1) * 0.5 + t * along + nrm * (aTpl.z * halfW);
      }
      gl_Position = vec4(pos.x / uRes.x * 2.0 - 1.0, 1.0 - pos.y / uRes.y * 2.0, 0.0, 1.0);
    }`;

  const FS = `#version 300 es
    precision highp float;
    uniform vec3 uInk;
    in vec2 vLocal;
    in float vHalfLen;
    in float vHalfW;
    in float vHead;
    in float vFade;
    out vec4 frag;
    void main() {
      float d;
      if (vHead > 0.5) {
        d = abs(length(vLocal) - vHalfLen);
      } else {
        vec2 q = vec2(max(abs(vLocal.x) - vHalfLen, 0.0), vLocal.y);
        d = length(q);
      }
      float a = (1.0 - smoothstep(vHalfW - 0.75, vHalfW + 0.75, d)) * vFade;
      if (a <= 0.001) discard;
      frag = vec4(uInk * a, a);
    }`;

  // Both throw rather than return null: startSea's caller catches and falls
  // back to Canvas2D, so a dead pipeline degrades instead of half-running.
  function compile(type: number, src: string): WebGLShader {
    const s = gl.createShader(type);
    if (!s) {
      throw new Error('page-fx: gl.createShader returned null');
    }
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(s) ?? 'shader compile failed');
    }
    return s;
  }
  function link(vs: string, fs: string, tf?: string[]): WebGLProgram {
    const p = gl.createProgram();
    if (!p) {
      throw new Error('page-fx: gl.createProgram returned null');
    }
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    if (tf) {
      gl.transformFeedbackVaryings(p, tf, gl.SEPARATE_ATTRIBS);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(p) ?? 'program link failed');
    }
    return p;
  }
  const simProg = link(SIM_VS, SIM_FS, ['v_position', 'v_velocity']);
  const prog = link(VS, FS);

  // template: 6 segments × two triangles
  const tpl: number[] = [];
  for (let seg = 0; seg < 6; seg++) {
    const c = [
      [0, -1],
      [0, 1],
      [1, -1],
      [1, 1],
    ];
    for (const i of [0, 1, 2, 2, 1, 3]) {
      tpl.push(seg, c[i][0], c[i][1]);
    }
  }
  const tplBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, tplBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(tpl), gl.STATIC_DRAW);

  function styleBuffer(
    list: Pose[],
    pack: (b: Pose, f: Float32Array, o: number) => void,
  ) {
    const f = new Float32Array(list.length * 16);
    let o = 0;
    for (const b of list) {
      pack(b, f, o);
      o += 4;
      f[o++] = b.cJ;
      f[o++] = b.sJ;
      f[o++] = b.arm;
      f[o++] = b.leg;
      f[o++] = b.aLx;
      f[o++] = b.aLy;
      f[o++] = b.aRx;
      f[o++] = b.aRy;
      f[o++] = b.lLx;
      f[o++] = b.lLy;
      f[o++] = b.lRx;
      f[o++] = b.lRy;
    }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, f, gl.STATIC_DRAW);
    return { buf, count: list.length };
  }
  // field style: jitter-oriented (cJ/sJ); core style: rail-oriented (cR/sR)
  const flowStyle = styleBuffer(field, (b, f, o) => {
    f[o + 3] = b.size;
  });

  // particle state (ping-pong)
  const posBufs = [gl.createBuffer(), gl.createBuffer()];
  const velBufs = [gl.createBuffer(), gl.createBuffer()];
  let active = 0;

  function seedParticles() {
    const P = new Float32Array(N_F * 2);
    const V = new Float32Array(N_F * 2);
    const cx = cw / 2,
      cy = ch / 2;
    // scatter until the crowd is released — a pre-release resize reseeds
    // scattered (the intro survives), a later one reseeds steady
    const scatter = glDive && !releaseAt;
    for (let i = 0; i < N_F; i++) {
      const b = field[i];
      // seed from near the pinhole outward. The old mapping started
      // at R_E, which left a literal hole in the middle that took seconds of
      // drift to fill — the crowd began further UP the funnel than it ends.
      // With the rankine core there is no drain, so wherever bodies are
      // seeded is where they stay: the distribution IS the artwork.
      // frac^1.9 crowds the middle, and the log-spiral angle below still
      // lays them on the arms.
      const R_IN = 0.002; // right to the pinhole — 0.012 left a bright eye
      const r0 = R_IN + (R_START - R_IN) * b.frac ** 1.9;
      let rn = r0 * (1 + b.drift);
      if (scatter) {
        // dive arrival: the steady field, displaced outward by a constant
        // offset and hidden until the solo diver lands. Released, everyone
        // travels the same distance home under u_gather — the wave pours in
        // from all sides and collapses INTO the steady distribution.
        rn = Math.min(0.74, rn + 0.22 + ((b.frac * 7.13) % 1) * 0.1);
      }
      // lane-seeded, so dress() has set off — see pathBody for the same note
      const ang = Math.log(R_START / r0) / K + (b.off ?? 0);
      const px = cx + Math.cos(ang) * rn * Scss;
      const py = cy + Math.sin(ang) * rn * Scss;
      P[i * 2] = px;
      P[i * 2 + 1] = py;
      const rel = [px - cx, py - cy];
      const r = Math.max(Math.hypot(rel[0], rel[1]), 1e-3);
      const tang = [-rel[1] / r, rel[0] / r];
      const rad = [rel[0] / r, rel[1] / r];
      // Seed to the SAME rankine profile the shader runs, tapering both the
      // pitch and the speed inside the core. Seeding centre bodies at
      // speedN's floor (0.5*V_E) launched them outward on frame one, which
      // is what kept re-opening the hole in the middle.
      const rnLocal = r / Scss;
      const coreMix = Math.min(
        1,
        Math.max(0, (rnLocal - R_E) / (R_E * 2.4 - R_E)),
      );
      const dx = tang[0] - rad[0] * (K * coreMix),
        dy = tang[1] - rad[1] * (K * coreMix);
      const dl = Math.hypot(dx, dy);
      const vLocal =
        coreMix * speedN(rnLocal) + (1 - coreMix) * (V_E / R_E) * rnLocal;
      const v = (vLocal * Scss) / 60;
      V[i * 2] = (dx / dl) * v;
      V[i * 2 + 1] = (dy / dl) * v;
    }
    for (let i = 0; i < 2; i++) {
      gl.bindBuffer(gl.ARRAY_BUFFER, posBufs[i]);
      gl.bufferData(gl.ARRAY_BUFFER, P, gl.DYNAMIC_COPY);
      gl.bindBuffer(gl.ARRAY_BUFFER, velBufs[i]);
      gl.bufferData(gl.ARRAY_BUFFER, V, gl.DYNAMIC_COPY);
    }
  }

  // VAOs — sim reads pos/vel (locations queried: that shader has no layouts);
  // render adds template + style + instanced state
  const sPosLoc = gl.getAttribLocation(simProg, 'a_position');
  const sVelLoc = gl.getAttribLocation(simProg, 'a_velocity');
  const simVaos = [gl.createVertexArray(), gl.createVertexArray()];
  for (let i = 0; i < 2; i++) {
    gl.bindVertexArray(simVaos[i]);
    gl.bindBuffer(gl.ARRAY_BUFFER, posBufs[i]);
    gl.enableVertexAttribArray(sPosLoc);
    gl.vertexAttribPointer(sPosLoc, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, velBufs[i]);
    gl.enableVertexAttribArray(sVelLoc);
    gl.vertexAttribPointer(sVelLoc, 2, gl.FLOAT, false, 0, 0);
  }
  function bindCommon(styleBuf: WebGLBuffer | null) {
    gl.bindBuffer(gl.ARRAY_BUFFER, tplBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, styleBuf);
    for (let loc = 1; loc <= 4; loc++) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 64, (loc - 1) * 16);
      gl.vertexAttribDivisor(loc, 1);
    }
  }
  const renderVaos = [gl.createVertexArray(), gl.createVertexArray()];
  for (let i = 0; i < 2; i++) {
    gl.bindVertexArray(renderVaos[i]);
    bindCommon(flowStyle.buf);
    gl.bindBuffer(gl.ARRAY_BUFFER, posBufs[i]);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(5, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, velBufs[i]);
    gl.enableVertexAttribArray(6);
    gl.vertexAttribPointer(6, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(6, 1);
  }

  // uniforms
  const sU: Record<string, WebGLUniformLocation | null> = {};
  for (const n of [
    'u_res',
    'u_dt',
    'u_center',
    'u_Scss',
    'u_VE',
    'u_C2',
    'u_RE',
    'u_time',
    'u_gather',
  ]) {
    sU[n] = gl.getUniformLocation(simProg, n);
  }
  const rU: Record<string, WebGLUniformLocation | null> = {};
  for (const n of [
    'uRes',
    'uS',
    'uDpr',
    'uSpin',
    'uFieldA',
    'uRCORE',
    'uRE',
    'uInk',
    'uSwimT',
    'uSwim',
  ]) {
    rU[n] = gl.getUniformLocation(prog, n);
  }
  // reduced motion → no limb swim (the amplitude uniform zeroes it out
  // in the shader; the vortex flow is the site's identity and stays)
  const swimOn = still ? 0 : 1;

  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);

  let spin = 0;
  // dive-arrival reveal ramps: 0 until the moment lands, then fade in
  const fadeIn = (at: number, ms: number) =>
    at ? Math.min((performance.now() - at) / ms, 1) : glDive ? 0 : 1;
  function step(dt: number) {
    gl.useProgram(simProg);
    gl.uniform2f(sU.u_res, cw, ch);
    gl.uniform1f(sU.u_dt, dt);
    gl.uniform2f(sU.u_center, cw / 2, ch / 2);
    gl.uniform1f(sU.u_Scss, Scss);
    gl.uniform1f(sU.u_VE, V_E);
    gl.uniform1f(sU.u_C2, C2);
    gl.uniform1f(sU.u_RE, R_E);
    gl.uniform1f(sU.u_time, performance.now() * 0.001);
    gl.uniform1f(sU.u_gather, gather);
    const out = 1 - active;
    gl.bindVertexArray(simVaos[active]);
    // Clear ARRAY_BUFFER before the feedback draw. Writing to a buffer that
    // is simultaneously bound to a non-feedback target is undefined, and both
    // seedParticles and the vao setup leave a pos/vel buffer bound there when
    // they finish — the very buffers this is about to write. Unbinding here
    // rather than after each of them means no future caller can reopen it.
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, posBufs[out]);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 1, velBufs[out]);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, N_F);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 1, null);
    active = out;
  }

  function draw() {
    gl.useProgram(prog);
    gl.viewport(0, 0, W, H);
    gl.uniform2f(rU.uRes, W, H);
    gl.uniform1f(rU.uS, S);
    gl.uniform1f(rU.uDpr, dpr);
    gl.uniform1f(rU.uSpin, spin);
    gl.uniform1f(rU.uFieldA, fadeIn(releaseAt, 150));
    gl.uniform1f(rU.uRCORE, R_CORE);
    gl.uniform1f(rU.uRE, R_E);
    gl.uniform3fv(rU.uInk, INK);
    gl.uniform1f(rU.uSwimT, performance.now() * 0.001);
    gl.uniform1f(rU.uSwim, swimOn);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindVertexArray(renderVaos[active]);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, N_F);
    gl.bindVertexArray(null);
  }

  let seededW = 0;
  function fit(view: SeaView) {
    ({ cw, ch, dpr } = view);
    W = Math.round(cw * dpr);
    gl.canvas.width = W;
    H = Math.round(ch * dpr);
    gl.canvas.height = H;
    S = fieldSize(W, H);
    Scss = S / dpr;
    tune(view.fontPx * dpr);
    // reseed only on real width changes (rotation, window resize) — iOS scroll
    // collapses browser chrome and fires height-only resizes; resetting the
    // crowd for those reads as a glitch. The current re-centers bodies itself.
    if (cw !== seededW) {
      seedParticles();
      seededW = cw;
    }
  }

  fit(initial);
  draw();

  if (!still && !soft) {
    let last = performance.now();
    const loop = (now: number) => {
      if (!seaVisible) {
        last = now;
        requestAnimationFrame(loop);
        return;
      }
      const dt = Math.min((now - last) / 16.67, 3); // 60fps-frame units
      last = now;
      step(dt);
      spin += (W_CORE * dt) / 60;
      if (gatherArmed && releaseAt) {
        gather = 1.4; // the vacuum — released with the crowd
        gatherArmed = false;
      }
      if (gather) {
        // crash, then ease: strong suction carries the displaced field
        // its constant offset home (~1.9s), then hands off to the
        // steady current — the intro ends exactly where a plain load
        // lives, because the wave IS the steady field displaced
        gather = Math.max(0, gather - ((gather > 0.5 ? 2.2 : 0.35) * dt) / 60);
      }
      draw();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  return {
    glDive,
    release() {
      releaseAt = performance.now();
    },
    visible(on) {
      seaVisible = on;
    },
    resize(view) {
      fit(view);
      draw();
    },
  };
}
