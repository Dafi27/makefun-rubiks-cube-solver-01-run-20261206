// Rubik's Cube solver — Kociemba two-phase search, written from scratch for
// make.fun's rubiks-cube-solver-01-run-20261206 bounty.
//
// One program answers a whole set of cubes in one run: it reads
// <input>/<id>/cube.txt (a 54-letter facelet string, Kociemba order, faces
// U R F D L B) and writes <input>/<id>/solution.txt's answer as
// <output>/<id>/solution.txt, a space-separated move string in the
// half-turn metric (U, U2, U' each count one move).
//
// Method: a cubie model (corner/edge permutation + orientation) with
// Kociemba coordinates — twist (3^7), flip (2^11) and UD-slice (495) for
// phase 1, corner permutation (8!), U/D-edge permutation (8!) and slice
// permutation (4!) for phase 2. All move and pruning tables are built at
// start-up by breadth-first search, so the run is fully deterministic:
// the search is cut off by a fixed node budget, never by the clock, and
// two executions write the same bytes.
//
// The search minimises the total length: phase 1 is enumerated at
// increasing depth, several distinct phase-1 landings are tried per depth,
// and phase 2 is solved at its own minimal depth for each landing, keeping
// the shortest merged sequence found inside the node budget.
//
// Plain JavaScript in a .ts file (erasable syntax only), Node 22, no
// dependencies, no network, no clock reads.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model

export const FACES = 'URFDLB';
export const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// A move number is face * 3 + power: power 0 a quarter turn, 1 a half turn,
// 2 a counter-clockwise quarter turn. Faces in FACES order: U R F D L B.

// The six clockwise quarter turns, as cubie permutations and orientation
// deltas. Corner slots in order URF UFL ULB UBR DFR DLF DBL DRB; edge
// slots in order UR UF UL UB DR DF DL DB FR FL BL BR. A turn sends the
// cubie at slot `from` to slot `to`, and twists it by the delta at `to`.
const B_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U
  [4, 1, 2, 0, 7, 5, 6, 3], // R
  [1, 5, 2, 3, 0, 4, 6, 7], // F
  [0, 1, 2, 3, 5, 6, 7, 4], // D
  [0, 2, 6, 3, 4, 1, 5, 7], // L
  [0, 1, 3, 7, 4, 5, 2, 6], // B
];
const B_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const B_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B
];
const B_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

export function identityCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

export function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// One clockwise quarter turn of face f, in place.
export function applyFace(c, f) {
  const cp = B_CP[f];
  const co = B_CO[f];
  const ep = B_EP[f];
  const eo = B_EO[f];
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const from = cp[to];
    ncp[to] = c.cp[from];
    nco[to] = (c.co[from] + co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = ep[to];
    nep[to] = c.ep[from];
    neo[to] = (c.eo[from] + eo[to]) % 2;
  }
  c.cp = ncp;
  c.co = nco;
  c.ep = nep;
  c.eo = neo;
  return c;
}

export function applyMove(c, m) {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyFace(c, f);
  return c;
}

export function applyMoveList(c, moves) {
  for (const m of moves) applyMove(c, m);
  return c;
}

export function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------------ facelet strings

// Facelet slots of each corner and edge, in the net of the kit's cube spec:
// faces U R F D L B, nine facelets each, read row by row as seen from
// outside, U up for R, F, L and B. Slot index = 9 * face + (row * 3 + col).
const CORNER_FACELET = [
  [8, 9, 20], // URF: U9 R1 F3
  [6, 18, 38], // UFL: U7 F1 L3
  [0, 36, 47], // ULB: U1 L1 B3
  [2, 45, 11], // UBR: U3 B1 R3
  [29, 26, 15], // DFR: D3 F9 R7
  [27, 44, 24], // DLF: D1 L9 F7
  [33, 53, 42], // DBL: D7 B9 L7
  [35, 17, 51], // DRB: D9 R9 B7
];
const EDGE_FACELET = [
  [5, 10], // UR
  [7, 19], // UF
  [3, 37], // UL
  [1, 46], // UB
  [32, 16], // DR
  [28, 25], // DF
  [30, 43], // DL
  [34, 52], // DB
  [23, 12], // FR
  [21, 41], // FL
  [50, 39], // BL
  [48, 14], // BR
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

export function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

export function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = identityCube();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0) return null;
    c.cp[i] = j;
    c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0) return null;
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------- coordinates

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];

function binom(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Corner twist: the first seven corners' orientations as a base-3 number.
export function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

// Edge flip: the first eleven edges' orientations as bits.
export function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = (f << 1) | eo[i];
  return f;
}

// UD-slice: which four of the twelve edge slots hold a slice edge
// (FR, FL, BL, BR). Ranked by the combinatorial number system on the
// mirrored positions, so the solved cube (slice edges in slots 8..11)
// has index 0.
export function sliceOf(ep) {
  const p = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) p.push(i);
  const r0 = 11 - p[3];
  const r1 = 11 - p[2];
  const r2 = 11 - p[1];
  const r3 = 11 - p[0];
  return binom(r0, 1) + binom(r1, 2) + binom(r2, 3) + binom(r3, 4);
}

// Factorial number system rank of a permutation of 0..n-1.
export function permIndex(a) {
  let idx = 0;
  for (let i = 0; i < a.length; i++) {
    let smaller = 0;
    for (let j = i + 1; j < a.length; j++) if (a[j] < a[i]) smaller++;
    idx += smaller * FACT[a.length - 1 - i];
  }
  return idx;
}

export function cornerPermOf(cp) {
  return permIndex(cp);
}

export function edgePerm8Of(ep) {
  return permIndex(ep.slice(0, 8));
}

export function slicePermOf(ep) {
  return permIndex([ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8]);
}

function permFromIndex(idx, n) {
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const a = [];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = Math.floor(idx / f);
    idx -= q * f;
    a.push(pool.splice(q, 1)[0]);
  }
  return a;
}

function twistCo(t) {
  const co = new Array(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = Math.floor(t / 3);
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

function flipEo(f) {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f & 1;
    sum += eo[i];
    f >>= 1;
  }
  // A real cube's edge orientations sum to an even number, so the twelfth
  // edge's orientation is fixed by the other eleven; the representative
  // must honour that, or a move that brings that edge into the tracked
  // eleven reads the wrong orientation.
  eo[11] = sum % 2;
  return eo;
}

function slicePositions(s) {
  const r = [0, 0, 0, 0];
  let rem = s;
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (binom(n + 1, k) <= rem) n++;
    r[k - 1] = n;
    rem -= binom(n, k);
  }
  return [11 - r[3], 11 - r[2], 11 - r[1], 11 - r[0]];
}

// ------------------------------------------------------- move tables (18 moves)

// The 18 moves as composed cubie transforms.
const MOVE = [];
for (let m = 0; m < 18; m++) {
  const c = identityCube();
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyFace(c, f);
  MOVE.push(c);
}

// Phase 2 moves only: U U2 U' D D2 D' R2 L2 F2 B2.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

let TWIST_MOVE;
let FLIP_MOVE;
let SLICE_MOVE;
let CORNER_MOVE;
let EDGE_MOVE;
let SLICE4_MOVE;
let PRUNE_ST; // slice x twist, phase 1
let PRUNE_SF; // slice x flip, phase 1
let PRUNE_CS; // corner perm x slice perm, phase 2
let PRUNE_ES; // edge perm x slice perm, phase 2

function buildMoveTables() {
  TWIST_MOVE = new Int32Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = twistCo(t);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = (co[mv.cp[to]] + mv.co[to]) % 3;
      TWIST_MOVE[t * 18 + m] = twistOf(nc);
    }
  }
  FLIP_MOVE = new Int32Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = flipEo(f);
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = (eo[mv.ep[to]] + mv.eo[to]) % 2;
      FLIP_MOVE[f * 18 + m] = flipOf(ne);
    }
  }
  SLICE_MOVE = new Int32Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const pos = slicePositions(s);
    const ep = new Array(12);
    let si = 0;
    let oi = 0;
    for (let i = 0; i < 12; i++) {
      if (si < 4 && pos[si] === i) {
        ep[i] = 8 + si;
        si++;
      } else {
        ep[i] = oi;
        oi++;
      }
    }
    for (let m = 0; m < 18; m++) {
      const mv = MOVE[m];
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = ep[mv.ep[to]];
      SLICE_MOVE[s * 18 + m] = sliceOf(ne);
    }
  }
  CORNER_MOVE = new Int32Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    const cp = permFromIndex(p, 8);
    for (let j = 0; j < 10; j++) {
      const mv = MOVE[P2MOVES[j]];
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = cp[mv.cp[to]];
      CORNER_MOVE[p * 10 + j] = permIndex(nc);
    }
  }
  EDGE_MOVE = new Int32Array(40320 * 10);
  for (let p = 0; p < 40320; p++) {
    const ep = permFromIndex(p, 8);
    for (let j = 0; j < 10; j++) {
      const mv = MOVE[P2MOVES[j]];
      const ne = new Array(8);
      for (let to = 0; to < 8; to++) ne[to] = ep[mv.ep[to]];
      EDGE_MOVE[p * 10 + j] = permIndex(ne);
    }
  }
  SLICE4_MOVE = new Int32Array(24 * 10);
  for (let p = 0; p < 24; p++) {
    const sp = permFromIndex(p, 4);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, 8 + sp[0], 8 + sp[1], 8 + sp[2], 8 + sp[3]];
    for (let j = 0; j < 10; j++) {
      const mv = MOVE[P2MOVES[j]];
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = ep[mv.ep[to]];
      SLICE4_MOVE[p * 10 + j] = slicePermOf(ne);
    }
  }
}

// Breadth-first depths over a pair of coordinates, from the solved pair
// (index 0). tableA/tableB move the two coordinates; `moves` is the move
// count (18 for phase 1, 10 for phase 2). Unreachable pairs keep 255.
function buildPrune(tableA, tableB, countA, countB, moves) {
  const size = countA * countB;
  const prune = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  prune[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const idx = queue[head++];
    const d = prune[idx] + 1;
    const a = (idx / countB) | 0;
    const b = idx % countB;
    const baseA = a * moves;
    const baseB = b * moves;
    for (let m = 0; m < moves; m++) {
      const nidx = tableA[baseA + m] * countB + tableB[baseB + m];
      if (prune[nidx] === 255) {
        prune[nidx] = d;
        queue[tail++] = nidx;
      }
    }
  }
  return prune;
}

let tablesBuilt = false;
export function buildTables() {
  if (tablesBuilt) return;
  buildMoveTables();
  PRUNE_ST = buildPrune(SLICE_MOVE, TWIST_MOVE, 495, 2187, 18);
  PRUNE_SF = buildPrune(SLICE_MOVE, FLIP_MOVE, 495, 2048, 18);
  PRUNE_CS = buildPrune(CORNER_MOVE, SLICE4_MOVE, 40320, 24, 10);
  PRUNE_ES = buildPrune(EDGE_MOVE, SLICE4_MOVE, 40320, 24, 10);
  tablesBuilt = true;
}

// Test accessors (used by the local test harness only; the entry never calls them).
export function debugTables() {
  buildTables();
  return {
    TWIST_MOVE, FLIP_MOVE, SLICE_MOVE, CORNER_MOVE, EDGE_MOVE, SLICE4_MOVE,
    PRUNE_ST, PRUNE_SF, PRUNE_CS, PRUNE_ES, P2MOVES,
  };
}
export function debugCoords() {
  return { twistCo, flipEo, slicePositions, permFromIndex };
}

// ------------------------------------------------------------------- searching

// Fixed work budgets, so the run is deterministic: the search is cut off by
// nodes spent, never by the clock.
const NODE_LIMIT = 150000000;
const P1_CAP = 5000; // phase-1 landings tried per depth
// Phase-1 depths tried past the heuristic lower bound. A deeper phase 1
// only helps if its phase 2 is shorter by at least as much, which gets
// rarer the deeper it goes; past this the nodes buy almost nothing.
const D1_EXTRA = 4;

let nodesUsed = 0;
let outOfBudget = false;
let p1Target = 0;
let p1Path = new Int16Array(24);
let p1Sols = [];
let p1Done = false;
let p2Target = 0;
let p2Path = new Int16Array(24);
let p2Found = null;

function countNode() {
  nodesUsed++;
  if (nodesUsed >= NODE_LIMIT) outOfBudget = true;
}

function h1(twist, flip, slice) {
  const a = PRUNE_ST[slice * 2187 + twist];
  const b = PRUNE_SF[slice * 2048 + flip];
  return a > b ? a : b;
}

function h2(cp, ep, sp) {
  const a = PRUNE_CS[cp * 24 + sp];
  const b = PRUNE_ES[ep * 24 + sp];
  return a > b ? a : b;
}

// Phase-1 depth-first search to depth p1Target, collecting up to P1_CAP
// distinct landings in the G1 subgroup (twist, flip and slice all solved).
// Never turns the same face twice in a row: two same-face turns always
// collapse into one move, so no shortest solution needs them.
function dfs1(twist, flip, slice, depth, prevFace) {
  countNode();
  if (outOfBudget || p1Done) return;
  const h = h1(twist, flip, slice);
  if (h === 0) {
    p1Sols.push(Array.from(p1Path.subarray(0, depth)));
    if (p1Sols.length >= P1_CAP) p1Done = true;
    return;
  }
  if (depth === p1Target) return;
  if (depth + h > p1Target) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    p1Path[depth] = m;
    dfs1(
      TWIST_MOVE[twist * 18 + m],
      FLIP_MOVE[flip * 18 + m],
      SLICE_MOVE[slice * 18 + m],
      depth + 1,
      face,
    );
    if (outOfBudget || p1Done) return;
  }
}

// Phase-2 depth-first search to depth p2Target over the ten G1 moves.
function dfs2(cp, ep, sp, depth, prevFace) {
  countNode();
  if (outOfBudget || p2Found !== null) return;
  const h = h2(cp, ep, sp);
  if (h === 0) {
    p2Found = Array.from(p2Path.subarray(0, depth));
    return;
  }
  if (depth === p2Target) return;
  if (depth + h > p2Target) return;
  for (let j = 0; j < 10; j++) {
    const m = P2MOVES[j];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    p2Path[depth] = m;
    dfs2(
      CORNER_MOVE[cp * 10 + j],
      EDGE_MOVE[ep * 10 + j],
      SLICE4_MOVE[sp * 10 + j],
      depth + 1,
      face,
    );
    if (outOfBudget || p2Found !== null) return;
  }
}

// Merge two move lists, collapsing adjacent turns of the same face
// (U U -> U2, U U' -> nothing, U2 U -> U', ...).
function mergeMoves(a, b) {
  const out = [];
  const push = (m) => {
    const last = out[out.length - 1];
    if (last !== undefined && ((last / 3) | 0) === ((m / 3) | 0)) {
      const q = (((last % 3) + 1) + ((m % 3) + 1)) % 4;
      out.pop();
      if (q === 1) out.push(((last / 3) | 0) * 3 + 0);
      else if (q === 2) out.push(((last / 3) | 0) * 3 + 1);
      else if (q === 3) out.push(((last / 3) | 0) * 3 + 2);
    } else {
      out.push(m);
    }
  };
  for (const m of a) push(m);
  for (const m of b) push(m);
  return out;
}

export let lastSolve = null;

export function solveCube(facelets) {
  buildTables();
  const cube = fromFacelets(facelets);
  if (cube === null) throw new Error('cube.txt names no cube');
  const twist = twistOf(cube.co);
  const flip = flipOf(cube.eo);
  const slice = sliceOf(cube.ep);
  const startH = h1(twist, flip, slice);
  let best = 100;
  let bestSeq = null;
  let bestS1 = null;
  let bestS2 = null;
  nodesUsed = 0;
  outOfBudget = false;
  for (let d1 = startH; d1 < best && d1 <= startH + D1_EXTRA && !outOfBudget; d1++) {
    p1Sols = [];
    p1Done = false;
    p1Target = d1;
    dfs1(twist, flip, slice, 0, -1);
    const seen = new Set();
    const cands = [];
    for (const s1 of p1Sols) {
      if (outOfBudget) break;
      const g1 = applyMoveList(cloneCube(cube), s1);
      const cp = cornerPermOf(g1.cp);
      const ep = edgePerm8Of(g1.ep);
      const sp = slicePermOf(g1.ep);
      const key = (cp * 40320 + ep) * 24 + sp;
      if (seen.has(key)) continue;
      seen.add(key);
      cands.push({ s1, cp, ep, sp, h2: h2(cp, ep, sp) });
    }
    // Most promising landings first: a low phase-2 lower bound drops `best`
    // early, which tightens the bound for every later landing.
    cands.sort((a, b) => a.h2 - b.h2);
    for (const cand of cands) {
      if (outOfBudget) break;
      const { s1, cp, ep, sp } = cand;
      const startH2 = cand.h2;
      for (let d2 = startH2; d2 < best - d1 && !outOfBudget; d2++) {
        p2Target = d2;
        p2Found = null;
        dfs2(cp, ep, sp, 0, -1);
        if (p2Found !== null) {
          const merged = mergeMoves(s1, p2Found);
          if (merged.length < best) {
            best = merged.length;
            bestSeq = merged;
            bestS1 = s1;
            bestS2 = p2Found;
          }
          break;
        }
      }
    }
  }
  if (bestSeq === null) {
    // No solution inside the budget (should not happen): retry unbounded.
    // Still deterministic — no clock is read anywhere.
    for (let d1 = startH; d1 < best; d1++) {
      p1Sols = [];
      p1Done = false;
      p1Target = d1;
      dfs1Unbounded(twist, flip, slice, 0, -1);
      for (const s1 of p1Sols) {
        const g1 = applyMoveList(cloneCube(cube), s1);
        const cp = cornerPermOf(g1.cp);
        const ep = edgePerm8Of(g1.ep);
        const sp = slicePermOf(g1.ep);
        const startH2 = h2(cp, ep, sp);
        for (let d2 = startH2; d2 < best - d1; d2++) {
          p2Target = d2;
          p2Found = null;
          dfs2Unbounded(cp, ep, sp, 0, -1);
          if (p2Found !== null) {
            const merged = mergeMoves(s1, p2Found);
            if (merged.length < best) {
              best = merged.length;
              bestSeq = merged;
              bestS1 = s1;
              bestS2 = p2Found;
            }
            break;
          }
        }
        if (bestSeq !== null) break;
      }
      if (bestSeq !== null) break;
    }
  }
  if (bestSeq === null) throw new Error('no solution found');
  lastSolve = { s1: bestS1, s2: bestS2, merged: bestSeq, nodesUsed };
  return bestSeq;
}

// Unbounded variants of the searches, used only by the fallback above.
function dfs1Unbounded(twist, flip, slice, depth, prevFace) {
  if (p1Done) return;
  const h = h1(twist, flip, slice);
  if (h === 0) {
    p1Sols.push(Array.from(p1Path.subarray(0, depth)));
    if (p1Sols.length >= P1_CAP) p1Done = true;
    return;
  }
  if (depth === p1Target) return;
  if (depth + h > p1Target) return;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    p1Path[depth] = m;
    dfs1Unbounded(
      TWIST_MOVE[twist * 18 + m],
      FLIP_MOVE[flip * 18 + m],
      SLICE_MOVE[slice * 18 + m],
      depth + 1,
      face,
    );
    if (p1Done) return;
  }
}

function dfs2Unbounded(cp, ep, sp, depth, prevFace) {
  if (p2Found !== null) return;
  const h = h2(cp, ep, sp);
  if (h === 0) {
    p2Found = Array.from(p2Path.subarray(0, depth));
    return;
  }
  if (depth === p2Target) return;
  if (depth + h > p2Target) return;
  for (let j = 0; j < 10; j++) {
    const m = P2MOVES[j];
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    p2Path[depth] = m;
    dfs2Unbounded(
      CORNER_MOVE[cp * 10 + j],
      EDGE_MOVE[ep * 10 + j],
      SLICE4_MOVE[sp * 10 + j],
      depth + 1,
      face,
    );
    if (p2Found !== null) return;
  }
}

// ------------------------------------------------------------------------ main

function main() {
  buildTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    const moves = solveCube(facelets);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

if (process.argv[1] && process.argv[1].endsWith('main.ts')) {
  main();
}
