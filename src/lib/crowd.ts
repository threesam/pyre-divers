/** Seeded PRNG. The same souls every load. */
export type Rand = () => number;

/**
 * A dressed body: limb directions baked to cos/sin so neither the shader nor
 * the 2D path has to run trigonometry per frame. `off`/`r0` are set only for
 * bodies seeded onto a spiral lane.
 */
export interface Pose {
  drift: number;
  size: number;
  off?: number;
  r0?: number;
  hJit: number;
  cR: number;
  sR: number;
  cJ: number;
  sJ: number;
  arm: number;
  leg: number;
  aLx: number;
  aLy: number;
  aRx: number;
  aRy: number;
  lLx: number;
  lLy: number;
  lRx: number;
  lRy: number;
}

/** Seeded onto a log-spiral lane — the swarm and the 2D fallback's rails. */
export type SpiralBody = Pose & { lane: number; phi: number };
/** A swarm particle: spiral-seeded, plus its place in the speed distribution. */
export type FieldBody = SpiralBody & { frac: number };
// ── seeded rng: the same souls every load
export function mulberry32(seed: number): Rand {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const TAU = Math.PI * 2;
const PI = Math.PI;
// geometry — matched to the cover artwork
export const LANES = 3;
export const R_START = 0.72; // spiral starts past every corner
export const K = 0.02124; // log-spiral pitch
// size floor: inner bodies stay big enough to overlap into solid ink
export const H_MIN = 0.013;
const GAP = 1 - Math.exp((-TAU * K) / LANES); // ring gap as a fraction of r
export const PHI_T = Math.log(R_START / 0.004) / K; // fallback: full span rim → drain
export const OMEGA = TAU / 64; // fallback rotation: one rev per 64 s
const TILT = PI + Math.atan(K); // rail heading: tangent + pitch
export const HEAD_PX = 9; // bodies at least this tall get a head
// how far the vortex eases back at a perfectly square frame — see fieldSize()
const SQUARE_EASE = 0.272;

// ── pose library. Constrained by construction so the crowd never reads
// as anatomically wrong, and with headroom for the ±swim (see uSwim):
//   arms  — always down-and-out, never past ~81° from the torso (feet-ward,
//           = PI/2), so the ±7.5° arm swim stays ≤ 90°. Each side splays
//           independently for variety, never up over the shoulders.
//   legs  — down, splayed, always ≥ 30° apart at rest, so the ±8° (counter-
//           phase) leg swim keeps them ≥ 20° from each other.
function makePose(rand: Rand) {
  const DOWN = PI * 0.5;
  const armCap = 1.42; // ~81° — the hard cap before swim
  const aL = DOWN + (0.1 + rand() * (armCap - 0.1)); // down-left
  const aR = DOWN - (0.1 + rand() * (armCap - 0.1)); // down-right
  const half = 0.26 + rand() * 0.36; // half-separation, 15°–36° (≥30° apart)
  const lL = DOWN + half;
  const lR = DOWN - half;
  const tuck = rand() < 0.12 ? 0.62 : 1; // occasional pulled-in limbs
  return {
    aL,
    aR,
    lL,
    lR,
    arm: tuck * (0.86 + rand() * 0.26),
    leg: tuck * (0.86 + rand() * 0.26),
  };
}

// Dresses a seed in place and hands it back widened. The draw order below is
// load-bearing: the seeded rng makes the same crowd every visit, so moving a
// rand() call rebuilds the artwork.
export function dress<T extends object>(seed: T, rand: Rand): T & Pose {
  // Only lane-seeded bodies carry spiral coordinates — the phyllotaxis disc,
  // the pile and the risers all pass different shapes through here.
  const { lane, phi } = seed as { lane?: number; phi?: number };
  const drift = (rand() + rand() - 1) * 0.8 * GAP;
  const size = 0.86 + rand() * 0.26;
  const spiral =
    lane === undefined
      ? null
      : {
          off: lane * (TAU / LANES) + (rand() - 0.5) * 0.03,
          r0: R_START * Math.exp(-K * (phi ?? 0)),
        };
  // heading jitter off the spiral base line (velocity ≈ the spiral tangent).
  // capped at ±69° (1.204 rad) so no body ever points wildly across the flow.
  const hJit = Math.max(
    -1.204,
    Math.min(
      1.204,
      (rand() - 0.5) * 0.55 + (rand() < 0.07 ? (rand() - 0.5) * 2.4 : 0),
    ),
  );
  const p = makePose(rand);
  return Object.assign(seed, {
    drift,
    size,
    ...(spiral ?? {}),
    hJit,
    cR: Math.cos(TILT + hJit),
    sR: Math.sin(TILT + hJit),
    cJ: Math.cos(hJit),
    sJ: Math.sin(hJit), // jitter alone, for velocity-oriented bodies
    arm: 0.36 * p.arm,
    leg: 0.36 * p.leg,
    aLx: Math.cos(p.aL),
    aLy: Math.sin(p.aL),
    aRx: Math.cos(p.aR),
    aRy: Math.sin(p.aR),
    lLx: Math.cos(p.lL),
    lLy: Math.sin(p.lL),
    lRx: Math.cos(p.lR),
    lRy: Math.sin(p.lR),
  });
}

export function fieldSize(W: number, H: number) {
  // Diagonal-based so the spiral reaches the corners at any aspect (it starts
  // at R_START, and 0.72 * 0.7 ~= half a diagonal). Eased back down as the
  // frame approaches 1:1, because the diagonal outruns the frame there —
  // 1.41x the side at square against only 1.15x the width at 16:9 — which
  // scaled the whole vortex up and let the drain's knot spread a dark haze
  // across the middle instead of holding a tight eye.
  // Driven by aspect, NOT by a cap against the long edge: any long-edge
  // coefficient tight enough to help at square (<0.803) also engages at 16:9
  // and shrinks the vortex on the view everyone actually sees.
  // The ramp starts at 0.62, below every real landscape aspect and every
  // phone portrait, so those are untouched to the pixel. What it gives up
  // near square is literal corner coverage, which the edge veil is already
  // ~92% opaque over — see #splash::after.
  const aspect = Math.min(W, H) / Math.max(W, H); // 1 at square
  const towardSquare = Math.max(0, (aspect - 0.62) / 0.38);
  return Math.round(0.7 * Math.hypot(W, H) * (1 - towardSquare * SQUARE_EASE));
}
