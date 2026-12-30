// the page's moving parts. Runs once on mount; the landing never unmounts,
// so there is no teardown yet.
//
// Three systems share one stick-figure model (see Pose): the WebGL2 swarm on
// screen one, its Canvas2D fallback, and the risers on screen two. Every body
// is "dressed" once — pose baked into cos/sin pairs — then drawn by whichever
// renderer owns it.
import {
  HEAD_PX,
  H_MIN,
  LANES,
  OMEGA,
  PHI_T,
  type Pose,
  type SpiralBody,
  TAU,
  dress,
  fieldSize,
  mulberry32,
} from './crowd';
import {
  type SeaControls,
  type SeaMessage,
  type SeaView,
  contextOptions,
  startSea,
} from './sea';
import { rememberJoined, signupTracker, subscribeFlow } from './subscribe';
import { motion } from '#lib/motion.svelte.ts';

/** The loose heap at the spiral's mouth (2D fallback only). */
type PileBody = Pose & { a: number; r: number };

/** A riser on screen two: a body that climbs out of the flame. */
interface Riser extends Pose {
  col: string;
  fan: number;
  noisePh: number;
  x: number;
  y: number;
  px: number;
  v: number;
  waiting: boolean;
  hcR: number;
  hsR: number;
  swayPh: number;
  swayA: number;
  swimPh: number;
}

/** An ember drifting up beside the risers (desktop only). */
interface Fleck {
  x: number;
  y: number;
  v: number;
  drift: number;
  r: number;
  ph: number;
  warm: number;
}

/** A hand-wobbled stone at the flame's mouth. */
interface Rock {
  /** offset from FLAME_X, in viewport HEIGHTS (see ROCKS) */
  dx: number;
  cy: number;
  pts: [number, number][];
}

/** One WAAPI keyframe: [offset, transform, easingToNext?, opacity?]. */
type Frame = [number, string, (string | undefined)?, (number | undefined)?];

/** Leg rotations for one beat of the dive: thigh/shin, left and right. */
interface LegPose {
  thL: number;
  shL: number;
  thR: number;
  shR: number;
}
/** Arm rotations for one beat: upper/fore, left and right. */
interface ArmPose {
  aL: number;
  fL: number;
  aR: number;
  fR: number;
}

/** Required element, or a loud failure — these all ship in +page.svelte. */
function must<T extends Element>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) {
    throw new Error(`page-fx: required element ${selector} is missing`);
  }
  return el;
}

/** Centre of the width; the flame burns here and the stones ring its mouth. */
export const FLAME_X = 1 / 2;
/** Normalized y (from top) of the flame's mouth. */
export const FLAME_BASE = 0.82;
/**
 * The scene's unit. Everything around the flame (stones, logs, sitters, the
 * flame's own width) is laid out in viewport heights, and reaches SCENE_W of
 * one to each side of FLAME_X. Where the viewport is narrower than that, a
 * phone, the unit shrinks to `width / SCENE_W` and the whole scene scales
 * down together, still centred, still whole. The mouth stays at FLAME_BASE
 * of the height; only offsets from it scale. #join carries the same number
 * as `--u` (see +page.svelte), so the DOM heads and links scale with it.
 */
export const SCENE_W = 0.8;
/**
 * A layout number read back off #join, so the canvas and the DOM can never
 * disagree: `--b`, where the flame's mouth sits as a fraction of the height
 * (FLAME_BASE is the desktop value); `--flame`, the flame's size against the
 * scene (1 on desktop; smaller on a phone, where the scene is already short
 * and a full flame swallows it); and `--seat`, how far out the logs sit (1
 * on desktop; pulled in on a phone, to the text's own margin). app.css sets
 * all three per breakpoint.
 */
function layout(
  join: HTMLElement,
  name: '--b' | '--flame' | '--seat',
  fallback: number,
): number {
  const v = parseFloat(getComputedStyle(join).getPropertyValue(name));
  return Number.isFinite(v) ? v : fallback;
}

/**
 * The five stones, in PAINT order — the last one is drawn on top, so this
 * is [outer left, outer right, left, right, centre], not left-to-right. The
 * outer pair is smaller, a touch higher and painted first: the back of the
 * ring, sitting at the edges of the flame's base.
 *
 * Exported because the social links are DOM elements laid over these, and
 * they need the same numbers. Written twice, they drift silently: the links
 * would keep pointing at where the stones used to be, and nothing would
 * fail.
 *
 * EVERY NUMBER IS A FRACTION OF VIEWPORT HEIGHT. `dx` is the stone's offset
 * from FLAME_X (which is the one width fraction, the flame's own x); `cy`,
 * `rx` and `ry` are height fractions because the canvas scales point offsets
 * by rh on both axes. dx used to be a width fraction too, and the ring's
 * shape then depended on the aspect ratio: tight and overlapping in a
 * square window, pulled apart at 16:9 with gaps around the outer pair. The
 * square look is the one that was designed, and the flame shader already
 * works in heights (`px = (uv.x - FLAME_X) * aspect`), so the stones now
 * sit on the flame the same way everywhere.
 */
export const ROCKS = [
  { dx: -0.105, cy: FLAME_BASE + 0.012, rx: 0.032, ry: 0.0195 },
  { dx: 0.118, cy: FLAME_BASE + 0.01, rx: 0.03, ry: 0.0185 },
  { dx: -0.045, cy: FLAME_BASE + 0.02, rx: 0.046, ry: 0.025 },
  { dx: 0.062, cy: FLAME_BASE + 0.018, rx: 0.037, ry: 0.021 },
  { dx: 0.008, cy: FLAME_BASE + 0.028, rx: 0.04, ry: 0.027 },
] as const;

/**
 * The two logs, one each side of the fire, outside the stone ring — the
 * seats. Same units as ROCKS (heights, dx from FLAME_X): rx is half the
 * length, ry half the thickness, `tilt` radians. Drawn as a log, not a
 * stone: a capsule with the end grain showing on the outer end and bark
 * lines along the body, in the ring's ink. Exported for the same reason
 * ROCKS is: the sitters' heads are DOM list items placed over the bodies the
 * canvas draws, and both read the seat from here.
 */
export const LOGS = [
  { dx: -0.31, cy: FLAME_BASE + 0.05, rx: 0.075, ry: 0.017, tilt: -0.07 },
  { dx: 0.3, cy: FLAME_BASE + 0.046, rx: 0.075, ry: 0.017, tilt: 0.06 },
] as const;
/**
 * A seated body, in heights: the hip sits on the log's top edge, the torso
 * rises TORSO straight up, a NECK more to the chin of the head — the DOM
 * cutout. The component places heads with these; the canvas draws the
 * bodies with them.
 */
export const SEAT = { torso: 0.058, neck: 0.007 } as const;

/**
 * The ember run the stones are outlined in: three stops across a band
 * centred on the flame, in fractions of viewport HEIGHT like the stones
 * (so the run keeps its place on the ring at every aspect). Each stone sits at
 * a different point along it, which is why the left one wears the warm end
 * and the right one the deep end. 0.14, not 0.12, since the ring grew to
 * five: at 0.12 the outer right stone sat at the very end of the run, and
 * its icon, #b91c1c on the dark, fell under 3:1 contrast.
 */
const EMBER_HALF_SPAN = 0.14;
const EMBER_STOPS: readonly [number, string][] = [
  [0, '#f5b942'],
  [0.5, '#e25822'],
  [1, '#b91c1c'],
];

/**
 * The run's colour where a stone sits, so the icon on that stone can wear
 * the same shade its outline already does — derived rather than sampled by
 * hand, so moving a stone cannot leave its icon a shade wrong.
 */
export function emberAt(dx: number): string {
  const t = Math.min(
    1,
    Math.max(0, (dx + EMBER_HALF_SPAN) / (EMBER_HALF_SPAN * 2)),
  );
  let i = 1;
  while (i < EMBER_STOPS.length - 1 && t > EMBER_STOPS[i][0]) {
    i++;
  }
  const [t0, c0] = EMBER_STOPS[i - 1];
  const [t1, c1] = EMBER_STOPS[i];
  const k = (t - t0) / (t1 - t0);
  const ch = (c: string, at: number) => parseInt(c.slice(at, at + 2), 16);
  const mix = (at: number) =>
    Math.round(ch(c0, at) + (ch(c1, at) - ch(c0, at)) * k)
      .toString(16)
      .padStart(2, '0');
  return `#${mix(1)}${mix(3)}${mix(5)}`;
}

/**
 * Which stone is lit, or null. The stones are canvas and the social links
 * over them are DOM, so hover has to cross that line by hand — the anchors
 * call this, the draw loop reads it on the next frame.
 *
 * Index is into ROCKS above.
 */
let litRock: number | null = null;

export function setRockLit(i: number | null): void {
  litRock = i;
}

const noop = (): void => undefined;

// Enlarging text can grow the scene without resizing the window. Both
// canvases need the actual section dimensions to keep the sitters aligned.
function watchScene(host: HTMLElement, resize: () => void) {
  if (typeof ResizeObserver === 'undefined') {
    addEventListener('resize', resize);
    return () => removeEventListener('resize', resize);
  }
  const observer = new ResizeObserver(resize);
  observer.observe(host, { box: 'border-box' });
  return () => observer.disconnect();
}

/**
 * The pyre's flame, burning on `c` and sized to `host`, laid out by host's
 * own `--b` (the mouth) and `--flame` (its size), so each page places it in
 * CSS. The homepage, the 404 and the unsubscribe page all burn this one.
 * Returns the teardown.
 */
export function mountFire(
  c: HTMLCanvasElement,
  host: HTMLElement | null,
): () => void {
  // no gl, or a shader that will not build: the page just has no flame
  const off = () => {
    c.style.display = 'none';
    return noop;
  };
  const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const g = c.getContext('webgl2', {
    alpha: true,
    antialias: false,
    premultipliedAlpha: true,
  });
  if (!host || !g) {
    return off();
  }
  const dbg = g.getExtension('WEBGL_debug_renderer_info');
  const renderer = dbg
    ? String(g.getParameter(dbg.UNMASKED_RENDERER_WEBGL))
    : '';
  const soft = /swiftshader|llvmpipe|software|basic render/i.test(renderer);
  const VS = `#version 300 es
  void main() {
    vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
  }`;
  const FS = `#version 300 es
  precision highp float;
  uniform vec2 uRes;
  uniform float uT;
  uniform float uS; // the flame's unit: the scene's (SCENE_W) times --flame
  uniform float uG; // the scene's unit alone — the ground glow keeps it
  uniform float uYb; // the mouth, from the bottom (1 - the layout's --b)
  out vec4 frag;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), u.x),
               mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float v = 0.0;
    float amp = 0.5;
    for (int k = 0; k < 5; k++) { v += amp * noise(p); p *= 2.03; amp *= 0.5; }
    return v;
  }
  void main() {
    vec2 uv = gl_FragCoord.xy / uRes;
    float aspect = uRes.x / uRes.y;
    float px = (uv.x - ${FLAME_X}) * aspect / uS;
    float yb = uYb;
    float t = (uv.y - yb) / (0.58 * uS);
    float sway = (fbm(vec2(px * 3.0, uv.y * 3.0 - uT * 0.8)) - 0.5) * 0.24 * max(t, 0.0);
    float xx = abs(px - sway);
    // base half-width in viewport heights: 0.18, up from 0.155, so the
    // ring of five stones (ROCKS) sits around the base rather than under it
    float w = mix(0.18, 0.02, clamp(t, 0.0, 1.0));
    float body = smoothstep(w, w * 0.15, xx);
    body *= smoothstep(-0.12, 0.06, t) * (1.0 - smoothstep(0.68, 1.05, t));
    float lick = fbm(vec2(px * 6.0, uv.y * 5.0 - uT * 2.4));
    float i = body * (0.5 + 0.9 * lick);
    // the ground glow: wide enough (0.8 units) to reach past the logs, so
    // the sitters read as silhouettes against it — in the SCENE's unit,
    // so a phone's smaller flame (--flame) still lights the bodies
    float glow = smoothstep(0.8, 0.0, length(vec2((uv.x - ${FLAME_X}) * aspect, (uv.y - yb) * 1.5) / uG)) * 0.6;
    vec3 col = mix(vec3(0.45, 0.05, 0.03), vec3(0.73, 0.11, 0.11), smoothstep(0.04, 0.22, i));
    col = mix(col, vec3(0.73, 0.11, 0.11), glow);
    col = mix(col, vec3(0.89, 0.35, 0.13), smoothstep(0.22, 0.48, i));
    col = mix(col, vec3(0.96, 0.73, 0.26), smoothstep(0.48, 0.74, i));
    col = mix(col, vec3(1.0, 0.96, 0.82), smoothstep(0.82, 1.0, i));
    float a = clamp(smoothstep(0.05, 0.3, i) + glow * 0.8, 0.0, 1.0);
    frag = vec4(col * a, a);
  }`;
  const mk = (ty: number, src: string) => {
    const s = g.createShader(ty);
    if (!s) {
      return null;
    }
    g.shaderSource(s, src);
    g.compileShader(s);
    return g.getShaderParameter(s, g.COMPILE_STATUS) ? s : null;
  };
  const vsh = mk(g.VERTEX_SHADER, VS);
  const fsh = mk(g.FRAGMENT_SHADER, FS);
  if (!vsh || !fsh) {
    return off();
  }
  const prog = g.createProgram();
  if (!prog) {
    return off();
  }
  g.attachShader(prog, vsh);
  g.attachShader(prog, fsh);
  g.linkProgram(prog);
  if (!g.getProgramParameter(prog, g.LINK_STATUS)) {
    return off();
  }
  g.useProgram(prog);
  const uRes = g.getUniformLocation(prog, 'uRes');
  const uT = g.getUniformLocation(prog, 'uT');
  const uS = g.getUniformLocation(prog, 'uS');
  const uG = g.getUniformLocation(prog, 'uG');
  const uYb = g.getUniformLocation(prog, 'uYb');
  g.enable(g.BLEND);
  g.blendFunc(g.ONE, g.ONE_MINUS_SRC_ALPHA);
  g.clearColor(0, 0, 0, 0);
  let fw = 0;
  let fh = 0;
  let fireVisible = !('IntersectionObserver' in window);
  const io =
    'IntersectionObserver' in window
      ? new IntersectionObserver(
          (es) => {
            fireVisible = es.some((en) => en.isIntersecting);
          },
          { threshold: 0.02 },
        )
      : null;
  io?.observe(host);
  const drawFire = (t: number) => {
    g.viewport(0, 0, fw, fh);
    g.uniform2f(uRes, fw, fh);
    g.uniform1f(uG, Math.min(1, fw / fh / SCENE_W));
    g.uniform1f(
      uS,
      Math.min(1, fw / fh / SCENE_W) * layout(host, '--flame', 1),
    );
    g.uniform1f(uYb, 1 - layout(host, '--b', FLAME_BASE));
    g.uniform1f(uT, t);
    g.clear(g.COLOR_BUFFER_BIT);
    g.drawArrays(g.TRIANGLES, 0, 3);
  };
  // sized to the SECTION, not the document: the section is its own box
  // (at least a viewport on portrait phones), and
  // the mouth has to sit where the section's --b says, on the stones
  const sizeFire = () => {
    fw = Math.max(1, Math.round(host.clientWidth * dpr * 0.6)); // half-ish res — flames are soft
    fh = Math.max(1, Math.round(host.clientHeight * dpr * 0.6));
    c.width = fw;
    c.height = fh;
    c.style.width = `${host.clientWidth}px`;
    c.style.height = `${host.clientHeight}px`;
    // resizing clears the canvas: the loop repaints it, a still frame won't
    if (still || soft || motion.paused) {
      drawFire(7);
    }
  };
  // pages that unmount (404, unsubscribe) hand the context back: browsers
  // cap live webgl contexts, and each visit would otherwise leak one
  let raf = 0;
  const stopSizing = watchScene(host, sizeFire);
  const stop = () => {
    cancelAnimationFrame(raf);
    stopSizing();
    io?.disconnect();
    g.getExtension('WEBGL_lose_context')?.loseContext();
  };
  sizeFire(); // and, when still, the one frame
  if (still || soft) {
    return stop;
  }
  drawFire(0); // warm the pipeline off-screen — first visible frame stays cheap
  const loop = (now: number) => {
    if (fireVisible && !motion.paused) {
      drawFire(now * 0.001);
    }
    raf = requestAnimationFrame(loop);
  };
  raf = requestAnimationFrame(loop);
  return stop;
}

export function initPageFx(): void {
  function addBody(
    p: Path2D,
    px: number,
    py: number,
    cR: number,
    sR: number,
    h: number,
    b: Pose,
    withHead: boolean,
    armSwim = 0,
    legSwim = 0,
  ) {
    const fx = -sR,
      fy = cR;
    const s2 = h * 0.21;
    p.moveTo(px - fx * s2, py - fy * s2);
    p.lineTo(px + fx * s2, py + fy * s2);
    if (withHead) {
      const hd = h * 0.11,
        hx0 = px - fx * (s2 + hd),
        hy0 = py - fy * (s2 + hd);
      p.moveTo(hx0 + hd, hy0);
      p.arc(hx0, hy0, hd, 0, TAU);
    }
    const sx = px - fx * h * 0.105,
      sy = py - fy * h * 0.105;
    const hx = px + fx * s2,
      hy = py + fy * s2;
    const aLen = h * b.arm,
      lLen = h * b.leg;
    // a limb: its baked dir (dx,dy) is first swum by `sw` (a local rotation,
    // same gentle mechanic as the swarm shader), then oriented by the body
    // (cR,sR), from the joint (ox,oy). sw=0 → identical to the static pose.
    const limb = (
      dx: number,
      dy: number,
      sw: number,
      len: number,
      ox: number,
      oy: number,
    ) => {
      const c = Math.cos(sw),
        s = Math.sin(sw);
      const rx = dx * c - dy * s,
        ry = dx * s + dy * c;
      p.moveTo(ox, oy);
      p.lineTo(ox + (rx * cR - ry * sR) * len, oy + (rx * sR + ry * cR) * len);
    };
    limb(b.aLx, b.aLy, armSwim, aLen, sx, sy);
    limb(b.aRx, b.aRy, -armSwim, aLen, sx, sy);
    limb(b.lLx, b.lLy, legSwim, lLen, hx, hy);
    limb(b.lRx, b.lRy, -legSwim, lLen, hx, hy);
  }

  let ground: HTMLCanvasElement | null = null;
  let baked: HTMLCanvasElement | null = null;
  let L = 0,
    CX = 0,
    CY = 0;
  const CUTS = [18, 30, 48, 72];

  let canvas = must<HTMLCanvasElement>('#sea');
  let sea: SeaControls | undefined;
  const dpr = Math.min(window.devicePixelRatio || 1, 1.75);
  let seaVisible = true;
  const splashEl = document.getElementById('splash');
  if ('IntersectionObserver' in window && splashEl) {
    new IntersectionObserver(
      (es) => {
        seaVisible = es.some((en) => en.isIntersecting);
        sea?.visible(seaVisible && !motion.paused);
      },
      { threshold: 0.02 },
    ).observe(splashEl);
  }
  addEventListener('motion', () => sea?.visible(seaVisible && !motion.paused));
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let W = 0,
    H = 0,
    S = 0; // device px
  let cw = 0,
    ch = 0; // css px (sim space)

  // ── dive arrival (threesam.com hand-off, ?dive → html.diving pre-paint).
  // Timeline: hold marigold → tagline words fade → the little diver hops and
  // dives into the current → veil lifts on the converging swarm → wordmark.
  const diving = document.documentElement.classList.contains('diving');
  const doDive = diving && !still;
  function runDiveIntro(full: boolean) {
    if (!diving) {
      return;
    }
    // The far end of the garden's hand-off. threesam fires `dive-to-pyre` on
    // the click; this is the arrival, and the pair is the only way to know
    // whether anyone uses the door at all — or how many drop out during the
    // 1s send-off. Fired before the param is stripped below, since that is
    // what proves we got here by diving rather than by URL.
    // Optional chaining, not a guard: umami is a third-party script and the
    // ?test eject leaves it undefined on purpose.
    window.umami?.track('dive-arrival');
    // strip only our flag — UTM/referral params ride along untouched
    const q = new URLSearchParams(location.search);
    q.delete('dive');
    const qs = q.toString();
    history.replaceState(
      null,
      '',
      location.pathname + (qs ? `?${qs}` : '') + location.hash,
    );
    const de = document.documentElement;
    const veil = document.getElementById('veil');
    if (!doDive) {
      // reduced motion: css already skipped the veil — just drop the gate
      de.classList.remove('diving');
      return;
    }
    const t = (ms: number, fn: () => void) => setTimeout(fn, ms);
    // liftoff IS the trigger — and liftoff is the POP, not the squat.
    // The squat is a full second of anticipation starting the moment the
    // page lands (no lead-in); ~300ms after takeoff the swarm releases
    // and the marigold dissolve starts, and he fades through the reveal.
    const goDive = () => {
      de.classList.add('dive-go');
      sea?.release();
    };
    if (full) {
      t(100, () => {
        // scheduled INSIDE this callback so the animation and the world's
        // reaction share the same real t=0 — an absolute timer desyncs
        // when this callback fires late. 1300 = the decelerating-after-
        // takeoff keyframe (pop + 300ms): he pops fully visible, THEN
        // the world answers
        t(1000, goDive); // the pop itself — zero delay, the world answers the jump
        const flyer = veil ? veil.querySelector('.veil-diver') : null;
        if (!flyer || !flyer.animate) {
          return;
        }
        // THE RUN AND DIVE, on one 4000ms clock: three scampering steps
        // to the LEFT (the direction the whole current moves), a plant,
        // then a leap that rotates him head-first into a forward dive —
        // he sails into the swarm as the coin crossfades out (goDive at
        // the leap, rel 1000ms, zero delay). Beats (rel ms):
        //   150/450/750 = foot strikes · 900 = plant · 1000 = LEAP
        //   1400 = mid-plunge · 2000 = shrinking · 4000 = a speck at the eye
        // WAAPI on purpose, not CSS keyframes: every element must share
        // this callback's t=0, and class-triggered CSS would introduce
        // a second timing authority.
        const EASE_STEP = 'cubic-bezier(0.4, 0, 0.6, 1)'; // stride rhythm
        const EASE_POP = 'cubic-bezier(0.1, 0.9, 0.2, 1)'; // limb pop: fast, then settle
        // the crouch ACCELERATES the body into the launch (ease-in) so his
        // velocity is high at take-off and flows straight into the arc — no
        // dip-then-spike kink at the leap (the old ease-out popped then
        // stalled before the plunge).
        const EASE_LAUNCH = 'cubic-bezier(0.5, 0, 0.9, 0.75)';
        const TIMING: KeyframeAnimationOptions = {
          duration: 4000,
          fill: 'forwards',
        };
        // beat offsets of 4000ms
        const B = {
          s1: 0.0375,
          s2: 0.1125,
          s3: 0.1875,
          plant: 0.225,
          leap: 0.25,
          fly: 0.35,
          out: 0.5,
        };
        // kf(el, frames): frames = [offset, transform, easingToNext?, opacity?]
        const kf = (el: Element | null, frames: Frame[]) => {
          if (el) {
            el.animate(
              frames.map(([offset, transform, easing, opacity]) => ({
                offset,
                transform,
                ...(easing ? { easing } : {}),
                ...(opacity !== undefined ? { opacity } : {}),
              })),
              TIMING,
            );
          }
        };
        const sel$ = (sel: string) => flyer.querySelector(sel);
        // TARGET: the "d" of "divers" — he dives THROUGH its bowl and joins
        // the swarm. Measured from the wordmark (laid out even at opacity 0);
        // falls back to the vortex eye (viewport centre, the sim's cw/2,ch/2)
        // if it isn't there. The bowl sits low-left in the glyph.
        const fr = flyer.getBoundingClientRect();
        const rcx = fr.left + fr.width / 2;
        const rcy = fr.top + fr.height / 2;
        const kR = document
          .querySelector('.wordmark .k')
          ?.getBoundingClientRect();
        const targetX = kR
          ? kR.left + kR.height * 0.32
          : document.documentElement.clientWidth / 2;
        const targetY = kR
          ? kR.top + kR.height * 0.58
          : document.documentElement.clientHeight / 2;
        const dX = targetX - rcx;
        const dY = targetY - rcy;
        // ONE smooth projectile arc from the leap into the "d": horizontal
        // speed ~constant, Y a gravity-like parabola (fast up off the launch,
        // apex, then a plunge down into the bowl), shrinking to a speck.
        // Sampled densely with linear tweening so the piecewise path reads as
        // a single continuous curve — the fix for the old kink. Opaque until
        // the speck, then gone.
        const LX = -25;
        const LY = -5; // arc[0] equals the leap position, so take-off is seamless
        const APEX = 64; // lift above the straight chord at mid-arc, px
        const arc: Frame[] = [];
        const AN = 14;
        for (let i = 0; i <= AN; i += 1) {
          const u = i / AN; // uniform along the flight timeline
          // path progress: starts at the launch speed (0.35 slope, so no
          // stall) and accelerates into the vortex (no jump to a constant
          // sprint) — a smooth pull inward, matching the take-off velocity.
          const s = 0.35 * u + 0.65 * u * u;
          const x = LX + (dX - LX) * s;
          const y = LY + (dY - LY) * s - 4 * APEX * s * (1 - s);
          const rot = -18 + s * -78; // head tips down as he dives in
          const sc = 1 - s * s * 0.97; // holds size early, shrinks into the bowl
          const op = s > 0.92 ? 0 : 1;
          const off = B.leap + u * (1 - B.leap);
          arc.push([
            Number(off.toFixed(4)),
            `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${rot.toFixed(1)}deg) scale(${sc.toFixed(3)})`,
            'linear',
            op,
          ]);
        }
        // root: run (steps + bob) → crouch → accelerating launch → the arc.
        kf(flyer, [
          [0, 'translate(0px, 0px) rotate(0deg) scale(1)', EASE_STEP, 1],
          [
            B.s1,
            'translate(-5px, -1.5px) rotate(-3deg) scale(1)',
            EASE_STEP,
            1,
          ],
          [B.s2, 'translate(-11px, -1px) rotate(-2deg) scale(1)', EASE_STEP, 1],
          [
            B.s3,
            'translate(-17px, -1.5px) rotate(-3deg) scale(1)',
            EASE_STEP,
            1,
          ],
          [
            B.plant,
            'translate(-21px, 0px) rotate(-2deg) scale(1)',
            EASE_LAUNCH,
            1,
          ],
          ...arc,
        ]);
        // torso leans into the run from the hip, straightens into the
        // dive line (the body angle comes from the root rotation)
        kf(sel$('.torso'), [
          [0, 'rotate(0deg)', EASE_STEP],
          [B.s1, 'rotate(-8deg)', EASE_STEP],
          [B.plant, 'rotate(-6deg)', EASE_POP],
          [B.fly, 'rotate(2deg)', 'linear'],
          [1, 'rotate(2deg)'],
        ]);
        // A sideways run is PHASE-SHIFTED, not mirrored: both legs swing
        // through the same arc around vertical-down, half a cycle apart.
        // The rest pose is splayed (thigh-l at 125.5deg, thigh-r at
        // 54.5deg from +x), so the same world-space arc means different
        // local rotations per side — forward stride points the thigh to
        // ~120deg, back stride ~60deg. Knee folds are LOCAL to the thigh
        // (the shin nests inside it), so a fold is the same number on
        // both sides: ~0 straight, -75 = heel kicked up behind.
        const legs = (
          thL: number,
          shL: number,
          thR: number,
          shR: number,
        ): LegPose => ({ thL, shL, thR, shR });
        const strideLfwd = legs(-6, -8, 6, -75); // left leg reaching, right heel up
        const strideRfwd = legs(-66, -75, 66, -8); // right leg reaching, left heel up
        // the glide pose comes from Sam's sticky-note sketch: one leg
        // straight along the body line, the other knee-bent, heel up
        const glide = legs(-20, -85, 35, -4);
        const legBeats: [number, LegPose, string | undefined][] = [
          [0, legs(0, 0, 0, 0), EASE_STEP],
          [B.s1, strideLfwd, EASE_STEP],
          [B.s2, strideRfwd, EASE_STEP],
          [B.s3, strideLfwd, EASE_STEP],
          [B.plant, legs(-30, -18, 30, -18), EASE_POP], // crouched, both feet down
          [B.leap, legs(-32, -6, 32, -6), 'linear'], // extended drive
          [B.fly, glide, 'linear'],
          [1, glide, undefined],
        ];
        for (const [sel, key] of [
          ['.thigh-l', 'thL'],
          ['.shin-l', 'shL'],
          ['.thigh-r', 'thR'],
          ['.shin-r', 'shR'],
        ] as const) {
          kf(
            sel$(sel),
            legBeats.map(([o, p, e]): Frame => [o, `rotate(${p[key]}deg)`, e]),
          );
        }
        // arms are exaggerated pendulums (visually tuned): the forward
        // arm reaches near-horizontal ahead, the back arm swings well
        // behind — rest splay makes the local numbers asymmetric per
        // side. Elbows flex more on the reaching arm. On the leap both
        // sweep through into a swan-V (±75 — wide enough that the arms
        // read separate from the head at 22px), elbows straight.
        const arms = (
          aL: number,
          fL: number,
          aR: number,
          fR: number,
        ): ArmPose => ({ aL, fL, aR, fR });
        const armBeats: [number, ArmPose, string | undefined][] = [
          [0, arms(0, 0, 0, 0), EASE_STEP],
          [B.s1, arms(-120, -15, 135, -35), EASE_STEP], // left back, right reaching
          [B.s2, arms(15, -35, -10, -15), EASE_STEP], // left reaching, right back
          [B.s3, arms(-120, -15, 135, -35), EASE_STEP],
          [B.plant, arms(-120, -15, -10, -15), EASE_POP], // windup: both behind
          [B.leap, arms(-40, -8, 50, -8), 'linear'], // sweeping through
          // glide arms, per the sketch: both reach forward-DOWN toward
          // the travel direction, nearly stacked so they read as one
          [B.fly, arms(30, 8, 150, 0), 'linear'],
          [1, arms(30, 8, 150, 0), undefined],
        ];
        for (const [sel, key] of [
          ['.arm-l', 'aL'],
          ['.fore-l', 'fL'],
          ['.arm-r', 'aR'],
          ['.fore-r', 'fR'],
        ] as const) {
          kf(
            sel$(sel),
            armBeats.map(([o, p, e]): Frame => [o, `rotate(${p[key]}deg)`, e]),
          );
        }
      });
    } else {
      t(1100, goDive); // no animation to sync with — absolute time is fine
    }
    t(3300, () => {
      // the wordmark fades in RIGHT BEFORE he vanishes (~3860ms), so the
      // "d" materialises just as he plunges through its bowl — he dives
      // through the d into the swarm
      de.classList.add('dive-title');
    });
    t(4800, () => {
      if (veil) {
        // fades complete by ~4.5s (flyer anim ends 100+4000; coin
        // crossfade ends ~1100+3000=4100); the slack absorbs a
        // main-thread stall delaying the dive-go transition's start —
        // timers don't shift together, so a tight margin truncates it
        veil.style.display = 'none';
      }
    });
    t(5200, () => de.classList.remove('diving', 'dive-go', 'dive-title'));
  }

  function measure() {
    // layout viewport, not visual: stable under pinch zoom
    cw = document.documentElement.clientWidth;
    ch = document.documentElement.clientHeight;
    W = Math.round(cw * dpr);
    H = Math.round(ch * dpr);
    S = fieldSize(W, H);
    canvas.width = W;
    canvas.height = H;
    // pin the element to the measured px — iOS in-app browsers stretch 100vh past
    // the visible viewport, which displaced the whole field below the wordmark
    canvas.style.width = `${cw}px`;
    canvas.style.height = `${ch}px`;
  }

  // ════════════════════════════════════════════════════════════════════════
  // Canvas2D fallback: bake the crowd once, rotate the image — a spinning
  // log-spiral reads as suction. No carving here, so "pyre" paints white.
  // ════════════════════════════════════════════════════════════════════════
  function startCanvas2D(ctxIn: CanvasRenderingContext2D | null) {
    if (!ctxIn) {
      return; // no gl and no 2d — the page still reads, it just sits still
    }
    // bound to a const so the narrowing survives into the raf/resize closures
    const ctx = ctxIn;
    document.documentElement.classList.add('no-gl');
    // full-spiral rail population — used by the Canvas2D fallback only
    const bodies: SpiralBody[] = [];
    const laneRand = mulberry32(420);
    const buildLane = (lane: number) => {
      const n = Math.round(15.4 * PHI_T);
      const w = Array.from({ length: n }, () => 0.78 + laneRand() * 0.44);
      const total = w.reduce((a, b) => a + b, 0);
      let acc = 0;
      for (let i = 0; i < n; i++) {
        acc += w[i];
        bodies.push(dress({ lane, phi: (acc / total) * PHI_T }, laneRand));
      }
    };
    const pile: PileBody[] = [];
    {
      const rand = mulberry32(4200);
      for (let i = 0; i < 60; i++) {
        pile.push(dress({ a: rand() * TAU, r: 0.018 * rand() ** 0.7 }, rand));
      }
    }

    const freshPaths = () => [
      new Path2D(),
      new Path2D(),
      new Path2D(),
      new Path2D(),
      new Path2D(),
    ];
    const pathBody = (paths: Path2D[], b: SpiralBody) => {
      // lane-seeded bodies always carry off/r0 — dress() sets both whenever a
      // lane is present, and every body here came from buildLane.
      const r = (b.r0 ?? 0) * (1 + b.drift);
      const ang = b.phi + (b.off ?? 0);
      const ca = Math.cos(ang),
        sa = Math.sin(ang);
      const px = L / 2 + ca * r * S,
        py = L / 2 + sa * r * S;
      const h = Math.max(0.052 * r, H_MIN) * b.size * S;
      const cR = ca * b.cR - sa * b.sR,
        sR = sa * b.cR + ca * b.sR;
      const k =
        h < CUTS[0]
          ? 0
          : h < CUTS[1]
            ? 1
            : h < CUTS[2]
              ? 2
              : h < CUTS[3]
                ? 3
                : 4;
      addBody(paths[k], px, py, cR, sR, h, b, h >= HEAD_PX);
    };
    const pathPile = (paths: Path2D[], b: PileBody) => {
      const rot = b.a * 7;
      addBody(
        paths[0],
        L / 2 + Math.cos(b.a) * b.r * S,
        L / 2 + Math.sin(b.a) * b.r * S,
        Math.cos(rot),
        Math.sin(rot),
        H_MIN * b.size * S,
        b,
        false,
      );
    };
    const strokePaths = (c: CanvasRenderingContext2D, paths: Path2D[]) => {
      c.strokeStyle = '#212614';
      c.lineJoin = 'round';
      const widths = [
        S * 8e-4,
        Math.max(S * 8e-4, 2.2 * dpr),
        3.5 * dpr,
        5.3 * dpr,
        7.8 * dpr,
      ];
      for (let k = 0; k < 5; k++) {
        c.lineWidth = widths[k];
        c.lineCap = k < 2 ? 'butt' : 'round';
        c.stroke(paths[k]);
      }
    };
    const newBaked = () => {
      L = Math.ceil(1.44 * S) + 8;
      baked = document.createElement('canvas');
      baked.width = L;
      baked.height = L;
      return baked.getContext('2d');
    };
    let bakeRun = 0;
    // Build the fallback incrementally so older devices can still handle input.
    function bakeChunked(onSlice: () => void) {
      const c = newBaked();
      if (!c) {
        return;
      }
      const run = ++bakeRun;
      const BUDGET_MS = 8; // self-tunes to the cpu — throttled lab included
      let i = 0;
      let piled = false;
      const step = () => {
        if (run !== bakeRun) {
          return;
        }
        const t0 = performance.now();
        const paths = freshPaths();
        while (i < bodies.length && performance.now() - t0 < BUDGET_MS) {
          pathBody(paths, bodies[i]);
          i += 1;
        }
        if (i >= bodies.length && !piled) {
          for (const b of pile) {
            pathPile(paths, b);
          }
          piled = true;
        }
        strokePaths(c, paths);
        onSlice();
        if (i < bodies.length) {
          requestAnimationFrame(step);
        }
      };
      requestAnimationFrame(step);
    }

    function paintGround(c: CanvasRenderingContext2D) {
      c.fillStyle = '#e25822';
      c.fillRect(0, 0, W, H);
      let g = c.createRadialGradient(
        W * 0.16,
        H * 0.84,
        0,
        W * 0.16,
        H * 0.84,
        S * 1.05,
      );
      g.addColorStop(0, '#b91c1c');
      g.addColorStop(1, 'rgba(185,28,28,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);
      g = c.createRadialGradient(
        W * 0.78,
        H * 0.16,
        0,
        W * 0.78,
        H * 0.16,
        S * 0.95,
      );
      g.addColorStop(0, '#f5b942');
      g.addColorStop(1, 'rgba(245,185,66,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, W, H);
    }

    function fit() {
      measure();
      CX = W / 2;
      CY = H / 2;
      ground = document.createElement('canvas');
      ground.width = W;
      ground.height = H;
      const gctx = ground.getContext('2d');
      if (gctx) {
        paintGround(gctx);
      }
      bakeChunked(() => frame(ctx));
    }

    let theta = 0;
    function frame(c: CanvasRenderingContext2D) {
      if (!ground || !baked) {
        return;
      }
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.drawImage(ground, 0, 0);
      c.translate(CX, CY);
      c.rotate(theta);
      c.drawImage(baked, -L / 2, -L / 2);
      c.setTransform(1, 0, 0, 1, 0, 0);
    }

    const boot = () => {
      fit();
      frame(ctx);
      runDiveIntro(false);
      addEventListener('resize', () => {
        fit();
        frame(ctx);
      });
      if (!still) {
        let last = performance.now();
        const loop = (now: number) => {
          if (!seaVisible || motion.paused) {
            last = now;
            requestAnimationFrame(loop);
            return;
          }
          const dt = Math.min((now - last) / 1000, 0.05);
          last = now;
          theta += OMEGA * dt;
          frame(ctx);
          requestAnimationFrame(loop);
        };
        requestAnimationFrame(loop);
      }
    };
    let lane = 0;
    const buildStep = () => {
      const t0 = performance.now();
      while (lane < LANES && performance.now() - t0 < 8) {
        buildLane(lane);
        lane += 1;
      }
      if (lane < LANES) {
        requestAnimationFrame(buildStep);
      } else {
        boot();
      }
    };
    requestAnimationFrame(buildStep);
  }

  // Custom letter and word spacing can make the single-line heading wider
  // than the brand font estimate. Keep the user's spacing and size to fit.
  const ink = document.querySelector<HTMLElement>('.fire-ink');
  const heading = ink?.parentElement;
  if (ink && heading && typeof ResizeObserver !== 'undefined') {
    let measured = 0;
    new ResizeObserver(([entry]) => {
      if (!entry || !entry.contentRect.width) {
        return;
      }
      const em =
        entry.contentRect.width / parseFloat(getComputedStyle(ink).fontSize);
      // Ignore small changes from glyph rounding after the font resizes.
      if (Math.abs(em - measured) > 0.2) {
        measured = em;
        requestAnimationFrame(() => {
          heading.style.setProperty('--measured-width', String(em + 0.1));
        });
      }
    }).observe(ink);
  }

  const joinForm = document.getElementById('join-form');
  if (joinForm) {
    const tracker = signupTracker('home');
    joinForm.addEventListener('input', (event) => {
      if (
        event.target instanceof HTMLInputElement &&
        event.target.name === 'email'
      ) {
        tracker.edit();
      }
    });
    joinForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = joinForm.querySelector('button');
      const emailInput = joinForm.querySelector<HTMLInputElement>(
        'input[name="email"]',
      );
      // the button is only aria-disabled while the request is out, as on the
      // episode page's bar: a disabled button drops keyboard focus to the
      // body. So a second press lands here, and stops
      if (!btn || !emailInput || btn.getAttribute('aria-disabled') === 'true') {
        return;
      }
      btn.setAttribute('aria-disabled', 'true');
      emailInput.readOnly = true;
      const res = await subscribeFlow(emailInput.value, fetch, tracker);
      btn.textContent = res.message;
      btn.removeAttribute('aria-disabled');
      emailInput.readOnly = false;
      if (res.state === 'joined') {
        rememberJoined();
      }
      tracker.outcome(res.state);
    });
  }

  // the chevrons sequence only while parked at the top
  const downEl = document.querySelector('.down');
  const syncDown = () => {
    if (!downEl) {
      return;
    }
    const s = document.scrollingElement || document.documentElement;
    downEl.classList.toggle('away', s.scrollTop > 0);
  };
  addEventListener('scroll', syncDown, { passive: true });
  syncDown();

  // scrolling is intentionally free — native everywhere, no snap and no
  // wheel-driven section flight. The two screens just stack; the chevron's
  // #join anchor still glides via scroll-behavior: smooth.

  // ── screen two: the pyre. A GLSL flame burns at the centre; white divers
  // and glowing flecks rise out of it. Phones get the same scene, scaled
  // (SCENE_W).

  function rain() {
    const c = must<HTMLCanvasElement>('#rain');
    const joinEl = document.getElementById('join');
    const ctx2 = c.getContext('2d');
    if (!joinEl || !ctx2) {
      return;
    }
    const rand = mulberry32(77);
    // the mouth as a fraction of the height (the layout's --b; sizeRain
    // re-reads it): risers and flecks rise out of it, so they use it, not
    // the desktop constant — read now, the first seeding is below
    let yb = layout(joinEl, '--b', FLAME_BASE);
    // pulls the logs (and the sitters riding them) in from the edge to the
    // text's own margin on a phone — .sitters li reads the same var
    let seat = layout(joinEl, '--seat', 1);
    // the flame's height as a fraction of the canvas's — the shader's
    // 0.58 * uS. The risers and flecks measure their rise in it, so they
    // emerge from the flame that is drawn, not from a desktop-sized one
    const flameHeight = () =>
      0.58 *
      Math.min(1, joinEl.clientWidth / joinEl.clientHeight / SCENE_W) *
      layout(joinEl, '--flame', 1);
    let flameH = flameHeight();
    // each body's ink: randomly interpolated between the two approved
    // riser colors — warm white (#f0e8dd) and salmon (#d6855e)
    const emberMix = (t: number) =>
      `rgb(${Math.round(240 - 26 * t)}, ${Math.round(232 - 99 * t)}, ${Math.round(221 - 127 * t)})`;
    // horizontal position — every body enters at the flame's centre and fans
    // out along its own lane (b.fan) as it rises: one entry point, then a
    // clean spread that never packs side by side.
    // in flame heights (see flameH)
    const TIP = 0.85; // near the tip — full opacity by here (see the fade)
    const SEED = 0.7; // single central entry point, up in the flame's top third
    const SPAWN_GAP = 1.8; // seconds between emergences — a staggered trickle
    const fanX = (b: Riser) => {
      const rise = Math.max(0, (yb - b.y) / flameH);
      const up = Math.max(0, rise - SEED); // risen since the central entry
      // the lean, in HEIGHTS, from the height risen above the entry (also
      // in heights — never in widths, or a phone sprays them off both
      // edges): straight up out of the entry, then leaning out to ~25° at
      // the top of the screen at most. A candle's drift, not a fountain.
      const risen = up * flameH;
      const lean = Math.min(1, risen / 0.4) ** 0.8 * 0.45 * risen;
      const wander =
        (Math.sin(b.y * 3 + b.noisePh) * 0.018 +
          Math.sin(b.y * 6.5 + b.noisePh * 1.7) * 0.01) *
        Math.min(1, up * 4); // ~0 at the entry, so the point stays clean
      // b.x is a width fraction (drawn at b.x * rw); the section's box is
      // the canvas's, and is valid before sizeRain has run
      return (
        FLAME_X +
        (b.fan * lean * joinEl.clientHeight) / joinEl.clientWidth +
        wander
      );
    };
    const seedDrop = (b: Riser, initial: boolean) => {
      b.col = emberMix(rand());
      b.fan = (rand() - 0.5) * 2; // [-1, 1] — random flare heading + amount
      b.noisePh = rand() * TAU;
      // emerge ~halfway up: pre-populate SEED→top on first paint, else
      // (re)seed at the SEED height
      const seedY = yb - flameH * SEED;
      // reseeds sit EXACTLY at the entry (rise == SEED → opacity 0), so the
      // queue of waiting bodies is invisible, not a faint stack.
      b.y = initial ? seedY - rand() * (seedY + 0.05) : seedY;
      b.x = fanX(b);
      b.waiting = !initial;
      b.px = b.x; // previous x, for the movement-following heading
      b.hcR = 1; // heading (cos/sin); starts pointing straight up
      b.hsR = 0;
    };
    const drops: Riser[] = [];
    for (let i = 0; i < 35; i++) {
      // zero the riser fields before seeding so a complete body — never a
      // half-built one — is what enters the pool
      const b: Riser = Object.assign(dress({}, rand), {
        col: '',
        fan: 0,
        noisePh: 0,
        x: 0,
        y: 0,
        px: 0,
        v: 0,
        waiting: false,
        hcR: 1,
        hsR: 0,
        swayPh: 0,
        swayA: 0,
        swimPh: 0,
      });
      seedDrop(b, true);
      b.v = 0.02 + rand() * 0.035;
      b.swayPh = rand() * TAU;
      b.swayA = 4 + rand() * 9; // gentler — the flow field carries the spread now
      b.swimPh = rand() * TAU;
      drops.push(b);
    }
    const mkRock = (dx: number, cy: number, rx: number, ry: number): Rock => {
      const pts: [number, number][] = [];
      const n = 9;
      for (let i = 0; i < n; i++) {
        const ang = (i / n) * TAU;
        const j = 0.82 + rand() * 0.36; // hand wobble
        pts.push([Math.cos(ang) * rx * j, Math.sin(ang) * ry * j]);
      }
      // Re-centre. Every point carries its own random radius, so the wobble
      // leaves the outline's middle up to ~18% of a radius away from (cx,cy)
      // — about 10px on the front stone at a 900px viewport. Nothing noticed
      // while these were only decoration; the social links sit on their
      // centres now, so the centre has to be where it claims to be.
      // Shape is untouched: same rand() calls in the same order, just moved.
      const mx = pts.reduce((s, p) => s + p[0], 0) / n;
      const my = pts.reduce((s, p) => s + p[1], 0) / n;
      for (const p of pts) {
        p[0] -= mx;
        p[1] -= my;
      }
      return { dx, cy, pts };
    };
    // five rocks ringing the flame's mouth, mildly overlapping; centre drawn last (front)
    const rocks = ROCKS.map((r) => mkRock(r.dx, r.cy, r.rx, r.ry));
    // the logs, on their own rng: `rand` seeds the stones, then the flecks
    // and drops, and a rand() call added between them would reshuffle every
    // spark on the page. Each log keeps its own wobble — the outline's
    // radial jitter, the bark lines' bows — so the two are not one log twice.
    const logRand = mulberry32(1206);
    const logs = LOGS.map((l) => ({
      ...l,
      wob: Array.from({ length: 16 }, () => 0.9 + logRand() * 0.2),
      bark: [-0.5, 0.05, 0.5].map((y) => ({
        y: y + (logRand() - 0.5) * 0.12,
        x0: -0.82 + logRand() * 0.12,
        x1: 0.62 + logRand() * 0.14,
        bow: (logRand() - 0.5) * 0.5,
      })),
    }));

    const flecks: Fleck[] = [];
    for (let i = 0; i < 90; i++) {
      flecks.push({
        x: 0,
        y: 0,
        v: 0.06 + rand() * 0.16,
        drift: (rand() - 0.5) * 0.05,
        r: 0.8 + rand() * 1.8,
        ph: rand() * TAU,
        warm: rand(),
      });
    }
    const seedFleck = (f: Fleck, initial: boolean) => {
      f.x = FLAME_X + (rand() - 0.5) * 0.05;
      f.y = initial ? rand() * yb : yb - rand() * 0.1;
    };
    flecks.forEach((f) => seedFleck(f, true));
    let rw = 0;
    let rh = 0;
    // the scene unit (SCENE_W): a height, or less where the width is short
    let ru = 0;
    // scene x/y from the canvas's own numbers: dx from FLAME_X and cy from
    // FLAME_BASE, both in units
    const sceneX = (dx: number) => FLAME_X * rw + dx * ru;
    const sceneY = (cy: number) => yb * rh + (cy - FLAME_BASE) * ru;
    const sizeRain = () => {
      yb = layout(joinEl, '--b', FLAME_BASE);
      seat = layout(joinEl, '--seat', 1);
      flameH = flameHeight();
      // the section's box, same as the flame (see sizeFire)
      rw = Math.round(joinEl.clientWidth * dpr);
      rh = Math.round(joinEl.clientHeight * dpr);
      ru = Math.min(rh, rw / SCENE_W);
      // the DOM heads and links lay out in this same unit: hand it over as
      // measured, so the css min() (the pre-script value) can't disagree
      joinEl.style.setProperty('--u', `${ru / dpr}px`);
      c.width = rw;
      c.height = rh;
      c.style.width = `${joinEl.clientWidth}px`;
      c.style.height = `${joinEl.clientHeight}px`;
    };
    sizeRain();
    let rockGlow = 1;
    let rockBlur = 0;
    // the ember run the stones are outlined in, rebuilt per frame with the
    // canvas size. A lit stone fills with it instead of only wearing it.
    let rockInk: CanvasGradient | string = '#10120a';
    // per-stone 0..1, eased toward litRock over LIT_MS. Canvas has no
    // transitions, so the crossfade is a value advanced by dt each frame.
    const LIT_MS = 400;
    const litAmt = rocks.map(() => 0);
    const advanceLit = (dt: number) => {
      const step = (dt * 1000) / LIT_MS;
      for (let i = 0; i < litAmt.length; i++) {
        const target = i === litRock ? 1 : 0;
        const d = target - litAmt[i];
        litAmt[i] =
          Math.abs(d) <= step ? target : litAmt[i] + Math.sign(d) * step;
      }
    };
    const drawRock = (r: Rock, lit: number) => {
      const n = r.pts.length;
      ctx2.beginPath();
      for (let i = 0; i <= n; i++) {
        const p = r.pts[i % n];
        const q = r.pts[(i + 1) % n];
        const x1 = sceneX(r.dx + p[0]);
        const y1 = sceneY(r.cy) + p[1] * ru;
        const x2 = sceneX(r.dx + q[0]);
        const y2 = sceneY(r.cy) + q[1] * ru;
        if (i === 0) {
          ctx2.moveTo((x1 + x2) / 2, (y1 + y2) / 2);
        } else {
          ctx2.quadraticCurveTo(x1, y1, (x1 + x2) / 2, (y1 + y2) / 2);
        }
      }
      ctx2.closePath();
      ctx2.globalAlpha = 1;
      ctx2.shadowBlur = 0;
      // The crossfade: the cold fill always goes down, then the ember run is
      // laid over it at the eased amount. Canvas cannot interpolate a solid
      // to a gradient, but it can dissolve one into the other.
      ctx2.fillStyle = '#10120a';
      ctx2.fill();
      if (lit > 0) {
        ctx2.globalAlpha = lit;
        ctx2.fillStyle = rockInk;
        ctx2.fill();
        ctx2.globalAlpha = 1;
      }
      // and the breath fades out as it lights — a stone someone is pointing
      // at holds still and burns. This stroke carries the glow.
      ctx2.strokeStyle = rockInk;
      ctx2.globalAlpha = rockGlow + (1 - rockGlow) * lit;
      ctx2.shadowColor = 'rgba(226, 88, 34, 0.85)';
      ctx2.shadowBlur = rockBlur + Math.max(0, 26 * dpr - rockBlur) * lit;
      ctx2.stroke();
      ctx2.shadowBlur = 0;
      // Then the rim darkens over it, on the same eased value. Everything on
      // a lit stone goes to silhouette — rim and icon both — so the ember
      // reads as coming from inside it. Shadow is off for this pass: the
      // glow belongs to the stroke above, and doubling it blows out.
      if (lit > 0) {
        ctx2.strokeStyle = '#10120a';
        ctx2.globalAlpha = lit;
        ctx2.stroke();
      }
      ctx2.globalAlpha = 1;
    };
    let joinVisible = false;
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(
        (es) => {
          joinVisible = es.some((en) => en.isIntersecting);
        },
        { threshold: 0.02 },
      ).observe(joinEl);
    } else {
      joinVisible = true;
    }
    type Log = (typeof logs)[number];
    // The log: in its own frame (origin at the centre, x along the length),
    // the body is a capsule — two half-ellipses joined by the top and bottom
    // edges — sampled at 16 points, each pushed in or out by its wobble and
    // smoothed through midpoints like the stones. Then the end grain, a full
    // ellipse at the outer end with two rings inside, and the bark: three
    // bowed lines along the body, fainter. All in the ring's ink; the fill
    // and glow are the stones' so the seats belong to the same fire.
    const drawLog = (l: Log) => {
      const out = Math.sign(l.dx);
      const Lg = l.rx * ru,
        T = l.ry * ru,
        E = T * 0.42; // the end cap's half-width: a cylinder seen a little from the side
      ctx2.save();
      ctx2.translate(sceneX(l.dx * seat), sceneY(l.cy));
      ctx2.rotate(l.tilt);
      const pts: [number, number][] = [];
      const n = l.wob.length;
      for (let i = 0; i < n; i++) {
        // walk the capsule: right cap (−90°..90°), top edge, left cap, bottom
        const u = i / n;
        let x: number, y: number;
        if (u < 0.25) {
          const a = -Math.PI / 2 + (u / 0.25) * Math.PI;
          x = Lg - E + Math.cos(a) * E;
          y = Math.sin(a) * T;
        } else if (u < 0.5) {
          x = Lg - E - ((u - 0.25) / 0.25) * 2 * (Lg - E);
          y = T;
        } else if (u < 0.75) {
          const a = Math.PI / 2 + ((u - 0.5) / 0.25) * Math.PI;
          x = -(Lg - E) + Math.cos(a) * E;
          y = Math.sin(a) * T;
        } else {
          x = -(Lg - E) + ((u - 0.75) / 0.25) * 2 * (Lg - E);
          y = -T;
        }
        pts.push([x * (0.98 + (l.wob[i] - 1) * 0.3), y * l.wob[i]]);
      }
      ctx2.beginPath();
      for (let i = 0; i <= n; i++) {
        const p = pts[i % n],
          q = pts[(i + 1) % n];
        if (i === 0) {
          ctx2.moveTo((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
        } else {
          ctx2.quadraticCurveTo(
            p[0],
            p[1],
            (p[0] + q[0]) / 2,
            (p[1] + q[1]) / 2,
          );
        }
      }
      ctx2.closePath();
      ctx2.globalAlpha = 1;
      ctx2.shadowBlur = 0;
      ctx2.fillStyle = '#10120a';
      ctx2.fill();
      ctx2.strokeStyle = rockInk;
      ctx2.globalAlpha = rockGlow;
      ctx2.shadowColor = 'rgba(226, 88, 34, 0.85)';
      ctx2.shadowBlur = rockBlur;
      ctx2.stroke();
      ctx2.shadowBlur = 0;
      // end grain: the cut face, rings inside it
      for (const k of [1, 0.62, 0.28]) {
        ctx2.beginPath();
        ctx2.ellipse(
          out * (Lg - E),
          0,
          E * k,
          T * k * (k === 1 ? 1 : 0.92),
          0,
          0,
          TAU,
        );
        if (k === 1) {
          ctx2.fill();
        }
        ctx2.globalAlpha = k === 1 ? rockGlow : rockGlow * 0.6;
        ctx2.stroke();
      }
      // bark: along the body, stopping short of the cut face
      ctx2.globalAlpha = rockGlow * 0.55;
      for (const b of l.bark) {
        ctx2.beginPath();
        ctx2.moveTo(b.x0 * Lg, b.y * T);
        ctx2.quadraticCurveTo(
          ((b.x0 + b.x1) / 2) * Lg,
          (b.y + b.bow) * T,
          b.x1 * Lg * (out > 0 ? 1 : 1.1),
          b.y * T,
        );
        ctx2.stroke();
      }
      ctx2.globalAlpha = 1;
      ctx2.restore();
    };

    // a body sitting on a log, facing us — the show's own stick figure (see
    // the episode end-frame): one vertical torso line from the hip to the
    // chin, arms an inverted V from the shoulder, legs bent at the knee
    // toward the fire. The head is not drawn — it's the
    // DOM cutout the component stamps on the neck (SEAT is the contract).
    // Still, on purpose: the fire moves, the sitters don't, and a breathing
    // body under a still photograph reads as a glitch.
    const sitterInk = () => {
      ctx2.strokeStyle = '#000'; // a silhouette against the glow
      ctx2.globalAlpha = 1;
      ctx2.lineWidth = Math.max(1.5 * dpr, 0.0036 * ru);
      ctx2.shadowBlur = 0;
    };
    // the arm on the fire side hangs lower, nearly straight, and its hand
    // drops behind the log — so it's painted BEFORE the log covers it.
    const drawNearArm = (l: (typeof LOGS)[number]) => {
      const f = -Math.sign(l.dx);
      const hx = sceneX(l.dx * seat);
      const hy = sceneY(l.cy - l.ry);
      const u = ru;
      const sy = hy - SEAT.torso * u;
      sitterInk();
      ctx2.beginPath();
      ctx2.moveTo(hx, sy);
      ctx2.lineTo(hx + f * 0.022 * u, sy + 0.034 * u);
      ctx2.lineTo(hx + f * 0.032 * u, hy + 0.014 * u);
      ctx2.stroke();
      ctx2.globalAlpha = 1;
    };
    const drawSitter = (l: (typeof LOGS)[number]) => {
      const f = -Math.sign(l.dx); // +1 faces right, toward the flame
      const hx = sceneX(l.dx * seat);
      const hy = sceneY(l.cy - l.ry);
      const u = ru;
      const sy = hy - SEAT.torso * u; // shoulder
      sitterInk();
      ctx2.beginPath();
      // torso, up past the shoulder and under the chin of the photo
      ctx2.moveTo(hx, hy);
      ctx2.lineTo(hx, sy - (SEAT.neck + 0.006) * u);
      // far arm: shoulder, elbow out, hand down on the log's top edge
      // beside the hip (the near arm is drawNearArm, under the log)
      ctx2.moveTo(hx, sy);
      ctx2.lineTo(hx - f * 0.028 * u, sy + 0.03 * u);
      ctx2.lineTo(hx - f * 0.022 * u, hy);
      // legs, knees up toward the fire: thigh forward and above the log's
      // top edge (a level thigh vanishes into that outline), shin down to
      // the ground in front of the log. the second leg sits back a touch.
      for (const [k, d] of [
        [0.04, 0],
        [0.032, 0.005],
      ]) {
        ctx2.moveTo(hx, hy);
        ctx2.lineTo(hx + f * k * u, hy - (0.024 - d) * u);
        ctx2.lineTo(hx + f * (k + 0.008) * u, hy + (0.04 + d) * u);
      }
      ctx2.stroke();
      ctx2.globalAlpha = 1;
    };
    const drawRain = (t: number) => {
      ctx2.clearRect(0, 0, rw, rh);
      ctx2.lineCap = 'round';
      ctx2.lineJoin = 'round';
      const h0 = 0.02 * S;
      ctx2.lineWidth = Math.max(S * 0.0008, h0 * 0.09);
      for (const b of drops) {
        // they take form as they rise out of the flame: 0 at the mouth,
        // fading into full existence by the tip — just as they start drifting
        const a = Math.min(
          1,
          Math.max(0, ((yb - b.y) / flameH - SEED) / (TIP - SEED)),
        );
        if (a <= 0.01) {
          continue;
        }
        ctx2.globalAlpha = 0.92 * a;
        ctx2.strokeStyle = b.col;
        const path = new Path2D();
        const px = b.x * rw + Math.sin(t * 0.6 + b.swayPh) * b.swayA * dpr;
        addBody(
          path,
          px,
          b.y * rh,
          b.hcR,
          b.hsR,
          h0 * b.size,
          b,
          h0 * b.size >= HEAD_PX,
          0.13 * Math.sin(t * 1.6 + b.swimPh),
          0.07 * Math.sin(t * 1.9 + b.swimPh + 1.7),
        );
        ctx2.stroke(path);
      }
      ctx2.globalAlpha = 1;
      for (const f of flecks) {
        const rise = Math.max(0, (yb - f.y) / flameH);
        ctx2.globalAlpha = Math.max(0, 0.9 - rise * 0.78); // gone ~a flame above the tip
        ctx2.fillStyle = f.warm > 0.5 ? '#f5b942' : '#e25822';
        ctx2.beginPath();
        ctx2.arc(
          f.x * rw + Math.sin(t * 1.3 + f.ph) * 5 * dpr,
          f.y * rh,
          f.r * dpr,
          0,
          TAU,
        );
        ctx2.fill();
      }
      ctx2.globalAlpha = 1;
      ctx2.fillStyle = '#10120a';
      const rockGrad = ctx2.createLinearGradient(
        sceneX(-EMBER_HALF_SPAN),
        0,
        sceneX(EMBER_HALF_SPAN),
        0,
      );
      for (const [at, col] of EMBER_STOPS) {
        rockGrad.addColorStop(at, col);
      }
      ctx2.strokeStyle = rockGrad;
      rockInk = rockGrad;
      ctx2.lineWidth = Math.max(S * 0.0008, h0 * 0.1);
      const pulse = 0.5 + 0.5 * Math.sin(t * 0.85); // ~7s breath
      rockGlow = 0.45 + 0.55 * pulse;
      rockBlur = (5 + 20 * pulse) * dpr;
      for (let i = 0; i < rocks.length; i++) {
        drawRock(rocks[i], litAmt[i]);
      }
      for (const l of logs) {
        drawNearArm(l);
        drawLog(l);
        drawSitter(l);
      }
    };
    watchScene(joinEl, () => {
      sizeRain();
      // Resizing clears both canvases. Reduced motion has no animation
      // loop to repaint the logs and people.
      if (still || motion.paused) {
        drawRain(8);
      }
    });
    if (still) {
      drawRain(8);
      return;
    }
    drawRain(0); // warm draw — allocations + first strokes happen off-screen
    let last = performance.now();
    let nextSpawn = 0; // gate: at most one body emerges per SPAWN_GAP
    // spawn sequence: each emergence's lane is the PREVIOUS one stepped by the
    // golden angle (over the [-1,1] span), so the stream never repeats, fills
    // the fan evenly over time, and no two consecutive bodies land near each
    // other — the "previous offsets the next" you get from a generator, but
    // it's just this one running value.
    let fanSeq = rand() * 2 - 1;
    const GOLDEN = 2 * 0.618033988749895;
    const loop = (now: number) => {
      if (!joinVisible || motion.paused) {
        last = now;
        requestAnimationFrame(loop);
        return;
      }
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      advanceLit(dt);
      const nowS = now / 1000;
      for (const b of drops) {
        if (b.waiting) {
          // hold at the entry (invisible, at the fade-zero line) until its
          // staggered turn; on emergence, take the next golden-stepped lane
          if (nowS >= nextSpawn) {
            b.waiting = false;
            nextSpawn = nowS + SPAWN_GAP;
            fanSeq = ((fanSeq + 1 + GOLDEN) % 2) - 1;
            b.fan = fanSeq;
          } else {
            continue;
          }
        }
        b.y -= b.v * dt;
        b.x = fanX(b);
        // heading follows movement: the head points along the velocity
        // (mostly up, leaning toward the horizontal drift). Smoothed so the
        // wander doesn't make it twitch.
        const mdx = b.x - b.px;
        const mUp = Math.max(b.v * dt, 1e-5); // upward step (screen-up = +)
        const ml = Math.hypot(mdx, mUp);
        const tcR = mUp / ml;
        const tsR = mdx / ml;
        const hc = b.hcR + (tcR - b.hcR) * 0.12;
        const hs = b.hsR + (tsR - b.hsR) * 0.12;
        const hl = Math.hypot(hc, hs) || 1;
        b.hcR = hc / hl;
        b.hsR = hs / hl;
        b.px = b.x;
        if (b.y < -0.08 || b.x < -0.06 || b.x > 1.06) {
          seedDrop(b, false);
        }
      }
      for (const f of flecks) {
        f.y -= f.v * dt;
        f.x += f.drift * dt;
        if (f.y < 0.05 || f.x < 0 || f.x > 1) {
          seedFleck(f, false);
        }
      }
      drawRain(now / 1000);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // The join form is live immediately. Allocate its two canvases only as
  // the second scene enters view, including direct links to #join.
  const join = document.getElementById('join');
  function lightFire() {
    setTimeout(rain, 0);
    mountFire(must<HTMLCanvasElement>('#fire'), join);
  }
  if (join && 'IntersectionObserver' in window) {
    const nearby = new IntersectionObserver(
      (entries) => {
        if (
          entries.some(
            (entry) => entry.isIntersecting && entry.intersectionRatio >= 0.01,
          )
        ) {
          nearby.disconnect();
          lightFire();
        }
      },
      { threshold: 0.01 },
    );
    nearby.observe(join);
  } else if (join) {
    setTimeout(lightFire, 0);
  }

  function readView(): SeaView {
    cw = document.documentElement.clientWidth;
    ch = document.documentElement.clientHeight;
    canvas.style.width = `${cw}px`;
    canvas.style.height = `${ch}px`;
    const wordmark = must<HTMLElement>('.wordmark');
    return {
      cw,
      ch,
      dpr,
      fontPx: parseFloat(getComputedStyle(wordmark).fontSize),
    };
  }

  function ready(controls: SeaControls) {
    sea = controls;
    sea.visible(seaVisible && !motion.paused);
    runDiveIntro(sea.glDive);
    let timer: ReturnType<typeof setTimeout>;
    const resize = () => {
      const vv = window.visualViewport;
      if (vv && vv.scale !== 1) {
        return;
      }
      const de = document.documentElement;
      if (de.clientWidth === cw && de.clientHeight === ch) {
        return;
      }
      clearTimeout(timer);
      timer = setTimeout(() => controls.resize(readView()), 150);
    };
    addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    resize();
  }

  function freshCanvas() {
    // Once a context is created or transferred it cannot change renderers.
    const next = canvas.cloneNode(false) as HTMLCanvasElement;
    canvas.replaceWith(next);
    canvas = next;
  }

  function onPage() {
    try {
      const gl = canvas.getContext('webgl2', { ...contextOptions });
      if (gl) {
        ready(startSea(gl, readView(), still, doDive));
        return;
      }
    } catch {
      freshCanvas();
    }
    startCanvas2D(canvas.getContext('2d'));
  }

  function bootSea() {
    if (!canvas.transferControlToOffscreen || typeof Worker === 'undefined') {
      onPage();
      return;
    }
    let worker: Worker | undefined;
    function fallback() {
      worker?.terminate();
      freshCanvas();
      onPage();
    }
    try {
      const thread = new Worker(new URL('./sea.worker.ts', import.meta.url), {
        type: 'module',
      });
      worker = thread;
      thread.onerror = fallback;
      const send = (message: SeaMessage) => thread.postMessage(message);
      thread.onmessage = ({ data }: MessageEvent<boolean | null>) => {
        thread.onerror = null;
        if (data === null) {
          fallback();
          return;
        }
        ready({
          glDive: data,
          resize: (view) => send({ type: 'resize', view }),
          visible: (on) => send({ type: 'visible', on }),
          release: () => send({ type: 'release' }),
        });
      };
      const surface = canvas.transferControlToOffscreen();
      const msg: SeaMessage = {
        type: 'start',
        canvas: surface,
        view: readView(),
        still,
        doDive,
      };
      thread.postMessage(msg, [surface]);
    } catch {
      fallback();
    }
  }

  // The arrival choreography measures the actual wordmark's letter boxes.
  if (document.fonts?.load) {
    document.fonts.load("400 100px 'Pyre Display'").then(bootSea, bootSea);
  } else {
    bootSea();
  }
}
