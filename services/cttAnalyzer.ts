import { Question, QuestionLevel, Quiz, Result } from '../types';

export type CTTAttemptMode = 'first' | 'best' | 'all';
export type CTTGroupRatio = 0.27 | 0.33;

export type CTTDifficultyVerdict = 'too_easy' | 'optimal' | 'too_hard';
export type CTTDiscriminationVerdict = 'good' | 'fair' | 'poor' | 'error';
export type CTTOverallVerdict = 'standard' | 'easy_good' | 'hard_good' | 'revise_distractor' | 'faulty' | 'insufficient';

export interface CTTDistractorStat {
  label: string; // A, B, C, D
  text: string;
  isCorrect: boolean;
  totalCount: number;
  totalPct: number;
  highPct: number;
  lowPct: number;
}

export interface CTTSubQuestionStat {
  index: number;
  label: string; // a, b, c, d
  text: string;
  correctAnswer: 'True' | 'False';
  level?: QuestionLevel;
  p: number;
  d: number;
  pHigh: number;
  pLow: number;
  correctCount: number;
}

export interface CTTQuestionAnalysis {
  questionIndex: number; // 1-based index in quiz
  question: Question;
  sampleSize: number;
  correctCount: number; // For group-tf: count of full-mark answers; for mcq/short: exact correct count
  p: number; // 0..1
  d: number; // -1..1
  pHigh: number;
  pLow: number;
  difficultyVerdict: CTTDifficultyVerdict;
  discriminationVerdict: CTTDiscriminationVerdict;
  overallVerdict: CTTOverallVerdict;
  suggestedLevel?: QuestionLevel;
  levelMismatchNote?: string;
  distractors?: CTTDistractorStat[];
  blankRate: number;
  subStats?: CTTSubQuestionStat[];
}

export interface CTTQuizReport {
  quiz: Quiz;
  totalRawSubmissions: number;
  analyzedSubmissions: number;
  groupSize: number;
  avgScore: number;
  minScore: number;
  maxScore: number;
  meanDifficulty: number;
  meanDiscrimination: number;
  items: CTTQuestionAnalysis[];
  summaryCounts: {
    standard: number;
    tooEasy: number;
    tooHard: number;
    revise: number;
    faulty: number;
  };
}

const stripOptionPrefix = (val?: string): string => {
  if (!val) return '';
  return String(val)
    .trim()
    .replace(/^(?:\*?[A-D][.)/:]\s+|\*?[a-d][.)/:]\s+)/, '')
    .trim();
};

const normalizeShortText = (val: any): string =>
  String(val ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/,/g, '.');

const isMcqAnswerMatch = (ans: any, target?: string): boolean => {
  if (ans === undefined || ans === null || !target) return false;
  const rawAns = String(ans).trim();
  const rawTarget = String(target).trim();
  if (!rawAns) return false;
  if (rawAns === rawTarget) return true;
  return stripOptionPrefix(rawAns) === stripOptionPrefix(rawTarget);
};

const isShortAnswerMatch = (ans: any, target?: string): boolean => {
  const nAns = normalizeShortText(ans);
  const nCorrect = normalizeShortText(target);
  if (!nAns || !nCorrect) return false;
  if (nAns === nCorrect) return true;
  const numAns = parseFloat(nAns);
  const numCorrect = parseFloat(nCorrect);
  return !isNaN(numAns) && !isNaN(numCorrect) && Math.abs(numAns - numCorrect) < 0.0001;
};

export const filterResultsForCTT = (
  results: Result[],
  attemptMode: CTTAttemptMode = 'first',
  classId: string = 'all'
): Result[] => {
  const byClass = classId === 'all'
    ? results
    : results.filter(r => r.classId === classId);

  if (attemptMode === 'all') {
    return byClass;
  }

  const grouped = new Map<string, Result[]>();
  for (const r of byClass) {
    const code = r.studentCode && r.studentCode !== 'N/A' ? r.studentCode.trim().toUpperCase() : '';
    const key = code || r.studentId || r.id;
    const list = grouped.get(key) || [];
    list.push(r);
    grouped.set(key, list);
  }

  const picked: Result[] = [];
  grouped.forEach((attempts) => {
    const sorted = [...attempts].sort((a, b) => {
      if (attemptMode === 'first') {
        return new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime();
      }
      // 'best'
      if (b.score !== a.score) return b.score - a.score;
      return new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime();
    });
    if (sorted[0]) picked.push(sorted[0]);
  });

  return picked;
};

export const classifyDifficulty = (p: number): CTTDifficultyVerdict => {
  if (p > 0.75) return 'too_easy';
  if (p < 0.25) return 'too_hard';
  return 'optimal';
};

export const classifyDiscrimination = (d: number): CTTDiscriminationVerdict => {
  if (d < 0) return 'error';
  if (d < 0.2) return 'poor';
  if (d < 0.3) return 'fair';
  return 'good';
};

export const suggestEmpiricalLevel = (p: number): QuestionLevel => {
  if (p >= 0.75) return 'B';
  if (p >= 0.5) return 'H';
  if (p >= 0.25) return 'VD';
  return 'VDC';
};

export const analyzeQuizCTT = (
  quiz: Quiz,
  rawResults: Result[],
  options: {
    attemptMode?: CTTAttemptMode;
    groupRatio?: CTTGroupRatio;
    classId?: string;
  } = {}
): CTTQuizReport => {
  const attemptMode = options.attemptMode ?? 'first';
  const groupRatio = options.groupRatio ?? 0.27;
  const classId = options.classId ?? 'all';

  const filteredByClass = classId === 'all' ? rawResults : rawResults.filter(r => r.classId === classId);
  const analyzed = filterResultsForCTT(rawResults, attemptMode, classId);
  const N = analyzed.length;

  // Sắp xếp theo tổng điểm giảm dần để tách Nhóm Cao / Nhóm Thấp theo chuẩn Kelley
  const ranked = [...analyzed].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (a.durationSeconds || 0) - (b.durationSeconds || 0);
  });

  const groupSize = N >= 4 ? Math.min(Math.floor(N / 2), Math.max(1, Math.round(N * groupRatio))) : (N >= 2 ? 1 : 0);
  const highGroup = groupSize > 0 ? ranked.slice(0, groupSize) : [];
  const lowGroup = groupSize > 0 ? ranked.slice(N - groupSize) : [];
  const highIds = new Set(highGroup.map(r => r.id));
  const lowIds = new Set(lowGroup.map(r => r.id));

  const scores = analyzed.map(r => Number(r.score || 0));
  const avgScore = N > 0 ? scores.reduce((s, v) => s + v, 0) / N : 0;
  const minScore = N > 0 ? Math.min(...scores) : 0;
  const maxScore = N > 0 ? Math.max(...scores) : 0;

  const items: CTTQuestionAnalysis[] = (quiz.questions || []).map((q, idx) => {
    let sumScoreRatio = 0;
    let highSum = 0;
    let lowSum = 0;
    let exactCorrectCount = 0;
    let blankCount = 0;

    // Theo dõi phân bố lựa chọn A, B, C, D cho câu MCQ
    const mcqOpts = q.type === 'mcq' && Array.isArray(q.options) ? q.options : [];
    const optTotalCounts = mcqOpts.map(() => 0);
    const optHighCounts = mcqOpts.map(() => 0);
    const optLowCounts = mcqOpts.map(() => 0);

    // Theo dõi từng ý a, b, c, d cho câu Đúng/Sai
    const subQs = q.type === 'group-tf' && Array.isArray(q.subQuestions) ? q.subQuestions : [];
    const subTotalCorrect = subQs.map(() => 0);
    const subHighCorrect = subQs.map(() => 0);
    const subLowCorrect = subQs.map(() => 0);

    for (const r of analyzed) {
      const ans = r.userAnswers ? r.userAnswers[q.id] : undefined;
      const isHigh = highIds.has(r.id);
      const isLow = lowIds.has(r.id);
      let itemRatio = 0;

      if (q.type === 'mcq') {
        const rawAns = ans !== undefined && ans !== null ? String(ans).trim() : '';
        if (!rawAns) {
          blankCount++;
        } else {
          const matchedOptIdx = mcqOpts.findIndex(opt => isMcqAnswerMatch(rawAns, opt));
          if (matchedOptIdx !== -1) {
            optTotalCounts[matchedOptIdx]++;
            if (isHigh) optHighCounts[matchedOptIdx]++;
            if (isLow) optLowCounts[matchedOptIdx]++;
          }
          if (isMcqAnswerMatch(rawAns, q.correctAnswer)) {
            itemRatio = 1;
            exactCorrectCount++;
          }
        }
      } else if (q.type === 'short') {
        const rawAns = ans !== undefined && ans !== null ? String(ans).trim() : '';
        if (!rawAns) {
          blankCount++;
        } else if (isShortAnswerMatch(rawAns, q.correctAnswer)) {
          itemRatio = 1;
          exactCorrectCount++;
        }
      } else if (q.type === 'group-tf') {
        const hasAnySub = ans && typeof ans === 'object' && Object.values(ans).some(v => v === 'True' || v === 'False');
        if (!hasAnySub) blankCount++;

        let subOk = 0;
        subQs.forEach((sq, si) => {
          if (ans?.[si] === sq.correctAnswer) {
            subOk++;
            subTotalCorrect[si]++;
            if (isHigh) subHighCorrect[si]++;
            if (isLow) subLowCorrect[si]++;
          }
        });

        // Tỉ lệ điểm chuẩn GDPT 2025 cho câu 4 ý: 1 ý=0.1, 2 ý=0.25, 3 ý=0.5, 4 ý=1.0
        if (subQs.length === 4) {
          if (subOk === 4) {
            itemRatio = 1;
            exactCorrectCount++;
          } else if (subOk === 3) itemRatio = 0.5;
          else if (subOk === 2) itemRatio = 0.25;
          else if (subOk === 1) itemRatio = 0.1;
        } else if (subQs.length > 0) {
          itemRatio = subOk / subQs.length;
          if (subOk === subQs.length) exactCorrectCount++;
        }
      }

      sumScoreRatio += itemRatio;
      if (isHigh) highSum += itemRatio;
      if (isLow) lowSum += itemRatio;
    }

    const p = N > 0 ? Number((sumScoreRatio / N).toFixed(3)) : 0;
    const pHigh = groupSize > 0 ? Number((highSum / groupSize).toFixed(3)) : 0;
    const pLow = groupSize > 0 ? Number((lowSum / groupSize).toFixed(3)) : 0;
    const d = groupSize > 0 ? Number((pHigh - pLow).toFixed(3)) : 0;
    const blankRate = N > 0 ? Number((blankCount / N).toFixed(3)) : 0;

    const difficultyVerdict = classifyDifficulty(p);
    const discriminationVerdict = classifyDiscrimination(d);

    let overallVerdict: CTTOverallVerdict = 'standard';
    if (N < 4) {
      overallVerdict = 'insufficient';
    } else if (d < 0) {
      overallVerdict = 'faulty';
    } else if (d < 0.2) {
      overallVerdict = 'revise_distractor';
    } else if (difficultyVerdict === 'too_easy') {
      overallVerdict = 'easy_good';
    } else if (difficultyVerdict === 'too_hard') {
      overallVerdict = 'hard_good';
    } else {
      overallVerdict = 'standard';
    }

    const suggestedLevel = N >= 4 ? suggestEmpiricalLevel(p) : undefined;
    let levelMismatchNote: string | undefined;
    if (N >= 4 && q.level && suggestedLevel) {
      const rank: Record<QuestionLevel, number> = { B: 1, H: 2, VD: 3, VDC: 4 };
      const diff = Math.abs(rank[q.level] - rank[suggestedLevel]);
      if (diff >= 2) {
        levelMismatchNote = `Gắn [${q.level}] nhưng thực tế p=${p.toFixed(2)} tương ứng [${suggestedLevel}]`;
      }
    }

    const distractors: CTTDistractorStat[] | undefined = q.type === 'mcq' && mcqOpts.length > 0
      ? mcqOpts.map((opt, oi) => ({
          label: String.fromCharCode(65 + oi),
          text: opt,
          isCorrect: isMcqAnswerMatch(opt, q.correctAnswer),
          totalCount: optTotalCounts[oi],
          totalPct: N > 0 ? Number(((optTotalCounts[oi] / N) * 100).toFixed(1)) : 0,
          highPct: groupSize > 0 ? Number(((optHighCounts[oi] / groupSize) * 100).toFixed(1)) : 0,
          lowPct: groupSize > 0 ? Number(((optLowCounts[oi] / groupSize) * 100).toFixed(1)) : 0,
        }))
      : undefined;

    const subStats: CTTSubQuestionStat[] | undefined = q.type === 'group-tf' && subQs.length > 0
      ? subQs.map((sq, si) => {
          const sp = N > 0 ? Number((subTotalCorrect[si] / N).toFixed(3)) : 0;
          const spHigh = groupSize > 0 ? Number((subHighCorrect[si] / groupSize).toFixed(3)) : 0;
          const spLow = groupSize > 0 ? Number((subLowCorrect[si] / groupSize).toFixed(3)) : 0;
          return {
            index: si,
            label: String.fromCharCode(97 + si),
            text: sq.text,
            correctAnswer: sq.correctAnswer,
            level: sq.level,
            p: sp,
            d: groupSize > 0 ? Number((spHigh - spLow).toFixed(3)) : 0,
            pHigh: spHigh,
            pLow: spLow,
            correctCount: subTotalCorrect[si],
          };
        })
      : undefined;

    return {
      questionIndex: idx + 1,
      question: q,
      sampleSize: N,
      correctCount: exactCorrectCount,
      p,
      d,
      pHigh,
      pLow,
      difficultyVerdict,
      discriminationVerdict,
      overallVerdict,
      suggestedLevel,
      levelMismatchNote,
      distractors,
      blankRate,
      subStats,
    };
  });

  const meanDifficulty = items.length > 0
    ? Number((items.reduce((s, it) => s + it.p, 0) / items.length).toFixed(3))
    : 0;
  const meanDiscrimination = items.length > 0
    ? Number((items.reduce((s, it) => s + it.d, 0) / items.length).toFixed(3))
    : 0;

  const summaryCounts = {
    standard: items.filter(i => i.overallVerdict === 'standard').length,
    tooEasy: items.filter(i => i.difficultyVerdict === 'too_easy' && i.d >= 0.2).length,
    tooHard: items.filter(i => i.difficultyVerdict === 'too_hard' && i.d >= 0.2).length,
    revise: items.filter(i => i.overallVerdict === 'revise_distractor').length,
    faulty: items.filter(i => i.overallVerdict === 'faulty').length,
  };

  return {
    quiz,
    totalRawSubmissions: filteredByClass.length,
    analyzedSubmissions: N,
    groupSize,
    avgScore: Number(avgScore.toFixed(2)),
    minScore: Number(minScore.toFixed(2)),
    maxScore: Number(maxScore.toFixed(2)),
    meanDifficulty,
    meanDiscrimination,
    items,
    summaryCounts,
  };
};
