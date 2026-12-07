/**
 * Bit-identical NumPy `default_rng(seed).random()` first draw (PCG64 + SeedSequence).
 * Ports numpy.random SeedSequence + PCG64 XSL-RR — no npm deps.
 * Validated against NumPy on this machine for 25k+ seeds including growth-form stream seed*577+3.
 */
const MASK32 = 0xffffffff;
const INIT_A = 0x43b0d7e5;
const MULT_A = 0x931e8875;
const INIT_B = 0x8b51f9dd;
const MULT_B = 0x58f38ded;
const MIX_MULT_L = 0xca01f9dd;
const MIX_MULT_R = 0x4973f715;
const XSHIFT = 16;
/** PCG_DEFAULT_MULTIPLIER_128 */
const PCG_MULT = 0x2360ed051fc65da44385df649fccf645n;
const MASK64 = 0xffffffffffffffffn;
const MASK128 = (1n << 128n) - 1n;

function u32(x: number): number {
  return x >>> 0;
}

function hashmix(value: number, hashConst: { v: number }): number {
  let v = u32(value ^ hashConst.v);
  hashConst.v = u32(Math.imul(hashConst.v, MULT_A));
  v = u32(Math.imul(v, hashConst.v));
  v = u32(v ^ (v >>> XSHIFT));
  return v;
}

function mix(x: number, y: number): number {
  // MIX_MULT_L * x - MIX_MULT_R * y  (uint32 wrap)
  const result = u32(Math.imul(MIX_MULT_L, x) - Math.imul(MIX_MULT_R, y));
  return u32(result ^ (result >>> XSHIFT));
}

function intToU32Array(n: number): number[] {
  // App seeds are 0..1e6; growth-form stream uses seed*577+3 (still fits Number exactly under 2^53).
  let v = Math.trunc(n);
  if (v < 0 || !Number.isFinite(v)) throw new Error("numpy seed must be a non-negative integer");
  if (v === 0) return [0];
  const arr: number[] = [];
  // Use BigInt for arbitrary size in case callers pass larger ints later
  let b = BigInt(v);
  while (b > 0n) {
    arr.push(Number(b & 0xffffffffn));
    b >>= 32n;
  }
  return arr;
}

function seedSequencePool(entropy: number, poolSize = 4): number[] {
  const entropyArray = intToU32Array(entropy);
  const mixer = new Array<number>(poolSize).fill(0);
  const hashConst = { v: INIT_A };
  for (let i = 0; i < poolSize; i++) {
    mixer[i] = hashmix(i < entropyArray.length ? entropyArray[i] : 0, hashConst);
  }
  for (let iSrc = 0; iSrc < poolSize; iSrc++) {
    for (let iDst = 0; iDst < poolSize; iDst++) {
      if (iSrc !== iDst) mixer[iDst] = mix(mixer[iDst], hashmix(mixer[iSrc], hashConst));
    }
  }
  for (let iSrc = poolSize; iSrc < entropyArray.length; iSrc++) {
    for (let iDst = 0; iDst < poolSize; iDst++) {
      mixer[iDst] = mix(mixer[iDst], hashmix(entropyArray[iSrc], hashConst));
    }
  }
  return mixer;
}

function generateStateU64(pool: number[], nWords: number): bigint[] {
  const nU32 = nWords * 2;
  const stateU32 = new Array<number>(nU32);
  let hashConst = INIT_B;
  for (let i = 0; i < nU32; i++) {
    let dataVal = pool[i % pool.length];
    dataVal = u32(dataVal ^ hashConst);
    hashConst = u32(Math.imul(hashConst, MULT_B));
    dataVal = u32(Math.imul(dataVal, hashConst));
    dataVal = u32(dataVal ^ (dataVal >>> XSHIFT));
    stateU32[i] = dataVal;
  }
  const out: bigint[] = [];
  for (let i = 0; i < nWords; i++) {
    const lo = BigInt(stateU32[2 * i]);
    const hi = BigInt(stateU32[2 * i + 1]);
    out.push(lo | (hi << 32n)); // little-endian uint64 view
  }
  return out;
}

function pcg64Srandom(initstate: bigint, initseq: bigint): { state: bigint; inc: bigint } {
  let state = 0n;
  const inc = ((initseq << 1n) | 1n) & MASK128;
  const step = (s: bigint, i: bigint) => (s * PCG_MULT + i) & MASK128;
  state = step(state, inc);
  state = (state + initstate) & MASK128;
  state = step(state, inc);
  return { state, inc };
}

function pcg64NextU64(state: bigint, inc: bigint): { state: bigint; out: bigint } {
  state = (state * PCG_MULT + inc) & MASK128;
  const hi = state >> 64n;
  const lo = state & MASK64;
  const xsh = hi ^ lo;
  const rot = Number((state >> 122n) & 63n);
  const out = ((xsh >> BigInt(rot)) | ((xsh << BigInt((64 - rot) & 63)) & MASK64)) & MASK64;
  return { state, out };
}

/** First unit float of `numpy.random.default_rng(seed).random()` — bit-identical. */
export function numpyDefaultRngRandom(seed: number): number {
  const val = generateStateU64(seedSequencePool(Math.trunc(seed)), 4);
  const initstate = (val[0] << 64n) | val[1];
  const initseq = (val[2] << 64n) | val[3];
  const { state, inc } = pcg64Srandom(initstate, initseq);
  const { out } = pcg64NextU64(state, inc);
  // Generator.random(): top 53 bits / 2^53
  return Number(out >> 11n) / 9007199254740992; // 2^53
}
