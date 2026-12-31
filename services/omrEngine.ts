import jsQR from 'jsqr';
import { PaperExamVariant, Question, Quiz, Result, User } from '../types';
import { shuffleArray, shuffleQuestionsByParts } from './quizShuffler';

export type OMRTemplateType = 'eduquiz_2025' | 'school_8sbd_2025' | 'school_2025';

export interface Point2D {
  x: number; // Normalized 0..1 relative to image width
  y: number; // Normalized 0..1 relative to image height
}

export interface OMRCorners {
  tl: Point2D;
  tr: Point2D;
  bl: Point2D;
  br: Point2D;
}

export interface OMRBubbleSample {
  x: number;
  y: number;
  fillScore: number; // 0..1 relative ink darkness
  selected: boolean;
}

export interface OMRScanRawResult {
  templateUsed: OMRTemplateType;
  corners: OMRCorners;
  cornersAutoDetected: boolean;
  warpedImageDataUrl: string;
  warpedWidth: number;
  warpedHeight: number;
  qrRaw: string | null;
  qrStudentCode: string | null;
  qrExamCode: string | null;
  sbdDigits: string; // 6 or 8 chars depending on template, '?' if unread/ambiguous
  examCodeDigits: string; // 3 or 4 chars depending on template, '?' if unread/ambiguous
  part1Answers: (string | null)[]; // length 40: 'A' | 'B' | 'C' | 'D' | 'MULTI' | null
  part1Bubbles: OMRBubbleSample[][]; // 40 x 4
  part2Answers: (('True' | 'False' | 'MULTI' | null)[])[]; // 8 x 4 (a,b,c,d)
  part2Bubbles: OMRBubbleSample[][][]; // 8 x 4 x 2
  part3Answers: string[]; // length 6: e.g. "-0,5", "12,2", ""
  part3Ambiguous: boolean[]; // length 6
  part3Bubbles: OMRBubbleSample[][][]; // 6 x 4 x 12 (cols x rows)
  warnings: string[];
}

export interface GradedQuestionDetail {
  questionId: string;
  paperSection: 'mcq' | 'group-tf' | 'short';
  paperNumber: number; // 1-based number on the paper sheet
  studentAnswer: any; // Canonical answer or array/object matching Result.userAnswers
  paperDisplayAnswer: string; // What was read on the paper (e.g. 'A', 'Đ-Đ-S-S', '-0,5')
  correctDisplayAnswer: string;
  pointsEarned: number;
  maxPoints: number;
  isCorrect: boolean;
  isPartial?: boolean;
  isAmbiguous?: boolean;
}

export interface PaperGradeSummary {
  score: number;
  maxScore: number;
  correctCount: number;
  totalQuestions: number;
  userAnswers: Record<string, any>;
  questionOrder: string[];
  details: GradedQuestionDetail[];
}

// ============================================================================
// 1. TỌA ĐỘ CHUẨN HÓA MẪU PHIẾU 2025 (2480 x 3508 / A4 210x297mm)
// Dùng chung cho cả Phiếu in EduQuiz và Phiếu giấy Bộ GD&ĐT 2025
// ============================================================================
export const CANONICAL_W = 1400;
export const CANONICAL_H = 1980; // Tỉ lệ A4 (1 : 1.414)

export const TEMPLATE_ANCHORS: Record<OMRTemplateType, [Point2D, Point2D, Point2D, Point2D]> = {
  eduquiz_2025: [
    { x: 0.032, y: 0.032 }, // TL square center
    { x: 0.968, y: 0.032 }, // TR square center
    { x: 0.032, y: 0.968 }, // BL square center
    { x: 0.968, y: 0.968 }, // BR square center
  ],
  school_8sbd_2025: [
    { x: 0.032, y: 0.032 }, // TL square center (same canonical frame)
    { x: 0.968, y: 0.032 }, // TR square center
    { x: 0.032, y: 0.968 }, // BL square center
    { x: 0.968, y: 0.968 }, // BR square center
  ],
  school_2025: [
    { x: 0.0275, y: 0.034 }, // TL black bar
    { x: 0.9546, y: 0.034 }, // TR black bar
    { x: 0.0984, y: 0.9675 }, // Leftmost bottom timing bar
    { x: 0.9700, y: 0.9313 }, // Bottommost right-edge timing bar
  ],
};

// SBD (6 cột) & Mã đề (3 cột), 10 hàng (0..9)
export const SBD_X = [0.7347, 0.7541, 0.7734, 0.7928, 0.8123, 0.8319];
export const EXAM_CODE_X = [0.8863, 0.9053, 0.9248];
export const IDENTITY_Y = [0.1109, 0.1306, 0.1514, 0.1696, 0.1896, 0.2092, 0.2289, 0.2489, 0.2682, 0.2882];

// PHẦN I (4 khối x 10 câu, 4 đáp án A, B, C, D) & PHẦN II (4 khối x 2 câu, 4 ý a,b,c,d)
export const BLOCK_COLS_X: number[][] = [
  [0.1071, 0.1473, 0.1875, 0.2274],
  [0.3322, 0.3726, 0.4128, 0.4540],
  [0.5589, 0.5978, 0.6380, 0.6780],
  [0.7837, 0.8240, 0.8638, 0.9034],
];

export const PART1_Y = [0.3640, 0.3806, 0.3977, 0.4142, 0.4313, 0.4481, 0.4649, 0.4820, 0.4986, 0.5157];
export const PART2_Y = [0.6012, 0.6177, 0.6348, 0.6514];

// PHẦN III (6 câu x 4 cột, 12 hàng: '-', ',', '0'..'9')
export const PART3_COLS_X: number[][] = [
  [0.1014, 0.1258, 0.1496, 0.1737],
  [0.2461, 0.2697, 0.2937, 0.3173],
  [0.3897, 0.4139, 0.4393, 0.4635],
  [0.5346, 0.5588, 0.5822, 0.6060],
  [0.6784, 0.7022, 0.7264, 0.7506],
  [0.8229, 0.8467, 0.8703, 0.8943],
];

export const PART3_Y = [
  0.7477, // '-' (chỉ có ở cột 0)
  0.7643, // ',' (chỉ có ở cột 1 và cột 2)
  0.7816, // '0'
  0.7985, // '1'
  0.8156, // '2'
  0.8321, // '3'
  0.8492, // '4'
  0.8660, // '5'
  0.8828, // '6'
  0.8988, // '7'
  0.9150, // '8'
  0.9313, // '9'
];

export const PART3_ROW_CHARS = ['-', ',', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

export interface OMRGridDefinition {
  sbdX: number[];
  examCodeX: number[];
  identityY: number[];
  part1ColsX: number[][];
  part2ColsX: number[][];
  part1Y: number[];
  part2Y: number[];
  part3ColsX: number[][];
  part3Y: number[];
  bubbleRadiusRatio: number;
}

const DEFAULT_2025_GRID: OMRGridDefinition = {
  sbdX: SBD_X,
  examCodeX: EXAM_CODE_X,
  identityY: IDENTITY_Y,
  part1ColsX: BLOCK_COLS_X,
  part2ColsX: BLOCK_COLS_X,
  part1Y: PART1_Y,
  part2Y: PART2_Y,
  part3ColsX: PART3_COLS_X,
  part3Y: PART3_Y,
  bubbleRadiusRatio: 0.0072,
};

// Mẫu phiếu A4 8 SBD - 4 Mã đề - 40 TN - 8 Đ/S - 6 TLN (mã in góc dưới: 001-A4-8SBD-4MD-40-8-6)
const SCHOOL_8SBD_2025_GRID: OMRGridDefinition = {
  sbdX: [0.6527, 0.6765, 0.7006, 0.7245, 0.7485, 0.7725, 0.7967, 0.8208],
  examCodeX: [0.8744, 0.8984, 0.9226, 0.9467],
  identityY: [0.1156, 0.1348, 0.1539, 0.1738, 0.1926, 0.2118, 0.2314, 0.2500, 0.2691, 0.2881],
  part1ColsX: [
    [0.1070, 0.1472, 0.1868, 0.2265],
    [0.3438, 0.3825, 0.4210, 0.4597],
    [0.5750, 0.6138, 0.6525, 0.6910],
    [0.8078, 0.8461, 0.8848, 0.9240],
  ],
  part2ColsX: [
    [0.1068, 0.1460, 0.1857, 0.2253],
    [0.3429, 0.3818, 0.4206, 0.4592],
    [0.5750, 0.6138, 0.6529, 0.6917],
    [0.8089, 0.8482, 0.8864, 0.9257],
  ],
  part1Y: [0.3578, 0.3747, 0.3916, 0.4084, 0.4252, 0.4421, 0.4588, 0.4757, 0.4921, 0.5094],
  part2Y: [0.5943, 0.6110, 0.6280, 0.6451],
  part3ColsX: [
    [0.0999, 0.1234, 0.1479, 0.1718],
    [0.2483, 0.2730, 0.2971, 0.3209],
    [0.3969, 0.4212, 0.4455, 0.4694],
    [0.5459, 0.5693, 0.5944, 0.6178],
    [0.6934, 0.7183, 0.7425, 0.7666],
    [0.8417, 0.8657, 0.8889, 0.9132],
  ],
  part3Y: [
    0.7370, 0.7545, 0.7719, 0.7895, 0.8076, 0.8252,
    0.8429, 0.8604, 0.8784, 0.8954, 0.9132, 0.9299,
  ],
  bubbleRadiusRatio: 0.0080,
};

export const TEMPLATE_GRIDS: Record<OMRTemplateType, OMRGridDefinition> = {
  eduquiz_2025: DEFAULT_2025_GRID,
  school_8sbd_2025: SCHOOL_8SBD_2025_GRID,
  school_2025: DEFAULT_2025_GRID,
};

// ============================================================================
// 2. XỬ LÝ ẢNH & BIẾN ĐỔI PHỐI CẢNH (HOMOGRAPHY) KHÔNG CẦN THƯ VIỆN NGOÀI
// ============================================================================

const solveLinearSystem8 = (A: number[][], b: number[]): number[] | null => {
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

// Tính ma trận 3x3 ánh xạ từ tọa độ chuẩn (dst) -> tọa độ ảnh gốc (src)
const computePerspectiveMatrix = (
  dstPts: [Point2D, Point2D, Point2D, Point2D],
  srcPts: [Point2D, Point2D, Point2D, Point2D]
): number[] | null => {
  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = dstPts[i];
    const { x: u, y: v } = srcPts[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solveLinearSystem8(A, b);
  if (!h) return null;
  return [...h, 1];
};

const loadImageElement = (src: string): Promise<HTMLImageElement> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Không thể đọc file ảnh'));
    img.src = src;
  });

interface MarkerCandidate {
  cx: number;
  cy: number;
  count: number;
  bw: number;
  bh: number;
  aspect: number;
  fill: number;
  centerLum: number;
  minSide: number;
  secondMinSide: number;
  avgRing: number;
  contrastRatio: number;
  isSquareLike: boolean;
}

// Tìm tất cả ứng viên dấu định vị đen nằm trên nền giấy trắng/xám (loại bỏ hoàn toàn mép bàn tối & bóng đổ)
const findMarkerCandidates = (
  data: Uint8ClampedArray,
  w: number,
  h: number,
  rx0: number,
  ry0: number,
  rx1: number,
  ry1: number
): MarkerCandidate[] => {
  const x0 = Math.max(0, Math.floor(rx0 * w));
  const y0 = Math.max(0, Math.floor(ry0 * h));
  const x1 = Math.min(w - 1, Math.floor(rx1 * w));
  const y1 = Math.min(h - 1, Math.floor(ry1 * h));
  const gw = x1 - x0 + 1;
  const gh = y1 - y0 + 1;
  if (gw < 16 || gh < 16) return [];

  // Bản đồ độ sáng nền giấy cục bộ (khối ~24px lấy phân vị 85% + lọc max 3x3)
  const blk = Math.max(16, Math.min(32, Math.round(Math.min(w, h) * 0.025)));
  const bwGrid = Math.ceil(gw / blk);
  const bhGrid = Math.ceil(gh / blk);
  const bgGrid = new Float32Array(bwGrid * bhGrid);

  for (let by = 0; by < bhGrid; by++) {
    for (let bx = 0; bx < bwGrid; bx++) {
      const sx0 = x0 + bx * blk;
      const sy0 = y0 + by * blk;
      const sx1 = Math.min(x1, sx0 + blk - 1);
      const sy1 = Math.min(y1, sy0 + blk - 1);
      const vals: number[] = [];
      for (let y = sy0; y <= sy1; y += 3) {
        for (let x = sx0; x <= sx1; x += 3) {
          const i = (y * w + x) * 4;
          vals.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
        }
      }
      vals.sort((a, b) => a - b);
      bgGrid[by * bwGrid + bx] = vals[Math.floor(vals.length * 0.85)] || 180;
    }
  }

  const bgSmooth = new Float32Array(bwGrid * bhGrid);
  for (let by = 0; by < bhGrid; by++) {
    for (let bx = 0; bx < bwGrid; bx++) {
      let m = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = Math.min(bwGrid - 1, Math.max(0, bx + dx));
          const ny = Math.min(bhGrid - 1, Math.max(0, by + dy));
          const v = bgGrid[ny * bwGrid + nx];
          if (v > m) m = v;
        }
      }
      bgSmooth[by * bwGrid + bx] = m;
    }
  }

  const isDarkInk = (gx: number, gy: number): boolean => {
    const x = x0 + gx;
    const y = y0 + gy;
    const idx = (y * w + x) * 4;
    const r = data[idx], g = data[idx + 1], b = data[idx + 2];
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    if (maxC - minC > 72) return false;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const bg = bgSmooth[Math.floor(gy / blk) * bwGrid + Math.floor(gx / blk)];
    return bg >= 48 && lum < bg * 0.76 && bg - lum >= 18;
  };

  const visited = new Uint8Array(gw * gh);
  const minArea = Math.max(14, Math.round(w * h * 0.000025));
  const maxArea = Math.round(w * h * 0.0035);
  const candidates: MarkerCandidate[] = [];
  const stackX: number[] = [];
  const stackY: number[] = [];

  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const pIdx = gy * gw + gx;
      if (visited[pIdx] || !isDarkInk(gx, gy)) continue;

      visited[pIdx] = 1;
      stackX.length = 0;
      stackY.length = 0;
      stackX.push(gx);
      stackY.push(gy);

      let sumX = 0, sumY = 0, cnt = 0;
      let minX = gx, maxX = gx, minY = gy, maxY = gy;

      while (stackX.length > 0) {
        const cx = stackX.pop()!;
        const cy = stackY.pop()!;
        sumX += cx;
        sumY += cy;
        cnt++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        if (cnt > maxArea * 2) break;

        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
            const nIdx = ny * gw + nx;
            if (!visited[nIdx] && isDarkInk(nx, ny)) {
              visited[nIdx] = 1;
              stackX.push(nx);
              stackY.push(ny);
            }
          }
        }
      }

      if (cnt < minArea || cnt > maxArea) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < 4 || bh < 4) continue;

      const aspect = Math.max(bw, bh) / Math.max(1, Math.min(bw, bh));
      const fill = cnt / (bw * bh);
      if (aspect > 4.8 || fill < 0.44) continue;

      const ax0 = x0 + minX;
      const ax1 = x0 + maxX;
      const ay0 = y0 + minY;
      const ay1 = y0 + maxY;
      // Loại bỏ cụm dính sát mép ngoài ảnh
      if (ax0 <= 2 || ay0 <= 2 || ax1 >= w - 3 || ay1 >= h - 3) continue;

      let cLumSum = 0, cLumN = 0;
      for (let y = ay0; y <= ay1; y += 2) {
        for (let x = ax0; x <= ax1; x += 2) {
          const i = (y * w + x) * 4;
          cLumSum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          cLumN++;
        }
      }
      const centerLum = cLumSum / Math.max(1, cLumN);

      // Kiểm tra độ tương phản của 4 dải giấy bao quanh cụm (loại bỏ bàn tối & viền ngoài)
      const padIn = 2;
      const padOut = Math.max(7, Math.round(Math.max(bw, bh) * 0.55));
      const avgStrip = (sxA: number, syA: number, sxB: number, syB: number) => {
        const pxA = Math.max(0, sxA);
        const pyA = Math.max(0, syA);
        const pxB = Math.min(w - 1, sxB);
        const pyB = Math.min(h - 1, syB);
        let s = 0, n = 0;
        for (let y = pyA; y <= pyB; y += 2) {
          for (let x = pxA; x <= pxB; x += 2) {
            const i = (y * w + x) * 4;
            s += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
            n++;
          }
        }
        return n > 0 ? s / n : 0;
      };

      const topR = avgStrip(ax0, ay0 - padOut, ax1, ay0 - padIn);
      const botR = avgStrip(ax0, ay1 + padIn, ax1, ay1 + padOut);
      const leftR = avgStrip(ax0 - padOut, ay0, ax0 - padIn, ay1);
      const rightR = avgStrip(ax1 + padIn, ay0, ax1 + padOut, ay1);
      const sides = [topR, botR, leftR, rightR].sort((a, b) => a - b);
      const minSide = sides[0];
      const secondMinSide = sides[1];
      const avgRing = (topR + botR + leftR + rightR) / 4;

      if (avgRing - centerLum < 18 || secondMinSide < centerLum * 1.2) continue;

      const isSquareLike = aspect <= 2.3 && fill >= 0.55;
      if (isSquareLike && minSide < centerLum * 1.15) continue;

      candidates.push({
        cx: (x0 + sumX / cnt) / w,
        cy: (y0 + sumY / cnt) / h,
        count: cnt,
        bw,
        bh,
        aspect,
        fill,
        centerLum,
        minSide,
        secondMinSide,
        avgRing,
        contrastRatio: minSide / Math.max(1, centerLum),
        isSquareLike,
      });
    }
  }

  // Ưu tiên cụm vuông đặc, tương phản 4 phía rõ và diện tích phù hợp marker định vị
  candidates.sort((a, b) => {
    const score = (c: MarkerCandidate) =>
      (c.isSquareLike ? 1.5 : 1.0) *
      c.fill *
      Math.min(2.5, c.contrastRatio) *
      Math.log2(c.count + 2);
    return score(b) - score(a);
  });

  return candidates.slice(0, 12);
};

export const detectSheetCorners = (
  imgData: ImageData,
  template: OMRTemplateType | 'auto'
): { corners: OMRCorners; templateUsed: OMRTemplateType; autoDetected: boolean } => {
  const { data, width: w, height: h } = imgData;
  const isLandscape = w > h * 1.05;

  // Vùng tìm kiếm rộng hỗ trợ cả ảnh dọc điện thoại lẫn khung camera 16:9 ngang
  const xSplitL = isLandscape ? 0.44 : 0.34;
  const xSplitR = isLandscape ? 0.56 : 0.66;
  const ySplitT = isLandscape ? 0.28 : 0.26;
  const ySplitB = isLandscape ? 0.72 : 0.74;
  const minW = isLandscape ? 0.22 : 0.34;
  const minH = 0.40;

  const tlCands = findMarkerCandidates(data, w, h, 0.005, 0.005, xSplitL, ySplitT);
  const trCands = findMarkerCandidates(data, w, h, xSplitR, 0.005, 0.995, ySplitT);
  const blCands = findMarkerCandidates(data, w, h, 0.005, ySplitB, xSplitL, 0.995);
  const brCands = findMarkerCandidates(data, w, h, xSplitR, ySplitB, 0.995, 0.995);

  const evaluateBestQuad = (
    targetTpl: OMRTemplateType
  ): { corners: OMRCorners; score: number } | null => {
    if (!tlCands.length || !trCands.length || !blCands.length || !brCands.length) return null;

    let bestQuad: OMRCorners | null = null;
    let bestScore = -Infinity;

    for (const tl of tlCands) {
      for (const tr of trCands) {
        const topW = tr.cx - tl.cx;
        if (topW < minW) continue;
        for (const bl of blCands) {
          const leftH = bl.cy - tl.cy;
          if (leftH < minH) continue;
          for (const br of brCands) {
            const botW = br.cx - bl.cx;
            const rightH = br.cy - tr.cy;
            if (botW < minW || rightH < minH) continue;

            const widthDiff = Math.abs(topW - botW) / Math.max(topW, botW);
            const heightDiff = Math.abs(leftH - rightH) / Math.max(leftH, rightH);
            if (widthDiff > 0.34 || heightDiff > 0.34) continue;

            const skewYDiff = Math.abs((tr.cy - tl.cy) - (br.cy - bl.cy));
            if (skewYDiff > 0.18) continue;

            const avgWpx = ((topW + botW) * 0.5) * w;
            const avgHpx = ((leftH + rightH) * 0.5) * h;
            const pixelAspect = avgHpx / Math.max(1, avgWpx);
            if (pixelAspect < 1.05 || pixelAspect > 2.15) continue;

            const cnts = [tl.count, tr.count, bl.count, br.count];
            const minCnt = Math.min(...cnts);
            const maxCnt = Math.max(...cnts);
            if (maxCnt / Math.max(1, minCnt) > 4.5) continue;

            // Kiểm tra tương thích hình học riêng của từng mẫu phiếu
            const skewXExpected = tr.cx - tl.cx - (br.cx - bl.cx);
            if (targetTpl === 'eduquiz_2025' || targetTpl === 'school_8sbd_2025') {
              const allSquares = tl.isSquareLike && tr.isSquareLike && bl.isSquareLike && br.isSquareLike;
              if (!allSquares) continue;
              if (Math.abs(skewXExpected) > 0.18) continue;
            } else {
              const blInset = (bl.cx - tl.cx) / Math.max(0.1, topW);
              const brRaise = (bl.cy - br.cy) / Math.max(0.1, leftH);
              if (blInset < 0.02 || blInset > 0.17) continue;
              if (brRaise < 0.005 || brRaise > 0.10) continue;
            }

            // So khớp kích thước chuẩn ô định vị (2.0% bề rộng tờ giấy) để không bao giờ chọn nhầm ô tô tròn nhỏ bên trong
            const avgCnt = (tl.count + tr.count + bl.count + br.count) / 4;
            const expectedMarkerArea = Math.pow(avgWpx * 0.021, 2);
            const areaRatioToExpected = avgCnt / Math.max(10, expectedMarkerArea);
            const markerSizeFit =
              targetTpl === 'eduquiz_2025' || targetTpl === 'school_8sbd_2025'
                ? Math.max(0.35, 1 - Math.min(0.65, Math.abs(Math.log2(Math.max(0.25, areaRatioToExpected))) * 0.45))
                : 1;

            const areaScore = ((topW + botW) * 0.5) * ((leftH + rightH) * 0.5);
            const sizeConsistency = minCnt / Math.max(1, maxCnt);
            const avgFill = (tl.fill + tr.fill + bl.fill + br.fill) / 4;
            const avgContrast = Math.min(
              2.2,
              (tl.contrastRatio + tr.contrastRatio + bl.contrastRatio + br.contrastRatio) / 4
            );
            const targetAspect = targetTpl === 'eduquiz_2025' ? 1.414 : 1.36;
            const aspectFit = Math.max(0.3, 1 - Math.abs(pixelAspect - targetAspect) * 0.65);
            const rectFit = Math.max(0.3, 1 - (widthDiff + heightDiff) * 0.85);

            const totalScore =
              areaScore *
              (0.65 + 0.35 * sizeConsistency) *
              avgFill *
              avgContrast *
              aspectFit *
              rectFit *
              markerSizeFit;

            if (totalScore > bestScore) {
              bestScore = totalScore;
              bestQuad = {
                tl: { x: tl.cx, y: tl.cy },
                tr: { x: tr.cx, y: tr.cy },
                bl: { x: bl.cx, y: bl.cy },
                br: { x: br.cx, y: br.cy },
              };
            }
          }
        }
      }
    }

    return bestQuad ? { corners: bestQuad, score: bestScore } : null;
  };

  let resolvedTemplate: OMRTemplateType = template === 'auto' ? 'eduquiz_2025' : template;
  let selectedQuad: OMRCorners | null = null;

  if (template === 'auto') {
    const eduFit = evaluateBestQuad('eduquiz_2025');
    const schoolFit = evaluateBestQuad('school_2025');
    if (eduFit && (!schoolFit || eduFit.score >= schoolFit.score * 0.85)) {
      resolvedTemplate = 'eduquiz_2025';
      selectedQuad = eduFit.corners;
    } else if (schoolFit) {
      resolvedTemplate = 'school_2025';
      selectedQuad = schoolFit.corners;
    }
  } else {
    const fit = evaluateBestQuad(resolvedTemplate);
    if (fit) selectedQuad = fit.corners;
  }

  if (selectedQuad) {
    return {
      templateUsed: resolvedTemplate,
      autoDetected: true,
      corners: selectedQuad,
    };
  }

  // Dự phòng nếu 1 trong 4 góc bị ngón tay che hoặc cắt sát mép: suy đoán góc thứ 4 theo hình bình hành từ 3 góc tốt nhất
  const allFound = [...tlCands, ...trCands, ...blCands, ...brCands];
  const refCounts = allFound.filter(c => c.isSquareLike).map(c => c.count).sort((a, b) => a - b);
  const medianMarkerCnt = refCounts.length > 0 ? refCounts[Math.floor(refCounts.length / 2)] : 0;

  const pickCornerBest = (list: MarkerCandidate[]): MarkerCandidate | null => {
    if (list.length === 0) return null;
    if (template === 'school_2025') return list[0];
    const strong = list.find(
      c => c.isSquareLike && (medianMarkerCnt <= 0 || c.count >= medianMarkerCnt * 0.4)
    );
    return strong || list.find(c => c.isSquareLike) || list[0];
  };

  const candTL = pickCornerBest(tlCands);
  const candTR = pickCornerBest(trCands);
  const candBL = pickCornerBest(blCands);
  const candBR = pickCornerBest(brCands);

  const bestTL = candTL ? { x: candTL.cx, y: candTL.cy } : null;
  const bestTR = candTR ? { x: candTR.cx, y: candTR.cy } : null;
  const bestBL = candBL ? { x: candBL.cx, y: candBL.cy } : null;
  const bestBR = candBR ? { x: candBR.cx, y: candBR.cy } : null;
  const foundCount = [bestTL, bestTR, bestBL, bestBR].filter(Boolean).length;

  if (foundCount === 3) {
    const clampPt = (p: Point2D): Point2D => ({
      x: Math.max(0.005, Math.min(0.995, p.x)),
      y: Math.max(0.005, Math.min(0.995, p.y)),
    });
    const guessedCorners: OMRCorners = {
      tl: bestTL || clampPt({ x: bestTR!.x - (bestBR!.x - bestBL!.x), y: bestTR!.y - (bestBR!.y - bestBL!.y) }),
      tr: bestTR || clampPt({ x: bestTL!.x + (bestBR!.x - bestBL!.x), y: bestTL!.y + (bestBR!.y - bestBL!.y) }),
      bl: bestBL || clampPt({ x: bestTL!.x + (bestBR!.x - bestTR!.x), y: bestTL!.y + (bestBR!.y - bestTR!.y) }),
      br: bestBR || clampPt({ x: bestTR!.x + (bestBL!.x - bestTL!.x), y: bestTR!.y + (bestBL!.y - bestTL!.y) }),
    };
    const topW = guessedCorners.tr.x - guessedCorners.tl.x;
    const botW = guessedCorners.br.x - guessedCorners.bl.x;
    const leftH = guessedCorners.bl.y - guessedCorners.tl.y;
    const rightH = guessedCorners.br.y - guessedCorners.tr.y;
    const avgWpx = ((topW + botW) * 0.5) * w;
    const avgHpx = ((leftH + rightH) * 0.5) * h;
    const pxAspect = avgHpx / Math.max(1, avgWpx);
    if (topW >= minW && botW >= minW && leftH >= minH && rightH >= minH && pxAspect >= 0.88 && pxAspect <= 2.15) {
      return {
        templateUsed: resolvedTemplate,
        autoDetected: true,
        corners: guessedCorners,
      };
    }
  }

  const anchors = TEMPLATE_ANCHORS[resolvedTemplate];
  return {
    templateUsed: resolvedTemplate,
    autoDetected: false,
    corners: {
      tl: bestTL || anchors[0],
      tr: bestTR || anchors[1],
      bl: bestBL || anchors[2],
      br: bestBR || anchors[3],
    },
  };
};

// Tính tỷ lệ tô đen ở vùng lõi (bán kính trong 60% để bỏ qua viền tròn) + lọc màu đỏ + thích ứng vùng tối
const sampleBubbleCoreFill = (
  data: Uint8ClampedArray,
  w: number,
  h: number,
  cxNorm: number,
  cyNorm: number,
  radiusPx: number
): number => {
  const cx = cxNorm * w;
  const cy = cyNorm * h;
  const coreR = radiusPx * 0.62;
  const r2 = coreR * coreR;

  const minX = Math.max(0, Math.floor(cx - coreR));
  const maxX = Math.min(w - 1, Math.ceil(cx + coreR));
  const minY = Math.max(0, Math.floor(cy - coreR));
  const maxY = Math.min(h - 1, Math.ceil(cy + coreR));

  // Lấy mẫu nền giấy xung quanh ô (vòng ngoài) để tự cân bằng ánh sáng chụp & bóng đổ
  let bgRedSum = 0;
  let bgCount = 0;
  const ringR = radiusPx * 1.35;
  for (let a = 0; a < 8; a++) {
    const ang = (a * Math.PI) / 4;
    const sx = Math.min(w - 1, Math.max(0, Math.round(cx + Math.cos(ang) * ringR)));
    const sy = Math.min(h - 1, Math.max(0, Math.round(cy + Math.sin(ang) * ringR)));
    const idx = (sy * w + sx) * 4;
    // Dùng kênh Red làm chuẩn để triệt tiêu mực đỏ/hồng in trên phiếu
    bgRedSum += data[idx];
    bgCount++;
  }
  const localPaperRed = bgCount > 0 ? bgRedSum / bgCount : 240;
  const normScale = Math.max(36, Math.min(78, localPaperRed * 0.38));

  let darkScoreSum = 0;
  let totalPixels = 0;

  for (let y = minY; y <= maxY; y++) {
    const dy = y - cy;
    for (let x = minX; x <= maxX; x++) {
      const dx = x - cx;
      if (dx * dx + dy * dy > r2) continue;

      const idx = (y * w + x) * 4;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      // Nếu phiếu in màu đỏ: nét in có R cao hơn hẳn B; nét bút chì/mực đen/xanh có độ tối rõ
      const isPrintedRed = r - b > 24 && r > Math.max(110, localPaperRed * 0.72);
      const effectiveBrightness = isPrintedRed ? localPaperRed : (0.55 * r + 0.3 * g + 0.15 * b);
      const drop = Math.max(0, localPaperRed - effectiveBrightness);
      const pixelDarkness = Math.min(1, drop / normScale);
      darkScoreSum += pixelDarkness;
      totalPixels++;
    }
  }

  return totalPixels > 0 ? darkScoreSum / totalPixels : 0;
};

// Chọn đáp án từ 1 nhóm các ô (hỗ trợ phát hiện tô mờ hoặc tô >= 2 ô)
const pickGroupChoice = (scores: number[], minAbsThreshold = 0.22): { indices: number[]; ambiguous: boolean } => {
  if (scores.length === 0) return { indices: [], ambiguous: false };
  const sorted = [...scores].sort((a, b) => a - b);
  const baseline = sorted[Math.floor(sorted.length / 3)] || 0;
  const maxVal = sorted[sorted.length - 1];

  // Độ tương phản giữa ô đậm nhất và nền ô trống
  if (maxVal < minAbsThreshold || maxVal - baseline < 0.14) {
    return { indices: [], ambiguous: false };
  }

  const chosenThreshold = Math.max(minAbsThreshold, baseline + (maxVal - baseline) * 0.58);
  const indices: number[] = [];
  scores.forEach((s, i) => {
    if (s >= chosenThreshold) indices.push(i);
  });

  return {
    indices,
    ambiguous: indices.length > 1,
  };
};

// Phân biệt tự động 2 mẫu phiếu cùng có 4 ô vuông đen ở 4 góc (eduquiz_2025 vs school_8sbd_2025)
const scoreTemplateRingFit = (
  data: Uint8ClampedArray,
  w: number,
  h: number,
  grid: OMRGridDefinition,
  rPx: number
): number => {
  const lumAt = (x: number, y: number) => {
    const ix = Math.min(w - 1, Math.max(0, Math.round(x)));
    const iy = Math.min(h - 1, Math.max(0, Math.round(y)));
    const i = (iy * w + ix) * 4;
    return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  };

  const sampleRingDrop = (nx: number, ny: number): number => {
    const cx = nx * w;
    const cy = ny * h;
    let ringSum = 0;
    let bgSum = 0;
    for (let a = 0; a < 8; a++) {
      const ang = (a * Math.PI) / 4;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      ringSum += lumAt(cx + ca * rPx, cy + sa * rPx);
      bgSum += lumAt(cx + ca * (rPx + 5.5), cy + sa * (rPx + 5.5));
    }
    return (bgSum - ringSum) / 8;
  };

  let sum = 0;
  let cnt = 0;
  // Dùng các cột/hàng khác biệt nhất giữa 2 mẫu: SBD + Mã đề + Phần I + Phần III
  for (const x of [grid.sbdX[0], grid.sbdX[1], grid.sbdX[grid.sbdX.length - 1], grid.examCodeX[grid.examCodeX.length - 1]]) {
    for (const y of [grid.identityY[1], grid.identityY[5], grid.identityY[8]]) {
      sum += sampleRingDrop(x, y);
      cnt++;
    }
  }
  for (let b = 0; b < 4; b++) {
    for (const x of [grid.part1ColsX[b][0], grid.part1ColsX[b][3]]) {
      for (const y of [grid.part1Y[0], grid.part1Y[5], grid.part1Y[9]]) {
        sum += sampleRingDrop(x, y);
        cnt++;
      }
    }
  }
  for (const qIdx of [0, 2, 4, 5]) {
    for (const x of [grid.part3ColsX[qIdx][0], grid.part3ColsX[qIdx][3]]) {
      for (const y of [grid.part3Y[3], grid.part3Y[7], grid.part3Y[10]]) {
        sum += sampleRingDrop(x, y);
        cnt++;
      }
    }
  }
  return cnt > 0 ? sum / cnt : 0;
};

const classifySquareMarkerTemplate = (
  data: Uint8ClampedArray,
  w: number,
  h: number
): { template: 'eduquiz_2025' | 'school_8sbd_2025'; bestScore: number; eduScore: number; s8Score: number } => {
  const eduScore = scoreTemplateRingFit(data, w, h, TEMPLATE_GRIDS.eduquiz_2025, 10.5);
  const s8Score = scoreTemplateRingFit(data, w, h, TEMPLATE_GRIDS.school_8sbd_2025, 12.0);
  if (s8Score > eduScore + 4) {
    return { template: 'school_8sbd_2025', bestScore: s8Score, eduScore, s8Score };
  }
  return { template: 'eduquiz_2025', bestScore: eduScore, eduScore, s8Score };
};

export const detectSheetCornersFromCanvas = (
  canvas: HTMLCanvasElement,
  template: OMRTemplateType | 'auto' = 'auto'
): { corners: OMRCorners; templateUsed: OMRTemplateType; autoDetected: boolean } => {
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx || canvas.width === 0 || canvas.height === 0) {
    const t: OMRTemplateType = template === 'auto' ? 'eduquiz_2025' : template;
    const a = TEMPLATE_ANCHORS[t];
    return {
      templateUsed: t,
      autoDetected: false,
      corners: { tl: a[0], tr: a[1], bl: a[2], br: a[3] },
    };
  }
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return detectSheetCorners(imgData, template);
};

export interface OMRLiveBubbleOverlay {
  x: number; // Normalized 0..1 on live video frame
  y: number;
  r: number; // Normalized relative to frame width
  kind: 'id' | 'p1' | 'p2' | 'p3';
  ambiguous?: boolean;
}

export interface OMRLivePreviewResult {
  corners: OMRCorners;
  templateUsed: OMRTemplateType;
  autoDetected: boolean;
  ringScore: number;
  sharpness: number; // Average edge gradient score (higher = sharper, less hand shake)
  sbdPreview: string;
  examCodePreview: string;
  filledCount: number;
  filledBubbles: OMRLiveBubbleOverlay[];
  signature: string;
}

// Fast live OMR preview: projects canonical bubble positions directly onto the camera frame
// via homography H without allocating a full 1400x1980 warped canvas (<15ms on mobile).
export const detectLiveOMRPreviewFromCanvas = (
  canvas: HTMLCanvasElement,
  template: OMRTemplateType | 'auto' = 'auto'
): OMRLivePreviewResult => {
  const empty = (t: OMRTemplateType, c: OMRCorners, autoDetected: boolean): OMRLivePreviewResult => ({
    corners: c,
    templateUsed: t,
    autoDetected,
    ringScore: 0,
    sharpness: 0,
    sbdPreview: '',
    examCodePreview: '',
    filledCount: 0,
    filledBubbles: [],
    signature: '',
  });

  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const w = canvas.width;
  const h = canvas.height;
  if (!ctx || w === 0 || h === 0) {
    const t: OMRTemplateType = template === 'auto' ? 'eduquiz_2025' : template;
    const a = TEMPLATE_ANCHORS[t];
    return empty(t, { tl: a[0], tr: a[1], bl: a[2], br: a[3] }, false);
  }

  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  const det = detectSheetCorners(imgData, template);
  if (!det.autoDetected) {
    return empty(det.templateUsed, det.corners, false);
  }

  const makeProj = (tpl: OMRTemplateType, corners: OMRCorners) => {
    const dst = TEMPLATE_ANCHORS[tpl];
    const src: [Point2D, Point2D, Point2D, Point2D] = [
      { x: corners.tl.x * w, y: corners.tl.y * h },
      { x: corners.tr.x * w, y: corners.tr.y * h },
      { x: corners.bl.x * w, y: corners.bl.y * h },
      { x: corners.br.x * w, y: corners.br.y * h },
    ];
    const H = computePerspectiveMatrix(dst, src);
    if (!H) return null;
    const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = H;
    return (nx: number, ny: number): { x: number; y: number } => {
      const denom = h6 * nx + h7 * ny + h8;
      return {
        x: (h0 * nx + h1 * ny + h2) / denom,
        y: (h3 * nx + h4 * ny + h5) / denom,
      };
    };
  };

  const lumAt = (px: number, py: number): number => {
    const ix = Math.min(w - 1, Math.max(0, Math.round(px)));
    const iy = Math.min(h - 1, Math.max(0, Math.round(py)));
    const i = (iy * w + ix) * 4;
    return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  };

  const evalRingProjected = (
    proj: (nx: number, ny: number) => { x: number; y: number },
    grid: OMRGridDefinition
  ): number => {
    const sampleDrop = (nx: number, ny: number): number => {
      const p = proj(nx, ny);
      const pr = proj(nx + grid.bubbleRadiusRatio, ny);
      const rPx = Math.max(2.2, Math.hypot(pr.x - p.x, pr.y - p.y));
      let ringSum = 0;
      let bgSum = 0;
      for (let a = 0; a < 8; a++) {
        const ang = (a * Math.PI) / 4;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        ringSum += lumAt(p.x + ca * rPx, p.y + sa * rPx);
        bgSum += lumAt(p.x + ca * (rPx * 1.5), p.y + sa * (rPx * 1.5));
      }
      return (bgSum - ringSum) / 8;
    };

    let sum = 0;
    let cnt = 0;
    for (const x of [grid.sbdX[0], grid.sbdX[grid.sbdX.length - 1], grid.examCodeX[grid.examCodeX.length - 1]]) {
      for (const y of [grid.identityY[1], grid.identityY[6]]) {
        sum += sampleDrop(x, y);
        cnt++;
      }
    }
    for (let b = 0; b < 4; b++) {
      for (const x of [grid.part1ColsX[b][0], grid.part1ColsX[b][3]]) {
        for (const y of [grid.part1Y[0], grid.part1Y[5], grid.part1Y[9]]) {
          sum += sampleDrop(x, y);
          cnt++;
        }
      }
    }
    for (const qIdx of [0, 2, 5]) {
      for (const x of [grid.part3ColsX[qIdx][0], grid.part3ColsX[qIdx][3]]) {
        for (const y of [grid.part3Y[3], grid.part3Y[9]]) {
          sum += sampleDrop(x, y);
          cnt++;
        }
      }
    }
    return cnt > 0 ? sum / cnt : 0;
  };

  const flip180 = (c: OMRCorners): OMRCorners => ({
    tl: c.br,
    tr: c.bl,
    bl: c.tr,
    br: c.tl,
  });

  let bestCorners = det.corners;
  let bestTemplate: OMRTemplateType = template !== 'auto' ? template : det.templateUsed;
  let bestProj = makeProj(bestTemplate, bestCorners);
  if (!bestProj) return empty(bestTemplate, bestCorners, true);

  let bestRingScore = evalRingProjected(bestProj, TEMPLATE_GRIDS[bestTemplate]);

  // If auto mode on square-marker sheets, compare eduquiz_2025 vs school_8sbd_2025
  if (template === 'auto' && det.templateUsed !== 'school_2025') {
    const altTpl: OMRTemplateType = bestTemplate === 'eduquiz_2025' ? 'school_8sbd_2025' : 'eduquiz_2025';
    const altProj = makeProj(altTpl, bestCorners);
    if (altProj) {
      const altScore = evalRingProjected(altProj, TEMPLATE_GRIDS[altTpl]);
      if (altScore > bestRingScore + 3) {
        bestTemplate = altTpl;
        bestProj = altProj;
        bestRingScore = altScore;
      }
    }
  }

  // If ring fit is weak, test 180-degree rotated orientation (handles upside-down external sheets too)
  if (bestRingScore < 14) {
    const revC = flip180(det.corners);
    const revCandidates: OMRTemplateType[] =
      template !== 'auto'
        ? [template]
        : det.templateUsed === 'school_2025'
          ? ['school_2025']
          : ['eduquiz_2025', 'school_8sbd_2025'];
    for (const tpl of revCandidates) {
      const revProj = makeProj(tpl, revC);
      if (!revProj) continue;
      const revScore = evalRingProjected(revProj, TEMPLATE_GRIDS[tpl]);
      if (revScore > bestRingScore + 4) {
        bestCorners = revC;
        bestTemplate = tpl;
        bestProj = revProj;
        bestRingScore = revScore;
      }
    }
  }

  // Fast interior sharpness estimate (mean absolute adjacent luminance delta across canonical grid)
  let gradSum = 0;
  let gradCnt = 0;
  for (let gy = 0.14; gy <= 0.88; gy += 0.06) {
    for (let gx = 0.10; gx <= 0.90; gx += 0.04) {
      const p = bestProj(gx, gy);
      const px = Math.min(w - 2, Math.max(1, Math.round(p.x)));
      const py = Math.min(h - 2, Math.max(1, Math.round(p.y)));
      const c = lumAt(px, py);
      gradSum += Math.abs(c - lumAt(px + 1, py)) + Math.abs(c - lumAt(px, py + 1));
      gradCnt += 2;
    }
  }
  const sharpness = gradCnt > 0 ? gradSum / gradCnt : 0;

  // Sample fill darkness directly around projected bubble center (using same red-ink filter as full scan)
  const grid = TEMPLATE_GRIDS[bestTemplate];
  const sampleProjectedBubble = (nx: number, ny: number): { score: number; px: number; py: number; rPx: number } => {
    const p = bestProj!(nx, ny);
    const pr = bestProj!(nx + grid.bubbleRadiusRatio, ny);
    const rPx = Math.max(2.0, Math.hypot(pr.x - p.x, pr.y - p.y));
    const coreR = rPx * 0.62;
    const r2 = coreR * coreR;

    const minX = Math.max(0, Math.floor(p.x - coreR));
    const maxX = Math.min(w - 1, Math.ceil(p.x + coreR));
    const minY = Math.max(0, Math.floor(p.y - coreR));
    const maxY = Math.min(h - 1, Math.ceil(p.y + coreR));

    let bgRedSum = 0;
    let bgCount = 0;
    const ringR = rPx * 1.38;
    for (let a = 0; a < 8; a++) {
      const ang = (a * Math.PI) / 4;
      const sx = Math.min(w - 1, Math.max(0, Math.round(p.x + Math.cos(ang) * ringR)));
      const sy = Math.min(h - 1, Math.max(0, Math.round(p.y + Math.sin(ang) * ringR)));
      bgRedSum += data[(sy * w + sx) * 4];
      bgCount++;
    }
    const localPaperRed = bgCount > 0 ? bgRedSum / bgCount : 240;
    const normScale = Math.max(36, Math.min(78, localPaperRed * 0.38));

    let darkSum = 0;
    let cnt = 0;
    for (let y = minY; y <= maxY; y++) {
      const dy = y - p.y;
      for (let x = minX; x <= maxX; x++) {
        const dx = x - p.x;
        if (dx * dx + dy * dy > r2) continue;
        const idx = (y * w + x) * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const isPrintedRed = r - b > 24 && r > Math.max(110, localPaperRed * 0.72);
        const eff = isPrintedRed ? localPaperRed : 0.55 * r + 0.3 * g + 0.15 * b;
        const drop = Math.max(0, localPaperRed - eff);
        darkSum += Math.min(1, drop / normScale);
        cnt++;
      }
    }
    return { score: cnt > 0 ? darkSum / cnt : 0, px: p.x, py: p.y, rPx };
  };

  const filledBubbles: OMRLiveBubbleOverlay[] = [];
  const pushChoice = (
    samples: Array<{ score: number; px: number; py: number; rPx: number }>,
    kind: OMRLiveBubbleOverlay['kind']
  ): { indices: number[]; ambiguous: boolean } => {
    const res = pickGroupChoice(
      samples.map(s => s.score),
      0.22
    );
    res.indices.forEach(i => {
      const s = samples[i];
      filledBubbles.push({
        x: s.px / w,
        y: s.py / h,
        r: s.rPx / w,
        kind,
        ambiguous: res.ambiguous,
      });
    });
    return res;
  };

  let sbdPreview = '';
  for (let c = 0; c < grid.sbdX.length; c++) {
    const samples = grid.identityY.map(y => sampleProjectedBubble(grid.sbdX[c], y));
    const { indices, ambiguous } = pushChoice(samples, 'id');
    sbdPreview += indices.length === 1 && !ambiguous ? String(indices[0]) : '?';
  }

  let examCodePreview = '';
  for (let c = 0; c < grid.examCodeX.length; c++) {
    const samples = grid.identityY.map(y => sampleProjectedBubble(grid.examCodeX[c], y));
    const { indices, ambiguous } = pushChoice(samples, 'id');
    examCodePreview += indices.length === 1 && !ambiguous ? String(indices[0]) : '?';
  }

  let answeredCount = 0;
  const sigParts: string[] = [bestTemplate, sbdPreview, examCodePreview];

  // Part 1 (40 questions x 4)
  for (let qIdx = 0; qIdx < 40; qIdx++) {
    const bIdx = Math.floor(qIdx / 10);
    const rIdx = qIdx % 10;
    const samples = grid.part1ColsX[bIdx].map(x => sampleProjectedBubble(x, grid.part1Y[rIdx]));
    const { indices } = pushChoice(samples, 'p1');
    if (indices.length >= 1) answeredCount++;
    sigParts.push(indices.length === 1 ? String(indices[0]) : '-');
  }

  // Part 2 (8 questions x 4 sub-items x 2)
  for (let qIdx = 0; qIdx < 8; qIdx++) {
    const bIdx = Math.floor(qIdx / 2);
    const baseCol = (qIdx % 2) * 2;
    for (let sIdx = 0; sIdx < 4; sIdx++) {
      const y = grid.part2Y[sIdx];
      const samples = [
        sampleProjectedBubble(grid.part2ColsX[bIdx][baseCol], y),
        sampleProjectedBubble(grid.part2ColsX[bIdx][baseCol + 1], y),
      ];
      const { indices } = pushChoice(samples, 'p2');
      if (indices.length >= 1) answeredCount++;
    }
  }

  // Part 3 (6 questions x 4 columns)
  for (let qIdx = 0; qIdx < 6; qIdx++) {
    const colsX = grid.part3ColsX[qIdx];
    let hasAny = false;
    for (let cIdx = 0; cIdx < 4; cIdx++) {
      const validRows: number[] = [];
      for (let rIdx = 0; rIdx < grid.part3Y.length; rIdx++) {
        if (rIdx === 0 && cIdx !== 0) continue;
        if (rIdx === 1 && (cIdx === 0 || cIdx === 3)) continue;
        validRows.push(rIdx);
      }
      const samples = validRows.map(rIdx => sampleProjectedBubble(colsX[cIdx], grid.part3Y[rIdx]));
      const { indices } = pushChoice(samples, 'p3');
      if (indices.length >= 1) hasAny = true;
    }
    if (hasAny) answeredCount++;
  }

  return {
    corners: bestCorners,
    templateUsed: bestTemplate,
    autoDetected: true,
    ringScore: bestRingScore,
    sharpness,
    sbdPreview,
    examCodePreview,
    filledCount: answeredCount,
    filledBubbles,
    signature: sigParts.join(','),
  };
};

// ============================================================================
// 3. QUÉT PHIẾU HOÀN CHỈNH TỪ ẢNH GỐC HOẶC 4 GÓC ĐÃ CHỈNH TAY
// ============================================================================
const warpImageByCorners = (
  srcCanvas: HTMLCanvasElement,
  srcImgData: ImageData,
  templateUsed: OMRTemplateType,
  corners: OMRCorners
): { warpCanvas: HTMLCanvasElement; warpCtx: CanvasRenderingContext2D } => {
  const srcW = srcImgData.width;
  const srcH = srcImgData.height;
  const dstAnchors = TEMPLATE_ANCHORS[templateUsed];
  const dstPixels: [Point2D, Point2D, Point2D, Point2D] = [
    { x: dstAnchors[0].x * CANONICAL_W, y: dstAnchors[0].y * CANONICAL_H },
    { x: dstAnchors[1].x * CANONICAL_W, y: dstAnchors[1].y * CANONICAL_H },
    { x: dstAnchors[2].x * CANONICAL_W, y: dstAnchors[2].y * CANONICAL_H },
    { x: dstAnchors[3].x * CANONICAL_W, y: dstAnchors[3].y * CANONICAL_H },
  ];
  const srcPixels: [Point2D, Point2D, Point2D, Point2D] = [
    { x: corners.tl.x * srcW, y: corners.tl.y * srcH },
    { x: corners.tr.x * srcW, y: corners.tr.y * srcH },
    { x: corners.bl.x * srcW, y: corners.bl.y * srcH },
    { x: corners.br.x * srcW, y: corners.br.y * srcH },
  ];

  const H = computePerspectiveMatrix(dstPixels, srcPixels);
  const warpCanvas = document.createElement('canvas');
  warpCanvas.width = CANONICAL_W;
  warpCanvas.height = CANONICAL_H;
  const warpCtx = warpCanvas.getContext('2d', { willReadFrequently: true })!;
  const warpImgData = warpCtx.createImageData(CANONICAL_W, CANONICAL_H);

  if (H) {
    const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = H;
    const sData = srcImgData.data;
    const wData = warpImgData.data;

    for (let dy = 0; dy < CANONICAL_H; dy++) {
      for (let dx = 0; dx < CANONICAL_W; dx++) {
        const denom = h6 * dx + h7 * dy + h8;
        const sx = (h0 * dx + h1 * dy + h2) / denom;
        const sy = (h3 * dx + h4 * dy + h5) / denom;
        const dstIdx = (dy * CANONICAL_W + dx) * 4;

        if (sx >= 0 && sx < srcW - 1 && sy >= 0 && sy < srcH - 1) {
          const ix = sx | 0;
          const iy = sy | 0;
          const fx = sx - ix;
          const fy = sy - iy;
          const i00 = (iy * srcW + ix) * 4;
          const i10 = i00 + 4;
          const i01 = i00 + srcW * 4;
          const i11 = i01 + 4;
          const w00 = (1 - fx) * (1 - fy);
          const w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy;
          const w11 = fx * fy;

          wData[dstIdx] = sData[i00] * w00 + sData[i10] * w10 + sData[i01] * w01 + sData[i11] * w11;
          wData[dstIdx + 1] = sData[i00 + 1] * w00 + sData[i10 + 1] * w10 + sData[i01 + 1] * w01 + sData[i11 + 1] * w11;
          wData[dstIdx + 2] = sData[i00 + 2] * w00 + sData[i10 + 2] * w10 + sData[i01 + 2] * w01 + sData[i11 + 2] * w11;
          wData[dstIdx + 3] = 255;
        } else {
          wData[dstIdx] = 255;
          wData[dstIdx + 1] = 255;
          wData[dstIdx + 2] = 255;
          wData[dstIdx + 3] = 255;
        }
      }
    }
    warpCtx.putImageData(warpImgData, 0, 0);
  } else {
    warpCtx.drawImage(srcCanvas, 0, 0, CANONICAL_W, CANONICAL_H);
  }

  return { warpCanvas, warpCtx };
};

export async function scanOMRSheetImage(
  imageSrc: string,
  options: {
    template?: OMRTemplateType | 'auto';
    manualCorners?: OMRCorners | null;
    offsetX?: number;
    offsetY?: number;
  } = {}
): Promise<OMRScanRawResult> {
  const img = await loadImageElement(imageSrc);

  // Vẽ ảnh gốc lên canvas làm việc (giới hạn cạnh dài <= 1800px để nhanh và sắc nét)
  const maxDim = 1800;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const srcW = Math.round(img.width * scale);
  const srcH = Math.round(img.height * scale);

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = srcW;
  srcCanvas.height = srcH;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true })!;
  srcCtx.drawImage(img, 0, 0, srcW, srcH);
  const srcImgData = srcCtx.getImageData(0, 0, srcW, srcH);

  const tryDecodeQR = (d: Uint8ClampedArray, w: number, h: number) =>
    jsQR(d, w, h, { inversionAttempts: 'attemptBoth' });

  // Helper xoay ngược tọa độ góc nếu kiểm tra ảnh xoay 90° CW/CCW
  const detectRotated = (cw: boolean) => {
    const rCanvas = document.createElement('canvas');
    rCanvas.width = srcH;
    rCanvas.height = srcW;
    const rCtx = rCanvas.getContext('2d', { willReadFrequently: true })!;
    if (cw) {
      rCtx.translate(srcH, 0);
      rCtx.rotate(Math.PI / 2);
    } else {
      rCtx.translate(0, srcW);
      rCtx.rotate(-Math.PI / 2);
    }
    rCtx.drawImage(srcCanvas, 0, 0);
    const rImg = rCtx.getImageData(0, 0, srcH, srcW);
    const rDet = detectSheetCorners(rImg, options.template || 'auto');
    if (!rDet.autoDetected) return null;
    const unmap = (p: Point2D): Point2D => (cw ? { x: p.y, y: 1 - p.x } : { x: 1 - p.y, y: p.x });
    return {
      templateUsed: rDet.templateUsed,
      autoDetected: true,
      corners: {
        tl: unmap(rDet.corners.tl),
        tr: unmap(rDet.corners.tr),
        bl: unmap(rDet.corners.bl),
        br: unmap(rDet.corners.br),
      },
    };
  };

  // 1. Xác định 4 góc & mẫu phiếu (tự thử xoay 90° / 270° nếu chưa bắt được)
  let detected = detectSheetCorners(srcImgData, options.template || 'auto');
  if (!options.manualCorners && !detected.autoDetected) {
    const rotFit = detectRotated(true) || detectRotated(false);
    if (rotFit) detected = rotFit;
  }

  let templateUsed: OMRTemplateType =
    options.template && options.template !== 'auto' ? options.template : detected.templateUsed;
  let corners = options.manualCorners || detected.corners;

  // 2. Phối cảnh căn phẳng tờ giấy về CANONICAL_W x CANONICAL_H (1400 x 1980)
  let { warpCanvas, warpCtx } = warpImageByCorners(srcCanvas, srcImgData, templateUsed, corners);

  // 2b. Tự kiểm tra xoay 180° (và 90°/270° dự phòng) dựa trên độ khớp viền tròn — hoạt động ngay cả khi phiếu KHÔNG có QR
  const flip180 = (c: OMRCorners): OMRCorners => ({
    tl: c.br,
    tr: c.bl,
    bl: c.tr,
    br: c.tl,
  });

  const scoreExistingWarp = (
    w: { warpCanvas: HTMLCanvasElement; warpCtx: CanvasRenderingContext2D },
    baseTpl: OMRTemplateType
  ): { score: number; resolvedTpl: OMRTemplateType; wc: HTMLCanvasElement; wctx: CanvasRenderingContext2D } => {
    const wd = w.warpCtx.getImageData(0, 0, CANONICAL_W, CANONICAL_H).data;
    if (options.template && options.template !== 'auto') {
      const rPx = options.template === 'school_8sbd_2025' ? 12.0 : 10.5;
      return {
        score: scoreTemplateRingFit(wd, CANONICAL_W, CANONICAL_H, TEMPLATE_GRIDS[options.template], rPx),
        resolvedTpl: options.template,
        wc: w.warpCanvas,
        wctx: w.warpCtx,
      };
    }
    if (baseTpl === 'school_2025') {
      return {
        score: scoreTemplateRingFit(wd, CANONICAL_W, CANONICAL_H, TEMPLATE_GRIDS.school_2025, 10.5),
        resolvedTpl: 'school_2025',
        wc: w.warpCanvas,
        wctx: w.warpCtx,
      };
    }
    const cls = classifySquareMarkerTemplate(wd, CANONICAL_W, CANONICAL_H);
    return {
      score: cls.bestScore,
      resolvedTpl: cls.template,
      wc: w.warpCanvas,
      wctx: w.warpCtx,
    };
  };

  const evalWarpRing = (c: OMRCorners, baseTpl: OMRTemplateType) =>
    scoreExistingWarp(warpImageByCorners(srcCanvas, srcImgData, baseTpl, c), baseTpl);

  if (!options.manualCorners) {
    let bestEval = scoreExistingWarp({ warpCanvas, warpCtx }, templateUsed);
    // Nếu điểm khớp viền chưa rõ (có thể bị lộn ngược 180°), thử lật 180°
    if (bestEval.score < 22) {
      const revC = flip180(corners);
      const revEval = evalWarpRing(revC, templateUsed);
      if (revEval.score > bestEval.score + 5) {
        corners = revC;
        bestEval = revEval;
      }
    }
    // Nếu vẫn yếu (có thể camera chụp ngang 90°/270°), thử cả 90° CW/CCW và 180° của chúng
    if (bestEval.score < 16) {
      for (const cw of [true, false]) {
        const rDet = detectRotated(cw);
        if (!rDet) continue;
        const rEval = evalWarpRing(rDet.corners, rDet.templateUsed);
        if (rEval.score > bestEval.score + 5) {
          corners = rDet.corners;
          detected = rDet;
          bestEval = rEval;
        }
        const rRevC = flip180(rDet.corners);
        const rRevEval = evalWarpRing(rRevC, rDet.templateUsed);
        if (rRevEval.score > bestEval.score + 5) {
          corners = rRevC;
          detected = { ...rDet, corners: rRevC };
          bestEval = rRevEval;
        }
      }
    }
    warpCanvas = bestEval.wc;
    warpCtx = bestEval.wctx;
    templateUsed = bestEval.resolvedTpl;
  }

  // 3. Quét QR ở khung QR trên phiếu phẳng -> toàn phần đầu phiếu -> ảnh gốc (và kiểm tra ảnh lộn ngược 180 độ)
  let qrRaw: string | null = null;
  if (templateUsed !== 'school_8sbd_2025') {
    const qrBox = warpCtx.getImageData(
      Math.round(CANONICAL_W * 0.52),
      Math.round(CANONICAL_H * 0.08),
      Math.round(CANONICAL_W * 0.22),
      Math.round(CANONICAL_H * 0.18)
    );
    qrRaw = tryDecodeQR(qrBox.data, qrBox.width, qrBox.height)?.data || null;

    if (!qrRaw) {
      const headerCrop = warpCtx.getImageData(0, 0, CANONICAL_W, Math.round(CANONICAL_H * 0.34));
      qrRaw = tryDecodeQR(headerCrop.data, headerCrop.width, headerCrop.height)?.data || null;
    }

    if (!qrRaw) {
      const origQr = tryDecodeQR(srcImgData.data, srcW, srcH);
      if (origQr?.data) {
        qrRaw = origQr.data;
        // Nếu phát hiện mã QR nằm ở nửa dưới ảnh khi không chỉnh tay và chưa bị lật 180° -> ảnh chụp bị xoay ngược 180 độ
        if (!options.manualCorners && corners.tl.y < corners.bl.y && origQr.location.topLeftCorner.y > srcH * 0.55) {
          corners = flip180(corners);
          ({ warpCanvas, warpCtx } = warpImageByCorners(srcCanvas, srcImgData, templateUsed, corners));
        }
      }
    }
  }

  let qrStudentCode: string | null = null;
  let qrExamCode: string | null = null;
  if (qrRaw && qrRaw.startsWith('EQ|')) {
    const parts = qrRaw.split('|');
    qrStudentCode = parts[1]?.trim() || null;
    qrExamCode = parts[2]?.trim() || null;
  }

  const finalWarpData = warpCtx.getImageData(0, 0, CANONICAL_W, CANONICAL_H).data;

  // Khi ở chế độ tự động và bắt được 4 ô vuông đen mà có QR EQ| -> chắc chắn là eduquiz_2025
  if ((!options.template || options.template === 'auto') && templateUsed !== 'school_2025') {
    templateUsed = qrStudentCode
      ? 'eduquiz_2025'
      : classifySquareMarkerTemplate(finalWarpData, CANONICAL_W, CANONICAL_H).template;
  }

  const grid = TEMPLATE_GRIDS[templateUsed];
  const ox = options.offsetX || 0;
  const oy = options.offsetY || 0;
  const bubbleRadius = Math.round(CANONICAL_W * grid.bubbleRadiusRatio);

  const sampleAt = (nx: number, ny: number) =>
    sampleBubbleCoreFill(finalWarpData, CANONICAL_W, CANONICAL_H, nx + ox, ny + oy, bubbleRadius);

  const warnings: string[] = [];
  if (!options.manualCorners && !detected.autoDetected) {
    warnings.push('Không bắt được đủ 4 dấu định vị góc tự động; hãy kiểm tra lại 4 điểm góc nếu kết quả bị lệch.');
  }

  // 4. Đọc Số báo danh (6 hoặc 8 cột x 10 hàng)
  let sbdDigits = '';
  for (let c = 0; c < grid.sbdX.length; c++) {
    const colScores = grid.identityY.map(y => sampleAt(grid.sbdX[c], y));
    const { indices, ambiguous } = pickGroupChoice(colScores, 0.21);
    if (indices.length === 1 && !ambiguous) sbdDigits += String(indices[0]);
    else sbdDigits += '?';
  }

  // 5. Đọc Mã đề thi (3 hoặc 4 cột x 10 hàng)
  let examCodeDigits = '';
  for (let c = 0; c < grid.examCodeX.length; c++) {
    const colScores = grid.identityY.map(y => sampleAt(grid.examCodeX[c], y));
    const { indices, ambiguous } = pickGroupChoice(colScores, 0.21);
    if (indices.length === 1 && !ambiguous) examCodeDigits += String(indices[0]);
    else examCodeDigits += '?';
  }

  // 6. Đọc PHẦN I (40 câu x 4 đáp án A, B, C, D)
  const part1Answers: (string | null)[] = [];
  const part1Bubbles: OMRBubbleSample[][] = [];
  const letters = ['A', 'B', 'C', 'D'];

  for (let qIdx = 0; qIdx < 40; qIdx++) {
    const blockIdx = Math.floor(qIdx / 10);
    const rowIdx = qIdx % 10;
    const colsX = grid.part1ColsX[blockIdx];
    const y = grid.part1Y[rowIdx];

    const scores = colsX.map(x => sampleAt(x, y));
    const { indices, ambiguous } = pickGroupChoice(scores, 0.21);

    const rowBubbles: OMRBubbleSample[] = colsX.map((x, oi) => ({
      x: x + ox,
      y: y + oy,
      fillScore: scores[oi],
      selected: indices.includes(oi),
    }));
    part1Bubbles.push(rowBubbles);

    if (ambiguous) {
      part1Answers.push('MULTI');
    } else if (indices.length === 1) {
      part1Answers.push(letters[indices[0]]);
    } else {
      part1Answers.push(null);
    }
  }

  // 7. Đọc PHẦN II (8 câu x 4 ý a,b,c,d x 2 ô Đúng/Sai)
  const part2Answers: (('True' | 'False' | 'MULTI' | null)[])[] = [];
  const part2Bubbles: OMRBubbleSample[][][] = [];

  for (let qIdx = 0; qIdx < 8; qIdx++) {
    const blockIdx = Math.floor(qIdx / 2);
    const subColBase = (qIdx % 2) * 2; // Cặp cột (0,1) hoặc (2,3)
    const xTrue = grid.part2ColsX[blockIdx][subColBase];
    const xFalse = grid.part2ColsX[blockIdx][subColBase + 1];

    const qAns: ('True' | 'False' | 'MULTI' | null)[] = [];
    const qBubbles: OMRBubbleSample[][] = [];

    for (let sIdx = 0; sIdx < 4; sIdx++) {
      const y = grid.part2Y[sIdx];
      const sTrue = sampleAt(xTrue, y);
      const sFalse = sampleAt(xFalse, y);
      const { indices, ambiguous } = pickGroupChoice([sTrue, sFalse], 0.21);

      qBubbles.push([
        { x: xTrue + ox, y: y + oy, fillScore: sTrue, selected: indices.includes(0) },
        { x: xFalse + ox, y: y + oy, fillScore: sFalse, selected: indices.includes(1) },
      ]);

      if (ambiguous) qAns.push('MULTI');
      else if (indices.length === 1) qAns.push(indices[0] === 0 ? 'True' : 'False');
      else qAns.push(null);
    }

    part2Answers.push(qAns);
    part2Bubbles.push(qBubbles);
  }

  // 8. Đọc PHẦN III (6 câu x 4 cột x 12 hàng)
  const part3Answers: string[] = [];
  const part3Ambiguous: boolean[] = [];
  const part3Bubbles: OMRBubbleSample[][][] = [];

  for (let qIdx = 0; qIdx < 6; qIdx++) {
    const colsX = grid.part3ColsX[qIdx];
    let strVal = '';
    let hasAmbig = false;
    const qColsBubbles: OMRBubbleSample[][] = [];

    for (let cIdx = 0; cIdx < 4; cIdx++) {
      const x = colsX[cIdx];
      const validRows: number[] = [];
      for (let rIdx = 0; rIdx < grid.part3Y.length; rIdx++) {
        // Hàng '-' (0) chỉ tồn tại ở cột 0; hàng ',' (1) chỉ tồn tại ở cột 1 & 2
        if (rIdx === 0 && cIdx !== 0) continue;
        if (rIdx === 1 && (cIdx === 0 || cIdx === 3)) continue;
        validRows.push(rIdx);
      }

      const rowScores = validRows.map(rIdx => sampleAt(x, grid.part3Y[rIdx]));
      const { indices, ambiguous } = pickGroupChoice(rowScores, 0.21);

      const colBubbles: OMRBubbleSample[] = validRows.map((rIdx, i) => ({
        x: x + ox,
        y: grid.part3Y[rIdx] + oy,
        fillScore: rowScores[i],
        selected: indices.includes(i),
      }));
      qColsBubbles.push(colBubbles);

      if (ambiguous) {
        hasAmbig = true;
      } else if (indices.length === 1) {
        const pickedRowIdx = validRows[indices[0]];
        strVal += PART3_ROW_CHARS[pickedRowIdx];
      }
    }

    part3Answers.push(strVal);
    part3Ambiguous.push(hasAmbig);
    part3Bubbles.push(qColsBubbles);
  }

  return {
    templateUsed,
    corners,
    cornersAutoDetected: detected.autoDetected,
    warpedImageDataUrl: warpCanvas.toDataURL('image/jpeg', 0.85),
    warpedWidth: CANONICAL_W,
    warpedHeight: CANONICAL_H,
    qrRaw,
    qrStudentCode,
    qrExamCode,
    sbdDigits,
    examCodeDigits,
    part1Answers,
    part1Bubbles,
    part2Answers,
    part2Bubbles,
    part3Answers,
    part3Ambiguous,
    part3Bubbles,
    warnings,
  };
}

// ============================================================================
// 4. ĐỐI SOÁT HỌC SINH THÔNG MINH (QR + SBD 6 SỐ + MÃ HS CHỮ/SỐ HS01A02)
// ============================================================================
export function matchStudentFromOMR(
  scan: Pick<OMRScanRawResult, 'qrStudentCode' | 'sbdDigits'>,
  students: User[],
  preferredClassId?: string,
  preferredClassName?: string
): { student: User | null; confidence: 'exact' | 'digit_match' | 'none'; note?: string } {
  const normPrefName = (preferredClassName || '').trim().toUpperCase();
  const pool =
    preferredClassId && preferredClassId !== 'all'
      ? students.filter(s => {
          if (s.classId === preferredClassId) return true;
          const sName = (s.className || '').trim().toUpperCase();
          return Boolean(normPrefName && sName && sName === normPrefName);
        })
      : students;

  // Ưu tiên 1: Khớp từ mã QR trên phiếu in EduQuiz (khớp MAHS hoặc SBD)
  if (scan.qrStudentCode) {
    const target = scan.qrStudentCode.trim().toUpperCase();
    const exactQr =
      pool.find(
        s =>
          (s.studentCode || '').trim().toUpperCase() === target ||
          (s.sbd || '').trim().toUpperCase() === target
      ) ||
      students.find(
        s =>
          (s.studentCode || '').trim().toUpperCase() === target ||
          (s.sbd || '').trim().toUpperCase() === target
      );
    if (exactQr) {
      return { student: exactQr, confidence: 'exact', note: 'Khớp từ QR Code' };
    }
  }

  // Ưu tiên 2: Khớp từ ô tô 7. Số báo danh (hỗ trợ cả phiếu trắng của trường không có QR)
  const cleanDigits = scan.sbdDigits.replace(/\?/g, '').trim();
  if (!cleanDigits || cleanDigits.length < 2) {
    return { student: null, confidence: 'none', note: 'Chưa đọc đủ Số báo danh' };
  }

  // 2a. Khớp chính xác cột SBD chuẩn hóa (ưu tiên trong lớp chọn, sau đó toàn trường)
  const normClean = cleanDigits.replace(/^0+/, '') || '0';
  const matchSbdFn = (s: User) => {
    const sbdVal = (s.sbd || '').trim();
    if (!sbdVal) return false;
    return sbdVal === cleanDigits || sbdVal.replace(/^0+/, '') === normClean;
  };
  const exactSbdInPool = pool.find(matchSbdFn);
  if (exactSbdInPool) {
    return {
      student: exactSbdInPool,
      confidence: 'exact',
      note: `Khớp SBD ${exactSbdInPool.sbd}`,
    };
  }
  const exactSbdGlobal = students.filter(matchSbdFn);
  if (exactSbdGlobal.length === 1) {
    return {
      student: exactSbdGlobal[0],
      confidence: 'exact',
      note: `Khớp SBD toàn trường ${exactSbdGlobal[0].sbd}`,
    };
  }

  // 2b. Khớp chính xác chuỗi số với MAHS (dành cho MAHS dạng số)
  const exactNum =
    pool.find(s => (s.studentCode || '').trim() === cleanDigits) ||
    pool.find(s => (s.studentCode || '').trim().replace(/^0+/, '') === normClean);
  if (exactNum) {
    return { student: exactNum, confidence: 'exact', note: `Khớp SBD ${cleanDigits}` };
  }

  // Khớp theo phần số trích xuất từ mã HS01A02 -> "0102", HS11A08 -> "1108"
  const normDigits = cleanDigits.replace(/^0+/, '') || '0';
  const candidates = (pool.length > 0 ? pool : students).filter(s => {
    const codeDigits = (s.studentCode || '').replace(/\D/g, '');
    if (!codeDigits) return false;
    const normCodeDigits = codeDigits.replace(/^0+/, '') || '0';
    return (
      codeDigits === cleanDigits ||
      normCodeDigits === normDigits ||
      cleanDigits.endsWith(codeDigits) ||
      codeDigits.endsWith(normDigits)
    );
  });

  if (candidates.length === 1) {
    return {
      student: candidates[0],
      confidence: 'digit_match',
      note: `Khớp phần số SBD "${cleanDigits}" → ${candidates[0].studentCode}`,
    };
  }

  if (candidates.length > 1) {
    return {
      student: null,
      confidence: 'none',
      note: `SBD "${cleanDigits}" trùng nhiều HS (${candidates.map(c => c.studentCode).slice(0, 3).join(', ')}); hãy chọn lớp hoặc chọn tên HS.`,
    };
  }

  return { student: null, confidence: 'none', note: `Không tìm thấy HS khớp SBD "${scan.sbdDigits}"` };
}

// ============================================================================
// 5. TRỘN MÃ ĐỀ GIẤY & CHẤM ĐIỂM CHUẨN GDPT 2025
// ============================================================================
export function generatePaperVariantsForQuiz(
  quiz: Quiz,
  codes: string[]
): PaperExamVariant[] {
  const existing = quiz.paperVariants || [];
  const nextVariants: PaperExamVariant[] = [];

  for (const rawCode of codes) {
    const code = rawCode.trim().padStart(3, '0').slice(-3);
    const shuffledQs = shuffleQuestionsByParts(quiz.questions || []);
    const mcqOptionOrders: Record<string, number[]> = {};

    shuffledQs.forEach(q => {
      if (q.type === 'mcq' && Array.isArray(q.options) && q.options.length > 0) {
        const idxs = q.options.map((_, i) => i);
        mcqOptionOrders[q.id] = shuffleArray(idxs);
      }
    });

    nextVariants.push({
      code,
      questionOrder: shuffledQs.map(q => q.id),
      mcqOptionOrders,
      createdAt: new Date().toISOString(),
    });
  }

  // Giữ lại các mã đề cũ không bị ghi đè
  const newCodesSet = new Set(nextVariants.map(v => v.code));
  return [...existing.filter(v => !newCodesSet.has(v.code)), ...nextVariants].sort((a, b) =>
    a.code.localeCompare(b.code)
  );
}

export function buildVariantQuizForExport(quiz: Quiz, variant: PaperExamVariant): Quiz {
  const qMap = new Map<string, Question>();
  (quiz.questions || []).forEach(q => qMap.set(q.id, q));

  const orderedQuestions: Question[] = variant.questionOrder
    .map(id => qMap.get(id))
    .filter((q): q is Question => Boolean(q))
    .map(q => {
      if (q.type !== 'mcq' || !Array.isArray(q.options)) return q;
      const perm = variant.mcqOptionOrders[q.id];
      if (!perm || perm.length !== q.options.length) return q;
      return {
        ...q,
        options: perm.map(idx => q.options![idx]),
      };
    });

  return {
    ...quiz,
    title: `${quiz.title} - Mã đề ${variant.code}`,
    questions: orderedQuestions,
    questionCount: orderedQuestions.length,
  };
}

const normalizeShortText = (val: any): string =>
  String(val ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/,/g, '.');

const stripOptionPrefix = (val?: string): string =>
  String(val ?? '')
    .trim()
    .replace(/^(?:\*?[A-D][.)/:]\s+|\*?[a-d][.)/:]\s+)/, '')
    .trim();

export function gradeOMRAgainstQuiz(
  quiz: Quiz,
  scan: {
    examCode: string;
    part1Answers: (string | null)[];
    part2Answers: (('True' | 'False' | 'MULTI' | null)[])[];
    part3Answers: string[];
    part3Ambiguous?: boolean[];
  }
): PaperGradeSummary {
  const allQuestions = quiz.questions || [];
  const qMap = new Map<string, Question>();
  allQuestions.forEach(q => qMap.set(q.id, q));

  const cleanCode = (scan.examCode || '').replace(/\?/g, '').trim();
  const variant =
    cleanCode && quiz.paperVariants
      ? quiz.paperVariants.find(
          v =>
            v.code === cleanCode ||
            v.code === cleanCode.padStart(3, '0') ||
            v.code === cleanCode.replace(/^0+/, '').padStart(3, '0')
        )
      : undefined;

  // Sắp xếp danh sách câu theo đúng thứ tự Phần I (MCQ) -> Phần II (Đúng/Sai) -> Phần III (Trả lời ngắn)
  let orderedQuestions: Question[] = [];
  if (variant) {
    orderedQuestions = variant.questionOrder
      .map(id => qMap.get(id))
      .filter((q): q is Question => Boolean(q));
  } else {
    orderedQuestions = [
      ...allQuestions.filter(q => q.type === 'mcq'),
      ...allQuestions.filter(q => q.type === 'group-tf'),
      ...allQuestions.filter(q => q.type === 'short'),
    ];
  }

  const mcqList = orderedQuestions.filter(q => q.type === 'mcq');
  const tfList = orderedQuestions.filter(q => q.type === 'group-tf');
  const shortList = orderedQuestions.filter(q => q.type === 'short');

  const userAnswers: Record<string, any> = {};
  const details: GradedQuestionDetail[] = [];
  let totalScore = 0;
  let maxScore = 0;
  let correctCount = 0;

  // Chấm Phần I
  mcqList.forEach((q, idx) => {
    const maxPts = parseFloat(String(q.points || 0.25));
    maxScore += maxPts;
    const rawLetter = idx < scan.part1Answers.length ? scan.part1Answers[idx] : null;
    const isAmbiguous = rawLetter === 'MULTI';

    let studentOptValue = '';
    if (rawLetter && !isAmbiguous && Array.isArray(q.options)) {
      const letterIdx = rawLetter.charCodeAt(0) - 65; // 0..3
      const perm = variant?.mcqOptionOrders?.[q.id];
      const origOptIdx = perm && perm[letterIdx] !== undefined ? perm[letterIdx] : letterIdx;
      studentOptValue = q.options[origOptIdx] ?? '';
      if (studentOptValue) userAnswers[q.id] = studentOptValue;
    }

    const isCorrect =
      Boolean(studentOptValue) &&
      Boolean(q.correctAnswer) &&
      (studentOptValue.trim() === q.correctAnswer!.trim() ||
        stripOptionPrefix(studentOptValue) === stripOptionPrefix(q.correctAnswer));

    const earned = isCorrect ? maxPts : 0;
    totalScore += earned;
    if (isCorrect) correctCount++;

    // Tìm chữ cái đáp án đúng theo mã đề
    let correctLetter = q.correctAnswer || '';
    if (Array.isArray(q.options) && q.correctAnswer) {
      const perm = variant?.mcqOptionOrders?.[q.id];
      const displayedOpts = perm ? perm.map(i => q.options![i]) : q.options;
      const foundIdx = displayedOpts.findIndex(
        opt =>
          opt.trim() === q.correctAnswer!.trim() ||
          stripOptionPrefix(opt) === stripOptionPrefix(q.correctAnswer)
      );
      if (foundIdx !== -1) correctLetter = String.fromCharCode(65 + foundIdx);
    }

    details.push({
      questionId: q.id,
      paperSection: 'mcq',
      paperNumber: idx + 1,
      studentAnswer: studentOptValue,
      paperDisplayAnswer: rawLetter === 'MULTI' ? 'Tô >= 2 ô' : rawLetter || 'Trống',
      correctDisplayAnswer: correctLetter,
      pointsEarned: earned,
      maxPoints: maxPts,
      isCorrect,
      isAmbiguous,
    });
  });

  // Chấm Phần II (Đúng/Sai - chuẩn 0.1 / 0.25 / 0.5 / 1.0)
  tfList.forEach((q, idx) => {
    const maxPts = parseFloat(String(q.points || 1));
    maxScore += maxPts;
    const rawSub = idx < scan.part2Answers.length ? scan.part2Answers[idx] : [null, null, null, null];
    const subQs = q.subQuestions || [];

    const ansObj: Record<number, string> = {};
    let subOk = 0;
    let hasAmbig = false;
    const dispParts: string[] = [];
    const corrParts: string[] = [];

    subQs.forEach((sq, si) => {
      const picked = rawSub[si] ?? null;
      if (picked === 'MULTI') {
        hasAmbig = true;
        dispParts.push('?');
      } else if (picked === 'True' || picked === 'False') {
        ansObj[si] = picked;
        dispParts.push(picked === 'True' ? 'Đ' : 'S');
        if (picked === sq.correctAnswer) subOk++;
      } else {
        dispParts.push('—');
      }
      corrParts.push(sq.correctAnswer === 'True' ? 'Đ' : 'S');
    });

    if (Object.keys(ansObj).length > 0) userAnswers[q.id] = ansObj;

    let ratio = 0;
    if (subQs.length === 4) {
      if (subOk === 4) ratio = 1;
      else if (subOk === 3) ratio = 0.5;
      else if (subOk === 2) ratio = 0.25;
      else if (subOk === 1) ratio = 0.1;
    } else if (subQs.length > 0) {
      ratio = subOk / subQs.length;
    }

    const earned = Number((maxPts * ratio).toFixed(3));
    totalScore += earned;
    const isFull = subQs.length > 0 && subOk === subQs.length;
    if (isFull) correctCount++;

    details.push({
      questionId: q.id,
      paperSection: 'group-tf',
      paperNumber: idx + 1,
      studentAnswer: ansObj,
      paperDisplayAnswer: dispParts.join('-'),
      correctDisplayAnswer: corrParts.join('-'),
      pointsEarned: earned,
      maxPoints: maxPts,
      isCorrect: isFull,
      isPartial: !isFull && earned > 0,
      isAmbiguous: hasAmbig,
    });
  });

  // Chấm Phần III (Trả lời ngắn)
  shortList.forEach((q, idx) => {
    const maxPts = parseFloat(String(q.points || 0.5));
    maxScore += maxPts;
    const rawStr = idx < scan.part3Answers.length ? scan.part3Answers[idx] : '';
    const isAmbiguous = Boolean(scan.part3Ambiguous?.[idx]);
    if (rawStr) userAnswers[q.id] = rawStr;

    const nAns = normalizeShortText(rawStr);
    const nCorr = normalizeShortText(q.correctAnswer);
    let isCorrect = false;

    if (nAns && nCorr) {
      if (nAns === nCorr) isCorrect = true;
      else {
        const numA = parseFloat(nAns);
        const numC = parseFloat(nCorr);
        if (!isNaN(numA) && !isNaN(numC) && Math.abs(numA - numC) < 0.0001) {
          isCorrect = true;
        }
      }
    }

    const earned = isCorrect ? maxPts : 0;
    totalScore += earned;
    if (isCorrect) correctCount++;

    details.push({
      questionId: q.id,
      paperSection: 'short',
      paperNumber: idx + 1,
      studentAnswer: rawStr,
      paperDisplayAnswer: rawStr || 'Trống',
      correctDisplayAnswer: q.correctAnswer || '—',
      pointsEarned: earned,
      maxPoints: maxPts,
      isCorrect,
      isAmbiguous,
    });
  });

  return {
    score: Number(totalScore.toFixed(2)),
    maxScore: Number(maxScore.toFixed(2)),
    correctCount,
    totalQuestions: orderedQuestions.length,
    userAnswers,
    questionOrder: orderedQuestions.map(q => q.id),
    details,
  };
}

export function buildPaperResultRecord(
  quiz: Quiz,
  student: User,
  graded: PaperGradeSummary
): Result {
  const bonusPoint = graded.score >= 8 ? 1 : 0;
  return {
    id: crypto.randomUUID ? crypto.randomUUID() : `omr_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    quizId: quiz.id,
    quizTitle: quiz.title,
    quizCategory: quiz.category,
    quizType: quiz.type,
    studentId: student.id,
    studentName: student.fullName,
    studentCode: student.studentCode || 'N/A',
    grade: student.grade,
    classId: student.classId,
    className: student.className,
    academicYear: student.academicYear,
    score: graded.score,
    totalQuestions: graded.totalQuestions,
    submittedAt: new Date().toISOString(),
    durationSeconds: (quiz.durationMinutes || 45) * 60,
    bonusPoint,
    pointsAwarded: graded.score,
    userAnswers: graded.userAnswers,
    violationCount: 0,
    questionOrder: graded.questionOrder,
  };
}
