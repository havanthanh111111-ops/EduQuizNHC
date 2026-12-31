import { ClassRoom, User } from '../types';
import { compareStudentsByCodeAndName } from './storage';

export interface PlickersPoint {
  x: number; // Normalized 0..1 relative to image width
  y: number; // Normalized 0..1 relative to image height
}

export type PlickersAnswer = 'A' | 'B' | 'C' | 'D';

export interface PlickersDetection {
  cardNumber: number; // 1..MAX_PLICKERS_CARDS
  answer: PlickersAnswer;
  corners: [PlickersPoint, PlickersPoint, PlickersPoint, PlickersPoint]; // clockwise quad in image space
  center: PlickersPoint;
  rotationIndex: 0 | 1 | 2 | 3; // 0=A, 1=B, 2=C, 3=D
  hammingDistance: number;
  confidence: number; // 0..1
  areaPx: number;
}

export const PLICKERS_DATA_SIZE = 5; // 5x5 inner binary data bits (25 bits)
export const PLICKERS_TOTAL_CELLS = 7; // 1-cell solid black border + 5x5 data + 1-cell solid black border
export const MAX_PLICKERS_CARDS = 80;

const ANSWERS: PlickersAnswer[] = ['A', 'B', 'C', 'D'];

// ============================================================================
// 1. DETERMINISTIC HIGH-DISTANCE 5x5 ROTATION-UNIQUE DICTIONARY (80 CARDS)
// Every card satisfies:
// - Balanced dark count (10..15 out of 25 inner cells) for high contrast
// - Self-rotation Hamming distance >= 8 across 90° / 180° / 270°
// - Cross-card Hamming distance >= 6 across ALL 4 rotations
// This guarantees error-correction up to 1 flipped bit with virtually zero false positives.
// ============================================================================
const popcount25 = (x: number): number => {
  let n = x;
  let c = 0;
  while (n !== 0) {
    n &= n - 1;
    c++;
  }
  return c;
};

// Rotate 5x5 bitmask so that canonical edge k (0=Top/A, 1=Right/B, 2=Bottom/C, 3=Left/D) moves to visual TOP
export const rotatePattern25 = (mask: number, rotIdx: 0 | 1 | 2 | 3): number => {
  if (rotIdx === 0) return mask;
  const N = PLICKERS_DATA_SIZE;
  let out = 0;
  for (let r = 0; r < N; r++) {
    for (let c = 0; c < N; c++) {
      let sr = r;
      let sc = c;
      if (rotIdx === 1) {
        // B (right edge) moves to top: 90° CCW
        sr = c;
        sc = N - 1 - r;
      } else if (rotIdx === 2) {
        // C (bottom edge) moves to top: 180°
        sr = N - 1 - r;
        sc = N - 1 - c;
      } else {
        // D (left edge) moves to top: 90° CW
        sr = N - 1 - c;
        sc = r;
      }
      const bit = (mask >>> (sr * N + sc)) & 1;
      if (bit) out |= 1 << (r * N + c);
    }
  }
  return out;
};

let cachedDictionary: number[] | null = null;
let cachedRotatedFlat: Int32Array | null = null; // length = cardCount * 4

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function getPlickersDictionary(): number[] {
  if (cachedDictionary) return cachedDictionary;

  const rng = mulberry32(20250419);
  const codes: number[] = [];
  const allRotations: number[] = [];
  const minSelfDist = 8;
  const minCrossDist = 6;
  const maskAll = (1 << 25) - 1;

  for (let attempt = 0; attempt < 250000 && codes.length < MAX_PLICKERS_CARDS; attempt++) {
    const candidate = Math.floor(rng() * (maskAll + 1));
    const dark = popcount25(candidate);
    if (dark < 10 || dark > 15) continue;

    // Avoid trivial uniform rows/cols
    const r0 = candidate & 31;
    const r4 = (candidate >>> 20) & 31;
    if (r0 === 0 || r0 === 31 || r4 === 0 || r4 === 31) continue;

    const rots: [number, number, number, number] = [
      candidate,
      rotatePattern25(candidate, 1),
      rotatePattern25(candidate, 2),
      rotatePattern25(candidate, 3),
    ];

    // Verify self-rotation uniqueness
    let ok = true;
    for (let i = 0; i < 4 && ok; i++) {
      for (let j = i + 1; j < 4; j++) {
        if (popcount25(rots[i] ^ rots[j]) < minSelfDist) {
          ok = false;
          break;
        }
      }
    }
    if (!ok) continue;

    // Verify cross-card distance against all existing rotations
    for (let idx = 0; idx < allRotations.length; idx++) {
      if (popcount25(candidate ^ allRotations[idx]) < minCrossDist) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;

    codes.push(candidate);
    allRotations.push(rots[0], rots[1], rots[2], rots[3]);
  }

  cachedDictionary = codes;
  cachedRotatedFlat = new Int32Array(allRotations);
  return codes;
}

export function getCardGrid7x7(cardNumber: number): number[][] {
  const dict = getPlickersDictionary();
  const idx = Math.max(0, Math.min(dict.length - 1, cardNumber - 1));
  const mask = dict[idx];
  const grid: number[][] = [];
  for (let r = 0; r < PLICKERS_TOTAL_CELLS; r++) {
    const row: number[] = [];
    for (let c = 0; c < PLICKERS_TOTAL_CELLS; c++) {
      if (r === 0 || r === PLICKERS_TOTAL_CELLS - 1 || c === 0 || c === PLICKERS_TOTAL_CELLS - 1) {
        row.push(1);
      } else {
        const bitIdx = (r - 1) * PLICKERS_DATA_SIZE + (c - 1);
        row.push((mask >>> bitIdx) & 1);
      }
    }
    grid.push(row);
  }
  return grid;
}

// Generate crisp vector SVG markup for a printable Plickers card
export function generatePlickersCardSvg(
  cardNumber: number,
  options?: {
    studentName?: string;
    studentCode?: string;
    className?: string;
    sizePx?: number;
  }
): string {
  const size = options?.sizePx ?? 320;
  const grid = getCardGrid7x7(cardNumber);
  const labelBand = size * 0.115; // outer ring holding subtle A, B, C, D & card number
  const markerArea = size - labelBand * 2;
  const cell = markerArea / PLICKERS_TOTAL_CELLS;

  let rects = '';
  for (let r = 0; r < PLICKERS_TOTAL_CELLS; r++) {
    for (let c = 0; c < PLICKERS_TOTAL_CELLS; c++) {
      if (grid[r][c] === 1) {
        const x = labelBand + c * cell;
        const y = labelBand + r * cell;
        // Slightly expand by 0.25px to eliminate hairline gaps between adjacent dark squares on printers
        rects += `<rect x="${(x - 0.15).toFixed(2)}" y="${(y - 0.15).toFixed(2)}" width="${(cell + 0.3).toFixed(2)}" height="${(cell + 0.3).toFixed(2)}" fill="#000000"/>`;
      }
    }
  }

  const mid = size / 2;
  const letterFont = Math.round(size * 0.068);
  const numFont = Math.round(size * 0.042);
  const numStr = `#${String(cardNumber).padStart(2, '0')}`;
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const rawBottomText = options?.studentName
    ? `${options.studentName}${options?.className ? ' • ' + options.className : ''}`
    : '';
  const displayName = rawBottomText ? esc(rawBottomText) : '';
  const hasFooter = Boolean(displayName);
  const footerHeight = hasFooter ? Math.round(size * 0.088) : 0;
  const totalHeight = size + footerHeight;

  // Shrink bottom label slightly if the student's full name is unusually long so it never clips
  const baseMetaFont = size * 0.032;
  const metaFont = rawBottomText.length > 26
    ? Math.max(size * 0.022, Math.round((baseMetaFont * 26) / rawBottomText.length * 10) / 10)
    : Math.round(baseMetaFont);

  // Center A/B/C/D inside the white band around the black marker square
  const bandCenter = labelBand * 0.5;
  const cornerOffset = size * 0.055;
  const nameBottom = hasFooter
    ? `<line x1="${(size * 0.05).toFixed(1)}" y1="${size}" x2="${(size * 0.95).toFixed(1)}" y2="${size}" stroke="#e2e8f0" stroke-width="1"/>
  <text x="${mid}" y="${(size + footerHeight * 0.5 + metaFont * 0.35).toFixed(1)}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${metaFont}" font-weight="700" fill="#475569">${displayName}</text>`
    : '';

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${totalHeight}" width="${size}" height="${totalHeight}" style="display:block;background:#ffffff;shape-rendering:crispEdges;">
  <rect x="0" y="0" width="${size}" height="${totalHeight}" fill="#ffffff"/>
  ${rects}
  <!-- Letters A (top), B (right), C (bottom), D (left) rotated upright when held at top -->
  <text x="${mid}" y="${(bandCenter + letterFont * 0.35).toFixed(1)}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${letterFont}" font-weight="900" fill="#64748b">A</text>
  <g transform="translate(${(size - bandCenter).toFixed(1)}, ${mid}) rotate(90)">
    <text x="0" y="${(letterFont * 0.35).toFixed(1)}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${letterFont}" font-weight="900" fill="#64748b">B</text>
  </g>
  <g transform="translate(${mid}, ${(size - bandCenter).toFixed(1)}) rotate(180)">
    <text x="0" y="${(letterFont * 0.35).toFixed(1)}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${letterFont}" font-weight="900" fill="#64748b">C</text>
  </g>
  <g transform="translate(${bandCenter.toFixed(1)}, ${mid}) rotate(-90)">
    <text x="0" y="${(letterFont * 0.35).toFixed(1)}" text-anchor="middle" font-family="Arial, sans-serif" font-size="${letterFont}" font-weight="900" fill="#64748b">D</text>
  </g>
  <!-- Subtle card numbers in corners -->
  <text x="${cornerOffset}" y="${(cornerOffset + numFont * 0.34).toFixed(1)}" text-anchor="start" font-family="Arial, sans-serif" font-size="${numFont}" font-weight="700" fill="#94a3b8">${numStr}</text>
  <text x="${size - cornerOffset}" y="${(cornerOffset + numFont * 0.34).toFixed(1)}" text-anchor="end" font-family="Arial, sans-serif" font-size="${numFont}" font-weight="700" fill="#94a3b8">${numStr}</text>
  <text x="${cornerOffset}" y="${(size - cornerOffset + numFont * 0.34).toFixed(1)}" text-anchor="start" font-family="Arial, sans-serif" font-size="${numFont}" font-weight="700" fill="#94a3b8">${numStr}</text>
  <text x="${size - cornerOffset}" y="${(size - cornerOffset + numFont * 0.34).toFixed(1)}" text-anchor="end" font-family="Arial, sans-serif" font-size="${numFont}" font-weight="700" fill="#94a3b8">${numStr}</text>
  ${nameBottom}
</svg>`;
}

// ============================================================================
// 2. CONSISTENT STUDENT <-> CARD NUMBER MAPPING ACROSS PRINT & LIVE SCANNER
// ============================================================================
export interface PlickersStudentSlot {
  cardNumber: number; // 1-based
  student: User;
}

export function getStudentsForPlickersClass(
  students: User[],
  classId: string,
  classes: ClassRoom[] = []
): PlickersStudentSlot[] {
  const cls = classes.find(c => c.id === classId);
  const targetName = (cls?.name || '').trim().toUpperCase();

  // Sắp xếp tự nhiên theo MAHS (và dự phòng theo Tên A→Z) khớp 1-1 với bảng lớp & Excel
  const filtered = (students || []).filter(s => {
    if (s.role !== 'student') return false;
    if (!classId || classId === 'all') return true;
    if (s.classId && s.classId === classId) return true;
    const sName = (s.className || '').trim().toUpperCase();
    return Boolean(targetName && sName && sName === targetName);
  }).sort(compareStudentsByCodeAndName);

  return filtered.slice(0, MAX_PLICKERS_CARDS).map((student, idx) => ({
    cardNumber: idx + 1,
    student,
  }));
}

// ============================================================================
// 3. FAST CLIENT-SIDE MULTI-CARD DETECTOR (ADAPTIVE THRESHOLD + HOMOGRAPHY)
// ============================================================================
interface RawPt {
  x: number;
  y: number;
}

const solveLinear8 = (A: number[][], b: number[]): number[] | null => {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[maxRow][col])) maxRow = row;
    }
    if (Math.abs(M[maxRow][col]) < 1e-10) return null;
    [M[col], M[maxRow]] = [M[maxRow], M[col]];
    const pivot = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= pivot;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j++) M[row][j] -= factor * M[col][j];
    }
  }
  return M.map(row => row[n]);
};

// Homography mapping canonical square [0..7, 0..7] -> image quad (tl, tr, br, bl)
const computeSquareToQuadHomography = (quad: [RawPt, RawPt, RawPt, RawPt]): number[] | null => {
  const S = PLICKERS_TOTAL_CELLS;
  const dstPts: [RawPt, RawPt, RawPt, RawPt] = [
    { x: 0, y: 0 },
    { x: S, y: 0 },
    { x: S, y: S },
    { x: 0, y: S },
  ];
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = dstPts[i];
    const { x: u, y: v } = quad[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solveLinear8(A, b);
  return h ? [...h, 1] : null;
};

const sampleGrayBilinear = (gray: Uint8Array, w: number, h: number, sx: number, sy: number): number => {
  if (sx < 0 || sy < 0 || sx >= w - 1 || sy >= h - 1) {
    const cx = Math.max(0, Math.min(w - 1, Math.round(sx)));
    const cy = Math.max(0, Math.min(h - 1, Math.round(sy)));
    return gray[cy * w + cx];
  }
  const ix = sx | 0;
  const iy = sy | 0;
  const fx = sx - ix;
  const fy = sy - iy;
  const i00 = iy * w + ix;
  const v00 = gray[i00];
  const v10 = gray[i00 + 1];
  const v01 = gray[i00 + w];
  const v11 = gray[i00 + w + 1];
  return (
    v00 * (1 - fx) * (1 - fy) +
    v10 * fx * (1 - fy) +
    v01 * (1 - fx) * fy +
    v11 * fx * fy
  );
};

// Andrew's monotone chain 2D convex hull (returns vertices in CCW order)
const convexHull = (pts: RawPt[]): RawPt[] => {
  if (pts.length <= 3) return pts.slice();
  const sorted = pts.slice().sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross = (o: RawPt, a: RawPt, b: RawPt) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: RawPt[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: RawPt[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
};

const triArea2 = (a: RawPt, b: RawPt, c: RawPt): number =>
  Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y));

const quadArea2 = (a: RawPt, b: RawPt, c: RawPt, d: RawPt): number =>
  triArea2(a, b, c) + triArea2(a, c, d);

// Pick the 4 hull vertices forming the maximum-area quadrilateral (fast & exact for any rotation/tilt)
const extractBestQuadFromHull = (hull: RawPt[]): [RawPt, RawPt, RawPt, RawPt] | null => {
  let n = hull.length;
  if (n < 4) return null;

  // Subsample very dense hulls evenly around perimeter to keep search instant
  let h = hull;
  if (n > 20) {
    h = [];
    for (let i = 0; i < 20; i++) {
      h.push(hull[Math.floor((i * n) / 20)]);
    }
    n = h.length;
  }

  // Initialize with 4 evenly spaced indices, then iteratively optimize each vertex
  let idx: [number, number, number, number] = [
    0,
    Math.floor(n / 4),
    Math.floor(n / 2),
    Math.floor((3 * n) / 4),
  ];

  // Better seed: diagonal extreme points
  let minSum = Infinity, maxSum = -Infinity, minDiff = Infinity, maxDiff = -Infinity;
  let i0 = 0, i1 = 0, i2 = 0, i3 = 0;
  for (let i = 0; i < n; i++) {
    const s = h[i].x + h[i].y;
    const d = h[i].x - h[i].y;
    if (s < minSum) { minSum = s; i0 = i; }
    if (d > maxDiff) { maxDiff = d; i1 = i; }
    if (s > maxSum) { maxSum = s; i2 = i; }
    if (d < minDiff) { minDiff = d; i3 = i; }
  }
  const uniq = Array.from(new Set([i0, i1, i2, i3])).sort((a, b) => a - b);
  if (uniq.length === 4) {
    idx = [uniq[0], uniq[1], uniq[2], uniq[3]];
  }

  let bestArea = quadArea2(h[idx[0]], h[idx[1]], h[idx[2]], h[idx[3]]);
  for (let pass = 0; pass < 4; pass++) {
    let improved = false;
    for (let k = 0; k < 4; k++) {
      let bestJ = idx[k];
      for (let j = 0; j < n; j++) {
        if (j === idx[0] || j === idx[1] || j === idx[2] || j === idx[3]) continue;
        const cand = idx.slice() as [number, number, number, number];
        cand[k] = j;
        cand.sort((a, b) => a - b);
        const area = quadArea2(h[cand[0]], h[cand[1]], h[cand[2]], h[cand[3]]);
        if (area > bestArea) {
          bestArea = area;
          bestJ = j;
          idx = cand;
          improved = true;
          break;
        }
      }
      void bestJ;
    }
    if (!improved) break;
  }

  // Ensure CLOCKWISE ordering in screen coordinates (y grows downward)
  const q: RawPt[] = [h[idx[0]], h[idx[1]], h[idx[2]], h[idx[3]]];
  const signedArea =
    (q[1].x - q[0].x) * (q[2].y - q[0].y) - (q[2].x - q[0].x) * (q[1].y - q[0].y);
  // In screen space (y down), clockwise has positive cross product
  const ordered: [RawPt, RawPt, RawPt, RawPt] =
    signedArea >= 0 ? [q[0], q[1], q[2], q[3]] : [q[0], q[3], q[2], q[1]];

  // Validate side lengths & aspect ratio
  const sides = [0, 1, 2, 3].map(i => {
    const a = ordered[i];
    const b = ordered[(i + 1) % 4];
    return Math.hypot(b.x - a.x, b.y - a.y);
  });
  const minSide = Math.min(...sides);
  const maxSide = Math.max(...sides);
  if (minSide < 14 || maxSide / Math.max(1, minSide) > 2.45) return null;

  // Verify convexity strictly
  for (let i = 0; i < 4; i++) {
    const a = ordered[i];
    const b = ordered[(i + 1) % 4];
    const c = ordered[(i + 2) % 4];
    const crossVal = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (crossVal <= 0) return null;
  }

  // Rotate vertex list so index 0 is the corner closest to top-left of screen (smallest y, then x)
  // Using pure visual ordering: pick the edge whose midpoint is highest on screen (smallest avg Y) as TOP edge
  let topEdge = 0;
  let bestMidY = Infinity;
  for (let i = 0; i < 4; i++) {
    const midY = (ordered[i].y + ordered[(i + 1) % 4].y) * 0.5;
    if (midY < bestMidY) {
      bestMidY = midY;
      topEdge = i;
    }
  }
  return [
    ordered[topEdge],
    ordered[(topEdge + 1) % 4],
    ordered[(topEdge + 2) % 4],
    ordered[(topEdge + 3) % 4],
  ];
};

const matchBitmask = (
  observedMask: number
): { cardNumber: number; rotIdx: 0 | 1 | 2 | 3; bestDist: number; secondBestDist: number } | null => {
  const dict = getPlickersDictionary();
  const rotFlat = cachedRotatedFlat!;
  let bestCard = -1;
  let bestRot: 0 | 1 | 2 | 3 = 0;
  let bestDist = 99;
  let secondBestDist = 99;

  for (let ci = 0; ci < dict.length; ci++) {
    let cardMin = 99;
    let cardRot: 0 | 1 | 2 | 3 = 0;
    const base = ci * 4;
    for (let r = 0; r < 4; r++) {
      const d = popcount25(observedMask ^ rotFlat[base + r]);
      if (d < cardMin) {
        cardMin = d;
        cardRot = r as 0 | 1 | 2 | 3;
      }
    }
    if (cardMin < bestDist) {
      secondBestDist = bestDist;
      bestDist = cardMin;
      bestCard = ci + 1;
      bestRot = cardRot;
    } else if (cardMin < secondBestDist) {
      secondBestDist = cardMin;
    }
  }

  // Strict validation: accept Hamming distance 0 or 1 ONLY with large margin >= 3 to runner-up
  if (bestCard < 1 || bestDist > 1 || secondBestDist - bestDist < 3) {
    return null;
  }
  return { cardNumber: bestCard, rotIdx: bestRot, bestDist, secondBestDist };
};

const tryDecodeQuad = (
  gray: Uint8Array,
  w: number,
  h: number,
  quad: [RawPt, RawPt, RawPt, RawPt]
): PlickersDetection | null => {
  const H = computeSquareToQuadHomography(quad);
  if (!H) return null;
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = H;

  const project = (gx: number, gy: number): RawPt => {
    const denom = h6 * gx + h7 * gy + h8;
    return {
      x: (h0 * gx + h1 * gy + h2) / denom,
      y: (h3 * gx + h4 * gy + h5) / denom,
    };
  };

  // Sample average of 5 points around cell center (robust to slight blur/tilt)
  const sampleCell = (gx: number, gy: number): number => {
    const d = 0.16;
    const p0 = project(gx, gy);
    const p1 = project(gx - d, gy);
    const p2 = project(gx + d, gy);
    const p3 = project(gx, gy - d);
    const p4 = project(gx, gy + d);
    return (
      sampleGrayBilinear(gray, w, h, p0.x, p0.y) * 0.36 +
      sampleGrayBilinear(gray, w, h, p1.x, p1.y) * 0.16 +
      sampleGrayBilinear(gray, w, h, p2.x, p2.y) * 0.16 +
      sampleGrayBilinear(gray, w, h, p3.x, p3.y) * 0.16 +
      sampleGrayBilinear(gray, w, h, p4.x, p4.y) * 0.16
    );
  };

  // 1. Sample 7x7 cells
  const cells: number[] = new Array(49);
  const borderVals: number[] = [];
  const innerVals: number[] = [];
  for (let r = 0; r < PLICKERS_TOTAL_CELLS; r++) {
    for (let c = 0; c < PLICKERS_TOTAL_CELLS; c++) {
      const v = sampleCell(c + 0.5, r + 0.5);
      cells[r * 7 + c] = v;
      if (r === 0 || r === 6 || c === 0 || c === 6) {
        borderVals.push(v);
      } else {
        innerVals.push(v);
      }
    }
  }

  // 2. Sample quiet zone outside all 4 edges (white frame around the black square)
  let quietSum = 0;
  let quietN = 0;
  for (const t of [1.0, 2.5, 4.5, 6.0]) {
    const topP = project(t, -0.42);
    const botP = project(t, 7.42);
    const leftP = project(-0.42, t);
    const rightP = project(7.42, t);
    quietSum += sampleGrayBilinear(gray, w, h, topP.x, topP.y);
    quietSum += sampleGrayBilinear(gray, w, h, botP.x, botP.y);
    quietSum += sampleGrayBilinear(gray, w, h, leftP.x, leftP.y);
    quietSum += sampleGrayBilinear(gray, w, h, rightP.x, rightP.y);
    quietN += 4;
  }
  const quietMean = quietSum / quietN;

  borderVals.sort((a, b) => a - b);
  innerVals.sort((a, b) => a - b);
  const borderMean = borderVals.reduce((s, v) => s + v, 0) / borderVals.length;
  const borderMed = borderVals[Math.floor(borderVals.length * 0.55)];
  const innerLight = innerVals[Math.floor(innerVals.length * 0.85)];
  const innerDark = innerVals[Math.floor(innerVals.length * 0.15)];

  // Contrast sanity checks (eliminates flat shapes, dark desks, glare)
  if (quietMean - borderMean < 14) return null;
  if (innerLight - Math.min(borderMed, innerDark) < 22) return null;

  // Threshold slightly biased toward white so thin black border cells remain dark
  const threshold = (Math.max(borderMed, innerDark) + innerLight) * 0.5;

  // 3. Verify solid black outer border (21/24 total, >= 4/7 per edge)
  let borderDarkCount = 0;
  let topDark = 0, botDark = 0, leftDark = 0, rightDark = 0;
  for (let i = 0; i < 7; i++) {
    if (cells[0 * 7 + i] < threshold) topDark++;
    if (cells[6 * 7 + i] < threshold) botDark++;
    if (cells[i * 7 + 0] < threshold) leftDark++;
    if (cells[i * 7 + 6] < threshold) rightDark++;
  }
  if (topDark < 4 || botDark < 4 || leftDark < 4 || rightDark < 4) return null;
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      if ((r === 0 || r === 6 || c === 0 || c === 6) && cells[r * 7 + c] < threshold) {
        borderDarkCount++;
      }
    }
  }
  if (borderDarkCount < 21) return null;

  // 4. Build 25-bit inner mask & match dictionary
  let observedMask = 0;
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 5; c++) {
      if (cells[(r + 1) * 7 + (c + 1)] < threshold) {
        observedMask |= 1 << (r * 5 + c);
      }
    }
  }

  const matched = matchBitmask(observedMask);
  if (!matched) return null;

  const corners: [PlickersPoint, PlickersPoint, PlickersPoint, PlickersPoint] = [
    { x: quad[0].x / w, y: quad[0].y / h },
    { x: quad[1].x / w, y: quad[1].y / h },
    { x: quad[2].x / w, y: quad[2].y / h },
    { x: quad[3].x / w, y: quad[3].y / h },
  ];
  const center: PlickersPoint = {
    x: (corners[0].x + corners[1].x + corners[2].x + corners[3].x) * 0.25,
    y: (corners[0].y + corners[1].y + corners[2].y + corners[3].y) * 0.25,
  };
  const areaPx = quadArea2(quad[0], quad[1], quad[2], quad[3]) * 0.5;

  return {
    cardNumber: matched.cardNumber,
    answer: ANSWERS[matched.rotIdx],
    corners,
    center,
    rotationIndex: matched.rotIdx,
    hammingDistance: matched.bestDist,
    confidence: matched.bestDist === 0 ? 1.0 : 0.85,
    areaPx,
  };
};

// Re-export dictionary warm-up helper
export function detectPlickersCardsFromImageData(imgData: ImageData): PlickersDetection[] {
  const { data, width: w, height: h } = imgData;
  if (w < 40 || h < 40) return [];

  // Ensure dictionary initialized
  getPlickersDictionary();

  const total = w * h;
  const gray = new Uint8Array(total);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    gray[i] = (0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2]) | 0;
  }

  // Build integral image (w+1) x (h+1) for O(1) adaptive thresholding
  const iw = w + 1;
  const integ = new Uint32Array(iw * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const rowOff = y * w;
    const iRowOff = (y + 1) * iw;
    const prevOff = y * iw;
    for (let x = 0; x < w; x++) {
      rowSum += gray[rowOff + x];
      integ[iRowOff + x + 1] = integ[prevOff + x + 1] + rowSum;
    }
  }

  // Adaptive dark pixel mask (large window so thick black card borders stay connected)
  const winR = Math.max(12, Math.round(Math.min(w, h) * 0.055));
  const bin = new Uint8Array(total);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - winR);
    const y1 = Math.min(h - 1, y + winR);
    const r0 = y0 * iw;
    const r1 = (y1 + 1) * iw;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - winR);
      const x1 = Math.min(w - 1, x + winR);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum = integ[r1 + x1 + 1] - integ[r0 + x1 + 1] - integ[r1 + x0] + integ[r0 + x0];
      const mean = sum / area;
      const g = gray[rowOff + x];
      // Dark ink pixel compared to local neighborhood
      if (g < mean - 11 && g < 180) {
        bin[rowOff + x] = 1;
      }
    }
  }

  const visited = new Uint8Array(total);
  const maxBlobArea = total * 0.45;
  const maxBoxDim = Math.max(w, h) * 0.92;
  const stack = new Int32Array(Math.min(total, 200000));
  const bestByCard = new Map<number, PlickersDetection>();

  for (let y = 1; y < h - 1; y++) {
    const rowOff = y * w;
    for (let x = 1; x < w - 1; x++) {
      const startIdx = rowOff + x;
      if (bin[startIdx] !== 1 || visited[startIdx]) continue;

      let sp = 0;
      stack[sp++] = startIdx;
      visited[startIdx] = 1;

      let count = 0;
      let minX = x, maxX = x, minY = y, maxY = y;
      const boundary: RawPt[] = [];
      let aborted = false;

      while (sp > 0) {
        const cur = stack[--sp];
        const cy = (cur / w) | 0;
        const cx = cur - cy * w;
        count++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (count > maxBlobArea) {
          aborted = true;
        }

        let isEdge = false;
        // 4-neighbor edge check
        if (
          cx === 0 || cx === w - 1 || cy === 0 || cy === h - 1 ||
          bin[cur - 1] === 0 || bin[cur + 1] === 0 ||
          bin[cur - w] === 0 || bin[cur + w] === 0
        ) {
          isEdge = true;
        }
        if (isEdge && !aborted && boundary.length < 4000) {
          boundary.push({ x: cx, y: cy });
        }

        // 8-neighbor traversal to keep rotated thin borders connected
        if (!aborted) {
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= h) continue;
            const nRow = ny * w;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              const nx = cx + dx;
              if (nx < 0 || nx >= w) continue;
              const ni = nRow + nx;
              if (bin[ni] === 1 && !visited[ni]) {
                visited[ni] = 1;
                if (sp < stack.length) stack[sp++] = ni;
              }
            }
          }
        }
      }

      if (aborted || count < 110) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < 18 || bh < 18 || bw > maxBoxDim || bh > maxBoxDim) continue;
      if (Math.max(bw, bh) / Math.min(bw, bh) > 2.3) continue;
      if (boundary.length < 16) continue;

      const hull = convexHull(boundary);
      const quad = extractBestQuadFromHull(hull);
      if (!quad) continue;

      const det = tryDecodeQuad(gray, w, h, quad);
      if (!det) continue;

      const existing = bestByCard.get(det.cardNumber);
      if (
        !existing ||
        det.hammingDistance < existing.hammingDistance ||
        (det.hammingDistance === existing.hammingDistance && det.areaPx > existing.areaPx)
      ) {
        bestByCard.set(det.cardNumber, det);
      }
    }
  }

  return Array.from(bestByCard.values()).sort((a, b) => a.cardNumber - b.cardNumber);
}

export function detectPlickersCardsFromCanvas(canvas: HTMLCanvasElement): PlickersDetection[] {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0) return [];
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return detectPlickersCardsFromImageData(imgData);
}

export async function detectPlickersCardsFromImageSrc(
  imageSrc: string,
  maxEdge = 1400
): Promise<{ detections: PlickersDetection[]; width: number; height: number }> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Không thể đọc ảnh lớp học'));
    el.src = imageSrc;
  });
  const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, w, h);
  const detections = detectPlickersCardsFromCanvas(canvas);
  return { detections, width: w, height: h };
}
