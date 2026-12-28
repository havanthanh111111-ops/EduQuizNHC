import React, { useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  CartesianGrid,
  Cell,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowLeft,
  BarChart2,
  BookmarkCheck,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Filter,
  Flame,
  HelpCircle,
  Loader2,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Users,
  XCircle,
} from 'lucide-react';
import { ClassRoom, Grade, Question, QuestionLevel, Quiz, Result } from '../../types';
import {
  analyzeQuizCTT,
  CTTAttemptMode,
  CTTGroupRatio,
  CTTOverallVerdict,
  CTTQuestionAnalysis,
} from '../../services/cttAnalyzer';
import {
  getCurrentAcademicYear,
  getQuizById,
  getQuizSubmissionCounts,
  getResults,
  syncQuizCTTStatsToBank,
  updateQuiz,
} from '../../services/storage';
import LatexText from '../LatexText';

interface CTTAnalysisBoardProps {
  quizzes: Quiz[];
  classes?: ClassRoom[];
  initialQuizId?: string | null;
  onEditQuiz: (quiz: Quiz) => void;
  onQuizUpdated?: (quiz: Quiz) => void;
  onClose?: () => void;
}

type VerdictFilter =
  | 'all'
  | 'standard'
  | 'too_easy'
  | 'too_hard'
  | 'revise_distractor'
  | 'faulty'
  | 'level_mismatch';

const LEVEL_LABELS: Record<QuestionLevel, string> = {
  B: 'Biết',
  H: 'Hiểu',
  VD: 'Vận dụng',
  VDC: 'Vận dụng cao',
};

const TYPE_LABELS: Record<string, string> = {
  mcq: 'P.I (MCQ)',
  'group-tf': 'P.II (Đ/S)',
  short: 'P.III (TLN)',
};

const getVerdictMeta = (verdict: CTTOverallVerdict) => {
  switch (verdict) {
    case 'standard':
      return {
        label: 'Đạt chuẩn CTT',
        short: 'Đạt chuẩn',
        textClass: 'text-emerald-700',
        bgClass: 'bg-emerald-50 border-emerald-200',
        dotColor: '#059669',
        Icon: CheckCircle2,
      };
    case 'easy_good':
      return {
        label: 'Quá dễ (p > 0.75)',
        short: 'Quá dễ',
        textClass: 'text-sky-700',
        bgClass: 'bg-sky-50 border-sky-200',
        dotColor: '#0284c7',
        Icon: TrendingUp,
      };
    case 'hard_good':
      return {
        label: 'Quá khó (p < 0.25)',
        short: 'Quá khó',
        textClass: 'text-indigo-700',
        bgClass: 'bg-indigo-50 border-indigo-200',
        dotColor: '#4f46e5',
        Icon: TrendingDown,
      };
    case 'revise_distractor':
      return {
        label: 'Cần sửa nhiễu (D < 0.2)',
        short: 'Sửa nhiễu',
        textClass: 'text-amber-700',
        bgClass: 'bg-amber-50 border-amber-200',
        dotColor: '#d97706',
        Icon: AlertTriangle,
      };
    case 'faulty':
      return {
        label: 'Nghi lỗi (D < 0)',
        short: 'Lỗi (D < 0)',
        textClass: 'text-rose-700',
        bgClass: 'bg-rose-50 border-rose-200',
        dotColor: '#e11d48',
        Icon: XCircle,
      };
    default:
      return {
        label: 'Ít mẫu (< 4 bài)',
        short: 'Ít mẫu',
        textClass: 'text-slate-600',
        bgClass: 'bg-slate-100 border-slate-200',
        dotColor: '#64748b',
        Icon: HelpCircle,
      };
  }
};

const stripLatexShort = (text: string, maxLen = 120): string => {
  if (!text) return '';
  const cleaned = text.replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) + '...' : cleaned;
};

export default function CTTAnalysisBoard({
  quizzes,
  classes = [],
  initialQuizId = null,
  onEditQuiz,
  onQuizUpdated,
  onClose,
}: CTTAnalysisBoardProps) {
  const currentAcademicYear = useMemo(() => getCurrentAcademicYear(), []);

  // Quiz picker filters
  const [gradeFilter, setGradeFilter] = useState<Grade | 'all'>('all');
  const [yearFilter, setYearFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [onlyWithSubmissions, setOnlyWithSubmissions] = useState<boolean>(true);
  const [submissionCounts, setSubmissionCounts] = useState<Record<string, number>>({});
  const [isCountingSubmissions, setIsCountingSubmissions] = useState<boolean>(false);

  // Selected quiz & payload
  const [selectedQuizId, setSelectedQuizId] = useState<string>(initialQuizId || '');
  const [fullQuiz, setFullQuiz] = useState<Quiz | null>(null);
  const [rawResults, setRawResults] = useState<Result[]>([]);
  const [isLoadingData, setIsLoadingData] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string>('');

  // CTT settings
  const [attemptMode, setAttemptMode] = useState<CTTAttemptMode>('first');
  const [groupRatio, setGroupRatio] = useState<CTTGroupRatio>(0.27);
  const [classFilter, setClassFilter] = useState<string>('all');
  const [verdictFilter, setVerdictFilter] = useState<VerdictFilter>('all');
  const [questionSearch, setQuestionSearch] = useState<string>('');
  const [expandedQuestionIds, setExpandedQuestionIds] = useState<Record<string, boolean>>({});
  const [showChart, setShowChart] = useState<boolean>(true);
  const [showCriteriaGuide, setShowCriteriaGuide] = useState<boolean>(false);

  // Save/sync feedback
  const [isSavingStats, setIsSavingStats] = useState<boolean>(false);
  const [saveBanner, setSaveBanner] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Sync initialQuizId prop changes
  useEffect(() => {
    if (initialQuizId && initialQuizId !== selectedQuizId) {
      setSelectedQuizId(initialQuizId);
    }
  }, [initialQuizId]);

  const availableYears = useMemo(() => {
    const set = new Set<string>();
    quizzes.forEach(q => {
      if (q.academicYear) set.add(q.academicYear);
    });
    if (currentAcademicYear) set.add(currentAcademicYear);
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [quizzes, currentAcademicYear]);

  // Base filtered quizzes before submission-count filtering
  const baseFilteredQuizzes = useMemo(() => {
    const lower = searchTerm.trim().toLowerCase();
    return quizzes
      .filter(q => {
        const matchGrade = gradeFilter === 'all' || String(q.grade) === String(gradeFilter);
        const matchYear =
          yearFilter === 'all' ||
          q.academicYear === yearFilter ||
          (!q.academicYear && yearFilter === currentAcademicYear);
        const matchSearch =
          !lower ||
          q.title.toLowerCase().includes(lower) ||
          (q.category || '').toLowerCase().includes(lower);
        return matchGrade && matchYear && matchSearch;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [quizzes, gradeFilter, yearFilter, searchTerm, currentAcademicYear]);

  // Lazy HEAD-count submission totals for visible/filtered quizzes
  const quizIdsToCount = useMemo(
    () => baseFilteredQuizzes.slice(0, 80).map(q => q.id),
    [baseFilteredQuizzes]
  );

  useEffect(() => {
    let active = true;
    if (quizIdsToCount.length === 0) return;

    const missing = quizIdsToCount.filter(id => submissionCounts[id] === undefined);
    if (missing.length === 0) return;

    setIsCountingSubmissions(true);
    getQuizSubmissionCounts(missing)
      .then(counts => {
        if (!active) return;
        setSubmissionCounts(prev => ({ ...prev, ...counts }));
      })
      .finally(() => {
        if (active) setIsCountingSubmissions(false);
      });

    return () => {
      active = false;
    };
  }, [quizIdsToCount.join(',')]);

  const pickerQuizzes = useMemo(() => {
    const list = onlyWithSubmissions
      ? baseFilteredQuizzes.filter(q => {
          const count = submissionCounts[q.id];
          // Giữ đề đang chọn hoặc đề chưa biết số lượng / có > 0 bài
          if (q.id === selectedQuizId) return true;
          return count === undefined ? true : count > 0;
        })
      : baseFilteredQuizzes;

    return [...list].sort((a, b) => {
      const ca = submissionCounts[a.id] ?? -1;
      const cb = submissionCounts[b.id] ?? -1;
      if (cb !== ca) return cb - ca;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [baseFilteredQuizzes, onlyWithSubmissions, submissionCounts, selectedQuizId]);

  const submittedQuizzesReady = useMemo(
    () => baseFilteredQuizzes.filter(q => (submissionCounts[q.id] || 0) > 0),
    [baseFilteredQuizzes, submissionCounts]
  );

  // Fetch full quiz + raw results ONLY when a specific quiz is chosen
  const loadSelectedQuizAnalysis = async (quizId: string, forceRefresh = false) => {
    if (!quizId) {
      setFullQuiz(null);
      setRawResults([]);
      return;
    }
    setIsLoadingData(true);
    setLoadError('');
    setSaveBanner(null);
    setExpandedQuestionIds({});
    setClassFilter('all');
    setVerdictFilter('all');

    try {
      const [quizDetail, resultsData] = await Promise.all([
        getQuizById(quizId, forceRefresh),
        getResults(quizId, 1000),
      ]);

      if (!quizDetail) {
        setLoadError('Không tìm thấy dữ liệu chi tiết của đề thi này.');
        setFullQuiz(null);
        setRawResults([]);
      } else {
        setFullQuiz(quizDetail);
        setRawResults(resultsData || []);
        setSubmissionCounts(prev => ({
          ...prev,
          [quizId]: (resultsData || []).length,
        }));
      }
    } catch (e: any) {
      setLoadError(e?.message || 'Có lỗi khi tải dữ liệu phân tích.');
    } finally {
      setIsLoadingData(false);
    }
  };

  useEffect(() => {
    if (selectedQuizId) {
      loadSelectedQuizAnalysis(selectedQuizId, false);
    } else {
      setFullQuiz(null);
      setRawResults([]);
    }
  }, [selectedQuizId]);

  // Extract distinct classes present in this quiz's submissions
  const submissionClasses = useMemo(() => {
    const map = new Map<string, string>();
    rawResults.forEach(r => {
      if (r.classId) {
        const clsObj = classes.find(c => c.id === r.classId);
        map.set(r.classId, r.className || clsObj?.name || r.classId);
      }
    });
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }));
  }, [rawResults, classes]);

  const report = useMemo(() => {
    if (!fullQuiz) return null;
    return analyzeQuizCTT(fullQuiz, rawResults, {
      attemptMode,
      groupRatio,
      classId: classFilter,
    });
  }, [fullQuiz, rawResults, attemptMode, groupRatio, classFilter]);

  const levelMismatchCount = useMemo(() => {
    if (!report) return 0;
    return report.items.filter(i => Boolean(i.levelMismatchNote)).length;
  }, [report]);

  const filteredItems = useMemo(() => {
    if (!report) return [];
    const lowerQ = questionSearch.trim().toLowerCase();
    return report.items.filter(item => {
      if (verdictFilter === 'standard' && item.overallVerdict !== 'standard') return false;
      if (verdictFilter === 'too_easy' && item.difficultyVerdict !== 'too_easy') return false;
      if (verdictFilter === 'too_hard' && item.difficultyVerdict !== 'too_hard') return false;
      if (verdictFilter === 'revise_distractor' && item.overallVerdict !== 'revise_distractor') return false;
      if (verdictFilter === 'faulty' && item.overallVerdict !== 'faulty') return false;
      if (verdictFilter === 'level_mismatch' && !item.levelMismatchNote) return false;

      if (lowerQ) {
        const hay = `${item.questionIndex} ${item.question.text || ''} ${item.question.context || ''}`.toLowerCase();
        if (!hay.includes(lowerQ)) return false;
      }
      return true;
    });
  }, [report, verdictFilter, questionSearch]);

  const chartData = useMemo(() => {
    if (!report) return [];
    return report.items.map(it => ({
      x: it.p,
      y: it.d,
      questionIndex: it.questionIndex,
      verdict: it.overallVerdict,
      level: it.question.level || '—',
      type: TYPE_LABELS[it.question.type] || it.question.type,
      color: getVerdictMeta(it.overallVerdict).dotColor,
    }));
  }, [report]);

  const toggleExpandRow = (qId: string) => {
    setExpandedQuestionIds(prev => ({
      ...prev,
      [qId]: !prev[qId],
    }));
  };

  // Apply empirical suggested level directly on local quiz state
  const handleApplySuggestedLevel = (questionId: string, newLevel: QuestionLevel) => {
    if (!fullQuiz) return;
    const updatedQuestions = fullQuiz.questions.map(q =>
      q.id === questionId ? { ...q, level: newLevel } : q
    );
    setFullQuiz({ ...fullQuiz, questions: updatedQuestions });
    setSaveBanner({
      type: 'success',
      message: `Đã cập nhật mức độ câu hỏi sang [${newLevel}] trong bản nháp. Nhấn "Lưu chỉ số vào Đề & Ngân hàng" để ghi xuống Cloud.`,
    });
  };

  // Save CTT metrics (+ any adjusted levels) onto the Quiz & sync to Bank Questions
  const handleSaveStatsToQuizAndBank = async () => {
    if (!fullQuiz || !report || report.analyzedSubmissions === 0) return;
    setIsSavingStats(true);
    setSaveBanner(null);

    try {
      const nowIso = new Date().toISOString();
      const itemMap = new Map<string, CTTQuestionAnalysis>();
      report.items.forEach(it => itemMap.set(it.question.id, it));

      const enrichedQuestions: Question[] = fullQuiz.questions.map(q => {
        const analysis = itemMap.get(q.id);
        if (!analysis) return q;
        return {
          ...q,
          cttStats: {
            p: analysis.p,
            d: analysis.d,
            sampleSize: analysis.sampleSize,
            updatedAt: nowIso,
            quizTitle: fullQuiz.title,
          },
        };
      });

      const updatedQuiz: Quiz = {
        ...fullQuiz,
        questions: enrichedQuestions,
      };

      await updateQuiz(updatedQuiz);
      const bankRes = await syncQuizCTTStatsToBank(updatedQuiz);

      setFullQuiz(updatedQuiz);
      onQuizUpdated?.(updatedQuiz);

      setSaveBanner({
        type: 'success',
        message: `Đã lưu chỉ số p, D cho ${enrichedQuestions.length} câu hỏi vào Đề thi và đồng bộ ${bankRes.updated + bankRes.added} câu sang Ngân hàng câu hỏi.`,
      });
    } catch (e: any) {
      setSaveBanner({
        type: 'error',
        message: e?.message || 'Không thể lưu chỉ số CTT. Vui lòng thử lại.',
      });
    } finally {
      setIsSavingStats(false);
    }
  };

  // Export 2-sheet Excel report
  const handleExportExcel = () => {
    if (!report) return;
    const wb = XLSX.utils.book_new();

    const summaryRows: any[][] = [
      [`BÁO CÁO PHÂN TÍCH ĐỀ THI THEO LÝ THUYẾT TRẮC NGHIỆM CỔ ĐIỂN (CTT)`],
      [`Đề thi:`, report.quiz.title, `Khối:`, report.quiz.grade],
      [
        `Số bài phân tích (N):`,
        report.analyzedSubmissions,
        `Nhóm Cao/Thấp:`,
        `${report.groupSize} bài/nhóm (${Math.round(groupRatio * 100)}%)`,
      ],
      [
        `Điểm trung bình:`,
        report.avgScore,
        `Độ khó TB (p):`,
        report.meanDifficulty,
        `Độ phân cách TB (D):`,
        report.meanDiscrimination,
      ],
      [],
      [
        'Câu',
        'Dạng câu hỏi',
        'Mức độ gán',
        'Gợi ý thực nghiệm',
        'N mẫu',
        'Đúng hoàn toàn',
        'Độ khó (p)',
        'Đánh giá p',
        'Nhóm cao (pCao)',
        'Nhóm thấp (pThấp)',
        'Độ phân cách (D)',
        'Đánh giá D',
        'Bỏ trống (%)',
        'Kết luận tổng hợp',
        'Nội dung câu hỏi',
      ],
    ];

    report.items.forEach(item => {
      const verdictMeta = getVerdictMeta(item.overallVerdict);
      const diffText =
        item.difficultyVerdict === 'too_easy'
          ? 'Quá dễ (p > 0.75)'
          : item.difficultyVerdict === 'too_hard'
          ? 'Quá khó (p < 0.25)'
          : 'Phù hợp (0.25 - 0.75)';
      const discText =
        item.discriminationVerdict === 'good'
          ? 'Tốt (D >= 0.3)'
          : item.discriminationVerdict === 'fair'
          ? 'Khá (0.2 <= D < 0.3)'
          : item.discriminationVerdict === 'poor'
          ? 'Kém (0 <= D < 0.2)'
          : 'Lỗi (D < 0)';

      summaryRows.push([
        `Câu ${item.questionIndex}`,
        TYPE_LABELS[item.question.type] || item.question.type,
        item.question.level || '',
        item.suggestedLevel || '',
        item.sampleSize,
        item.correctCount,
        item.p,
        diffText,
        item.pHigh,
        item.pLow,
        item.d,
        discText,
        Number((item.blankRate * 100).toFixed(1)),
        verdictMeta.label,
        stripLatexShort(item.question.text, 200),
      ]);
    });

    const ws1 = XLSX.utils.aoa_to_sheet(summaryRows);
    ws1['!cols'] = [
      { wch: 9 },
      { wch: 14 },
      { wch: 12 },
      { wch: 16 },
      { wch: 9 },
      { wch: 14 },
      { wch: 12 },
      { wch: 22 },
      { wch: 16 },
      { wch: 16 },
      { wch: 15 },
      { wch: 20 },
      { wch: 12 },
      { wch: 24 },
      { wch: 50 },
    ];
    XLSX.utils.book_append_sheet(wb, ws1, 'Tong_Hop_CTT');

    const detailRows: any[][] = [
      [
        'Câu',
        'Loại chi tiết',
        'Phương án / Ý',
        'Đáp án đúng',
        'Tỉ lệ chọn / Đúng (%)',
        'Nhóm cao (%)',
        'Nhóm thấp (%)',
        'Độ khó ý (p)',
        'Độ phân cách ý (D)',
        'Nội dung',
      ],
    ];

    report.items.forEach(item => {
      if (item.distractors && item.distractors.length > 0) {
        item.distractors.forEach(d => {
          detailRows.push([
            `Câu ${item.questionIndex}`,
            'Phương án nhiễu (MCQ)',
            d.label,
            d.isCorrect ? 'ĐÚNG' : '',
            d.totalPct,
            d.highPct,
            d.lowPct,
            '',
            '',
            stripLatexShort(d.text, 150),
          ]);
        });
      }
      if (item.subStats && item.subStats.length > 0) {
        item.subStats.forEach(sq => {
          detailRows.push([
            `Câu ${item.questionIndex}`,
            'Ý Đúng/Sai',
            `Ý ${sq.label}`,
            sq.correctAnswer === 'True' ? 'ĐÚNG' : 'SAI',
            Number((sq.p * 100).toFixed(1)),
            Number((sq.pHigh * 100).toFixed(1)),
            Number((sq.pLow * 100).toFixed(1)),
            sq.p,
            sq.d,
            stripLatexShort(sq.text, 150),
          ]);
        });
      }
    });

    const ws2 = XLSX.utils.aoa_to_sheet(detailRows);
    ws2['!cols'] = [
      { wch: 9 },
      { wch: 22 },
      { wch: 14 },
      { wch: 12 },
      { wch: 20 },
      { wch: 14 },
      { wch: 14 },
      { wch: 13 },
      { wch: 16 },
      { wch: 50 },
    ];
    XLSX.utils.book_append_sheet(wb, ws2, 'Chi_Tiet_Nhieu_Y');

    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([wbout], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeTitle = (report.quiz.title || 'De_Thi')
      .replace(/[^a-zA-Z0-9\u00C0-\u1EF9_-]+/g, '_')
      .slice(0, 40);
    link.href = url;
    link.setAttribute('download', `Phan_Tich_CTT_${safeTitle}.xlsx`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Header & Controls Panel */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            {onClose && (
              <button
                type="button"
                onClick={onClose}
                className="p-2 rounded-xl border border-slate-200 text-slate-600 hover:bg-slate-100 transition-colors shrink-0 mt-0.5"
                title="Quay lại"
              >
                <ArrowLeft size={16} />
              </button>
            )}
            <div>
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-lg font-extrabold text-slate-900 tracking-tight">
                  Phân tích Đề & Độ khó Câu hỏi (CTT)
                </h1>
                <button
                  type="button"
                  onClick={() => setShowCriteriaGuide(prev => !prev)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50 transition-colors"
                >
                  <HelpCircle size={13} className="text-blue-600" />
                  <span>{showCriteriaGuide ? 'Ẩn chuẩn CTT' : 'Chuẩn đánh giá p & D'}</span>
                </button>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Đánh giá định lượng độ khó (p), độ phân cách (D) giữa nhóm điểm cao/thấp và chất lượng phương án nhiễu trên các đề đã có học sinh thi.
              </p>
            </div>
          </div>

          {report && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => loadSelectedQuizAnalysis(report.quiz.id, true)}
                disabled={isLoadingData}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 text-xs font-semibold transition-colors disabled:opacity-50"
              >
                <RefreshCw size={14} className={isLoadingData ? 'animate-spin' : ''} />
                <span>Tải lại số liệu</span>
              </button>
              <button
                type="button"
                onClick={handleSaveStatsToQuizAndBank}
                disabled={isSavingStats || report.analyzedSubmissions === 0}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-600 hover:text-white text-xs font-semibold transition-colors disabled:opacity-40"
              >
                {isSavingStats ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                <span>Lưu chỉ số vào Đề & Ngân hàng</span>
              </button>
              <button
                type="button"
                onClick={handleExportExcel}
                disabled={report.analyzedSubmissions === 0}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors disabled:opacity-40"
              >
                <FileSpreadsheet size={14} />
                <span>Xuất Excel CTT</span>
              </button>
            </div>
          )}
        </div>

        {/* Collapsible CTT Criteria Reference */}
        {showCriteriaGuide && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700">
            <div className="space-y-1.5">
              <div className="font-bold text-slate-900">1. Độ khó (p = n / N)</div>
              <p className="text-slate-600 leading-relaxed">
                Tỉ lệ học sinh làm đúng (hoặc tỉ lệ điểm đạt được đối với câu Đúng/Sai) trên tổng số học sinh phân tích.
              </p>
              <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-[11px] font-medium tabular-nums">
                <span className="text-emerald-700">● Phù hợp: 0.25 ≤ p ≤ 0.75 (tối ưu 0.3 – 0.7)</span>
                <span className="text-sky-700">● Quá dễ: p &gt; 0.75</span>
                <span className="text-indigo-700">● Quá khó: p &lt; 0.25</span>
              </div>
            </div>
            <div className="space-y-1.5">
              <div className="font-bold text-slate-900">2. Độ phân cách (D = pCao − pThấp)</div>
              <p className="text-slate-600 leading-relaxed">
                Chênh lệch tỉ lệ làm đúng giữa nhóm 27% (hoặc 33%) điểm cao nhất và 27% điểm thấp nhất.
              </p>
              <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-[11px] font-medium tabular-nums">
                <span className="text-emerald-700">● Tốt: D ≥ 0.30</span>
                <span className="text-blue-700">● Chấp nhận: 0.20 ≤ D &lt; 0.30</span>
                <span className="text-amber-700">● Sửa nhiễu: 0 ≤ D &lt; 0.20</span>
                <span className="text-rose-700">● Lỗi ngược: D &lt; 0</span>
              </div>
            </div>
          </div>
        )}

        {/* Quiz Picker Bar */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 pt-2 border-t border-slate-100">
          <div className="md:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Niên khóa</label>
            <select
              value={yearFilter}
              onChange={e => setYearFilter(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500"
            >
              <option value="all">Tất cả năm học</option>
              {availableYears.map(y => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
          </div>
          <div className="md:col-span-2">
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Khối lớp</label>
            <select
              value={gradeFilter}
              onChange={e => setGradeFilter(e.target.value as Grade | 'all')}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500"
            >
              <option value="all">Tất cả khối</option>
              <option value="12">Khối 12</option>
              <option value="11">Khối 11</option>
              <option value="10">Khối 10</option>
            </select>
          </div>
          <div className="md:col-span-3">
            <label className="block text-[11px] font-semibold text-slate-500 mb-1">Tìm tên đề thi</label>
            <div className="flex items-center px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus-within:border-blue-500 focus-within:bg-white">
              <Search size={14} className="text-slate-400 mr-2 shrink-0" />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Nhập tên đề hoặc chương..."
                className="w-full bg-transparent text-xs font-medium text-slate-800 outline-none"
              />
            </div>
          </div>
          <div className="md:col-span-5">
            <div className="flex items-center justify-between mb-1">
              <label className="text-[11px] font-semibold text-slate-500">
                Chọn đề thi để phân tích {isCountingSubmissions && '(đang đếm bài nộp...)'}
              </label>
              <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={onlyWithSubmissions}
                  onChange={e => setOnlyWithSubmissions(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600"
                />
                <span>Chỉ đề có HS thi</span>
              </label>
            </div>
            <select
              value={selectedQuizId}
              onChange={e => setSelectedQuizId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-blue-200 bg-blue-50/40 text-xs font-bold text-slate-900 outline-none focus:border-blue-500"
            >
              <option value="">-- Chọn một đề thi ({pickerQuizzes.length} đề) --</option>
              {pickerQuizzes.map(q => {
                const cnt = submissionCounts[q.id];
                const cntLabel = cnt !== undefined ? `${cnt} bài nộp` : 'đang kiểm tra...';
                return (
                  <option key={q.id} value={q.id}>
                    [K{q.grade}] {q.title} ({cntLabel})
                  </option>
                );
              })}
            </select>
          </div>
        </div>
      </div>

      {/* Banner Notification */}
      {saveBanner && (
        <div
          className={`rounded-xl border px-4 py-3 text-xs font-medium flex items-center justify-between gap-3 ${
            saveBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {saveBanner.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <span>{saveBanner.message}</span>
          </div>
          <button
            type="button"
            onClick={() => setSaveBanner(null)}
            className="text-xs font-bold opacity-70 hover:opacity-100"
          >
            Đóng
          </button>
        </div>
      )}

      {/* Empty State: No quiz selected yet — show quick list of quizzes with submissions */}
      {!selectedQuizId && (
        <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Các đề thi đã có học sinh nộp bài
              </h2>
              <p className="text-xs text-slate-500">
                Chọn trực tiếp một đề bên dưới để tải bài làm và tính độ khó (p), độ phân cách (D).
              </p>
            </div>
            {isCountingSubmissions && (
              <span className="inline-flex items-center gap-1.5 text-xs text-blue-600 font-medium">
                <Loader2 size={14} className="animate-spin" />
                Đang kiểm tra số lượng bài nộp...
              </span>
            )}
          </div>

          {submittedQuizzesReady.length > 0 ? (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {submittedQuizzesReady.slice(0, 15).map(q => {
                const count = submissionCounts[q.id] || 0;
                const qLen = q.questionCount || (q.questions ? q.questions.length : 0);
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setSelectedQuizId(q.id)}
                    className="w-full text-left px-4 py-3 hover:bg-blue-50/50 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-500 tabular-nums">Khối {q.grade}</span>
                        <span className="text-slate-300">·</span>
                        <span className="text-sm font-bold text-slate-900 truncate">{q.title}</span>
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-2">
                        <span>{q.category || 'Chưa phân chương'}</span>
                        <span className="text-slate-300">·</span>
                        <span className="tabular-nums">{qLen} câu hỏi</span>
                        {q.academicYear && (
                          <>
                            <span className="text-slate-300">·</span>
                            <span>{q.academicYear}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-700 bg-blue-50 border border-blue-200 px-2.5 py-1 rounded-lg tabular-nums">
                        <Users size={13} />
                        {count} bài nộp
                      </span>
                      <span className="text-xs font-semibold text-slate-600 inline-flex items-center gap-1">
                        Phân tích <ChevronRight size={14} />
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            !isCountingSubmissions && (
              <div className="py-10 text-center text-xs text-slate-500 border border-dashed border-slate-200 rounded-xl">
                Chưa có đề thi nào khớp bộ lọc có bài nộp. Bạn có thể bỏ chọn "Chỉ đề có HS thi" để xem toàn bộ danh sách đề.
              </div>
            )
          )}
        </div>
      )}

      {/* Loading State */}
      {selectedQuizId && isLoadingData && (
        <div className="bg-white rounded-2xl border border-slate-200 py-16 text-center space-y-3">
          <Loader2 className="animate-spin text-blue-600 mx-auto" size={28} />
          <p className="text-xs font-semibold text-slate-600">
            Đang tải chi tiết đề thi và bài làm học sinh để tính toán CTT...
          </p>
        </div>
      )}

      {/* Error State */}
      {selectedQuizId && !isLoadingData && loadError && (
        <div className="bg-white rounded-2xl border border-rose-200 p-8 text-center space-y-2">
          <AlertTriangle className="text-rose-500 mx-auto" size={28} />
          <p className="text-sm font-bold text-slate-800">{loadError}</p>
        </div>
      )}

      {/* Loaded Report */}
      {report && !isLoadingData && !loadError && (
        <>
          {/* No Submissions Empty State */}
          {rawResults.length === 0 ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
              <Users className="mx-auto text-slate-300" size={36} />
              <h3 className="text-sm font-bold text-slate-800">
                Đề "{report.quiz.title}" chưa có bài nộp nào
              </h3>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Cần có bài làm của học sinh (tối thiểu 4 bài để chia nhóm Cao/Thấp) để tính chỉ số độ khó p và độ phân cách D.
              </p>
            </div>
          ) : (
            <>
              {/* Parameters Bar + KPI Summary Strip */}
              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70">
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-500">Lọc lượt thi:</span>
                      <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                        {[
                          { id: 'first', label: 'Lần đầu' },
                          { id: 'best', label: 'Điểm cao nhất' },
                          { id: 'all', label: 'Tất cả lượt' },
                        ].map(opt => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setAttemptMode(opt.id as CTTAttemptMode)}
                            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                              attemptMode === opt.id
                                ? 'bg-blue-600 text-white'
                                : 'text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-semibold text-slate-500">Nhóm Cao/Thấp:</span>
                      <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
                        {[
                          { val: 0.27, label: '27% (Kelley)' },
                          { val: 0.33, label: '33% (Nhóm nhỏ)' },
                        ].map(opt => (
                          <button
                            key={opt.val}
                            type="button"
                            onClick={() => setGroupRatio(opt.val as CTTGroupRatio)}
                            className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                              groupRatio === opt.val
                                ? 'bg-slate-800 text-white'
                                : 'text-slate-600 hover:bg-slate-100'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {submissionClasses.length > 0 && (
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs font-semibold text-slate-500">Lớp:</span>
                        <select
                          value={classFilter}
                          onChange={e => setClassFilter(e.target.value)}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-800 outline-none focus:border-blue-500"
                        >
                          <option value="all">Tất cả lớp ({rawResults.length} lượt)</option>
                          {submissionClasses.map(c => (
                            <option key={c.id} value={c.id}>Lớp {c.name}</option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowChart(prev => !prev)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors"
                    >
                      <BarChart2 size={14} className="text-blue-600" />
                      <span>{showChart ? 'Ẩn biểu đồ p-D' : 'Hiện biểu đồ p-D'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onEditQuiz(report.quiz)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-700 transition-colors"
                    >
                      <Edit3 size={13} />
                      <span>Mở sửa đề</span>
                    </button>
                  </div>
                </div>

                {/* Single-row 5-column KPI Summary Strip */}
                <div className="grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
                  <div className="p-4">
                    <div className="text-xs font-medium text-slate-500">Số bài phân tích (N)</div>
                    <div className="text-2xl font-extrabold text-slate-900 tabular-nums mt-1">
                      {report.analyzedSubmissions}
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                      Cao/Thấp: {report.groupSize} bài/nhóm · Tổng {report.totalRawSubmissions} lượt
                    </div>
                  </div>

                  <div className="p-4">
                    <div className="text-xs font-medium text-slate-500">Điểm trung bình</div>
                    <div className="text-2xl font-extrabold text-slate-900 tabular-nums mt-1">
                      {report.avgScore.toFixed(2)}
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                      Thấp nhất {report.minScore.toFixed(2)} · Cao nhất {report.maxScore.toFixed(2)}
                    </div>
                  </div>

                  <div className="p-4">
                    <div className="text-xs font-medium text-slate-500">Độ khó TB (p)</div>
                    <div className="text-2xl font-extrabold text-slate-900 tabular-nums mt-1">
                      {report.meanDifficulty.toFixed(2)}
                    </div>
                    <div className="text-[11px] mt-0.5 font-medium">
                      {report.meanDifficulty > 0.75 ? (
                        <span className="text-sky-700">Đề thiên về dễ (p &gt; 0.75)</span>
                      ) : report.meanDifficulty < 0.25 ? (
                        <span className="text-indigo-700">Đề thiên về khó (p &lt; 0.25)</span>
                      ) : (
                        <span className="text-emerald-700">Mức phù hợp (0.25 – 0.75)</span>
                      )}
                    </div>
                  </div>

                  <div className="p-4">
                    <div className="text-xs font-medium text-slate-500">Độ phân cách TB (D)</div>
                    <div className="text-2xl font-extrabold text-slate-900 tabular-nums mt-1">
                      {report.meanDiscrimination.toFixed(2)}
                    </div>
                    <div className="text-[11px] mt-0.5 font-medium">
                      {report.meanDiscrimination >= 0.3 ? (
                        <span className="text-emerald-700">Phân hóa tốt (D ≥ 0.30)</span>
                      ) : report.meanDiscrimination >= 0.2 ? (
                        <span className="text-blue-700">Chấp nhận (0.20 – 0.29)</span>
                      ) : (
                        <span className="text-amber-700">Phân hóa yếu (D &lt; 0.20)</span>
                      )}
                    </div>
                  </div>

                  <div className="p-4 col-span-2 lg:col-span-1">
                    <div className="text-xs font-medium text-slate-500">Chất lượng {report.items.length} câu hỏi</div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-xs font-bold tabular-nums">
                      <span className="text-emerald-700">{report.summaryCounts.standard} đạt chuẩn</span>
                      <span className="text-amber-700">{report.summaryCounts.revise} sửa nhiễu</span>
                      <span className="text-rose-700">{report.summaryCounts.faulty} lỗi (D &lt; 0)</span>
                    </div>
                    <div className="text-[11px] text-slate-500 tabular-nums mt-0.5">
                      {report.summaryCounts.tooEasy} quá dễ · {report.summaryCounts.tooHard} quá khó
                    </div>
                  </div>
                </div>
              </div>

              {/* Small Sample Warning */}
              {report.analyzedSubmissions > 0 && report.analyzedSubmissions < 10 && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800 flex items-center gap-2">
                  <AlertTriangle size={15} className="shrink-0" />
                  <span>
                    Cỡ mẫu hiện tại là <strong className="tabular-nums">{report.analyzedSubmissions}</strong> bài (nhóm Cao/Thấp chỉ có <strong className="tabular-nums">{report.groupSize}</strong> bài/nhóm). Kết quả phân cách D sẽ ổn định nhất khi đề có từ 15–20 bài nộp trở lên.
                  </span>
                </div>
              )}

              {/* Scatter Chart: Difficulty p vs Discrimination D */}
              {showChart && report.items.length > 0 && (
                <div className="bg-white rounded-2xl border border-slate-200 p-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Ma trận Phân bố Câu hỏi: Độ khó (p) và Độ phân cách (D)
                      </h3>
                      <p className="text-xs text-slate-500">
                        Vùng xanh lá là vùng câu hỏi chuẩn (0.25 ≤ p ≤ 0.75 và D ≥ 0.20). Các chấm nằm dưới đường D = 0 là câu có vấn đề cần kiểm tra ngay.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] font-medium text-slate-600 shrink-0">
                      <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-emerald-600 inline-block" /> Đạt chuẩn</span>
                      <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-sky-600 inline-block" /> Quá dễ</span>
                      <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-indigo-600 inline-block" /> Quá khó</span>
                      <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-amber-600 inline-block" /> Sửa nhiễu</span>
                      <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-full bg-rose-600 inline-block" /> Lỗi (D &lt; 0)</span>
                    </div>
                  </div>

                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <ScatterChart margin={{ top: 10, right: 20, bottom: 20, left: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                        <XAxis
                          type="number"
                          dataKey="x"
                          name="Độ khó (p)"
                          domain={[0, 1]}
                          ticks={[0, 0.25, 0.5, 0.75, 1]}
                          tick={{ fontSize: 11, fill: '#64748b' }}
                          label={{ value: 'Độ khó (p)', position: 'insideBottom', offset: -10, fontSize: 11, fill: '#475569' }}
                        />
                        <YAxis
                          type="number"
                          dataKey="y"
                          name="Độ phân cách (D)"
                          domain={[-0.5, 1]}
                          ticks={[-0.5, -0.25, 0, 0.2, 0.3, 0.6, 1]}
                          tick={{ fontSize: 11, fill: '#64748b' }}
                          label={{ value: 'Độ phân cách (D)', angle: -90, position: 'insideLeft', fontSize: 11, fill: '#475569' }}
                        />
                        <ReferenceArea x1={0.25} x2={0.75} y1={0.2} y2={1} fill="#10b981" fillOpacity={0.07} />
                        <ReferenceLine x={0.25} stroke="#94a3b8" strokeDasharray="4 4" />
                        <ReferenceLine x={0.75} stroke="#94a3b8" strokeDasharray="4 4" />
                        <ReferenceLine y={0.2} stroke="#d97706" strokeDasharray="4 4" />
                        <ReferenceLine y={0.3} stroke="#059669" strokeDasharray="4 4" />
                        <ReferenceLine y={0} stroke="#e11d48" strokeWidth={1.5} />
                        <Tooltip
                          cursor={{ strokeDasharray: '3 3' }}
                          content={({ active, payload }) => {
                            if (!active || !payload || payload.length === 0) return null;
                            const pt = payload[0].payload;
                            const vm = getVerdictMeta(pt.verdict);
                            return (
                              <div className="bg-white border border-slate-200 rounded-xl p-2.5 shadow-lg text-xs space-y-1">
                                <div className="font-bold text-slate-900">
                                  Câu {pt.questionIndex} ({pt.type} · Mức {pt.level})
                                </div>
                                <div className="tabular-nums text-slate-700">
                                  Độ khó p = <strong>{Number(pt.x).toFixed(2)}</strong> · Phân cách D = <strong>{Number(pt.y).toFixed(2)}</strong>
                                </div>
                                <div className={`font-semibold ${vm.textClass}`}>{vm.label}</div>
                              </div>
                            );
                          }}
                        />
                        <Scatter name="Câu hỏi" data={chartData}>
                          {chartData.map((entry, idx) => (
                            <Cell key={`cell-${idx}`} fill={entry.color} />
                          ))}
                        </Scatter>
                      </ScatterChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              )}

              {/* Question Filter Tabs & Data Table */}
              <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {[
                      { id: 'all', label: `Tất cả (${report.items.length})` },
                      { id: 'standard', label: `Đạt chuẩn (${report.summaryCounts.standard})` },
                      { id: 'faulty', label: `Lỗi D < 0 (${report.summaryCounts.faulty})` },
                      { id: 'revise_distractor', label: `Sửa nhiễu (${report.summaryCounts.revise})` },
                      { id: 'too_easy', label: `Quá dễ (${report.items.filter(i => i.difficultyVerdict === 'too_easy').length})` },
                      { id: 'too_hard', label: `Quá khó (${report.items.filter(i => i.difficultyVerdict === 'too_hard').length})` },
                      ...(levelMismatchCount > 0
                        ? [{ id: 'level_mismatch', label: `Lệch mức độ (${levelMismatchCount})` }]
                        : []),
                    ].map(tab => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setVerdictFilter(tab.id as VerdictFilter)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                          verdictFilter === tab.id
                            ? 'bg-slate-900 text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  <div className="flex items-center px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 w-full lg:w-64">
                    <Search size={13} className="text-slate-400 mr-2 shrink-0" />
                    <input
                      type="text"
                      value={questionSearch}
                      onChange={e => setQuestionSearch(e.target.value)}
                      placeholder="Tìm theo số câu hoặc nội dung..."
                      className="w-full bg-transparent text-xs text-slate-800 outline-none"
                    />
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-500">
                        <th className="py-3 px-4 w-16">Câu</th>
                        <th className="py-3 px-4">Nội dung câu hỏi</th>
                        <th className="py-3 px-3 w-24">Dạng</th>
                        <th className="py-3 px-3 w-28">Mức độ</th>
                        <th className="py-3 px-3 w-24 text-right">Độ khó (p)</th>
                        <th className="py-3 px-3 w-28 text-right">Phân cách (D)</th>
                        <th className="py-3 px-3 w-28 text-right">pCao / pThấp</th>
                        <th className="py-3 px-3 w-44">Đánh giá CTT</th>
                        <th className="py-3 px-4 w-24 text-right">Chi tiết</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 text-xs">
                      {filteredItems.map(item => {
                        const vm = getVerdictMeta(item.overallVerdict);
                        const VerdictIcon = vm.Icon;
                        const isExpanded = Boolean(expandedQuestionIds[item.question.id]);

                        return (
                          <React.Fragment key={item.question.id}>
                            <tr
                              onClick={() => toggleExpandRow(item.question.id)}
                              className={`cursor-pointer transition-colors ${
                                isExpanded ? 'bg-blue-50/40' : 'hover:bg-slate-50/80'
                              }`}
                            >
                              <td className="py-3 px-4 font-bold text-slate-900 tabular-nums align-top">
                                #{item.questionIndex}
                              </td>
                              <td className="py-3 px-4 align-top max-w-md">
                                <div className="text-slate-800 font-medium line-clamp-2">
                                  <LatexText text={item.question.text} />
                                </div>
                                {item.levelMismatchNote && (
                                  <div className="mt-1 text-[11px] font-medium text-amber-700">
                                    Gợi ý đổi mức: {item.levelMismatchNote}
                                  </div>
                                )}
                              </td>
                              <td className="py-3 px-3 align-top text-slate-600 font-medium whitespace-nowrap">
                                {TYPE_LABELS[item.question.type] || item.question.type}
                              </td>
                              <td className="py-3 px-3 align-top whitespace-nowrap">
                                <span className="font-bold text-slate-800">
                                  {item.question.level ? `[${item.question.level}]` : '—'}
                                </span>
                                {item.suggestedLevel && item.question.level !== item.suggestedLevel && (
                                  <span className="text-[11px] text-slate-400 ml-1">
                                    → {item.suggestedLevel}
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-3 align-top text-right tabular-nums">
                                <span
                                  className={`font-bold ${
                                    item.difficultyVerdict === 'too_easy'
                                      ? 'text-sky-700'
                                      : item.difficultyVerdict === 'too_hard'
                                      ? 'text-indigo-700'
                                      : 'text-slate-900'
                                  }`}
                                >
                                  {item.p.toFixed(2)}
                                </span>
                                <div className="text-[11px] text-slate-400">
                                  {item.correctCount}/{item.sampleSize}
                                </div>
                              </td>
                              <td className="py-3 px-3 align-top text-right tabular-nums">
                                <span
                                  className={`font-bold ${
                                    item.d < 0
                                      ? 'text-rose-700'
                                      : item.d < 0.2
                                      ? 'text-amber-700'
                                      : item.d >= 0.3
                                      ? 'text-emerald-700'
                                      : 'text-blue-700'
                                  }`}
                                >
                                  {item.d >= 0 ? `+${item.d.toFixed(2)}` : item.d.toFixed(2)}
                                </span>
                              </td>
                              <td className="py-3 px-3 align-top text-right tabular-nums text-slate-600 whitespace-nowrap">
                                {item.pHigh.toFixed(2)} / {item.pLow.toFixed(2)}
                              </td>
                              <td className="py-3 px-3 align-top whitespace-nowrap">
                                <span
                                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${vm.bgClass} ${vm.textClass}`}
                                >
                                  <VerdictIcon size={13} />
                                  <span>{vm.short}</span>
                                </span>
                              </td>
                              <td className="py-3 px-4 align-top text-right">
                                <button
                                  type="button"
                                  onClick={e => {
                                    e.stopPropagation();
                                    toggleExpandRow(item.question.id);
                                  }}
                                  className="inline-flex items-center gap-1 text-xs font-semibold text-blue-600 hover:text-blue-800"
                                >
                                  <span>{isExpanded ? 'Thu gọn' : 'Chi tiết'}</span>
                                  {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                                </button>
                              </td>
                            </tr>

                            {/* Expanded Detail Drawer */}
                            {isExpanded && (
                              <tr className="bg-slate-50/70">
                                <td colSpan={9} className="p-5 border-t border-slate-200 space-y-4">
                                  <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                                    <div className="flex-1 space-y-2">
                                      {item.question.context && (
                                        <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 text-xs text-slate-700">
                                          <div className="font-bold text-amber-800 mb-1">Lời dẫn chung:</div>
                                          <LatexText text={item.question.context} />
                                        </div>
                                      )}
                                      <div className="text-sm text-slate-900 font-medium leading-relaxed">
                                        <LatexText text={item.question.text} />
                                      </div>
                                      {item.question.imageUrl && (
                                        <img
                                          src={item.question.imageUrl}
                                          alt={`Hình minh họa câu ${item.questionIndex}`}
                                          className="max-h-52 rounded-xl border border-slate-200 object-contain bg-white p-1"
                                        />
                                      )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                                      {item.suggestedLevel && item.question.level !== item.suggestedLevel && (
                                        <button
                                          type="button"
                                          onClick={() => handleApplySuggestedLevel(item.question.id, item.suggestedLevel!)}
                                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-800 hover:bg-amber-100 text-xs font-semibold transition-colors"
                                        >
                                          <Sparkles size={13} />
                                          <span>Đổi mức sang [{item.suggestedLevel}] {LEVEL_LABELS[item.suggestedLevel]}</span>
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => onEditQuiz(report.quiz)}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 text-slate-700 hover:border-blue-400 hover:text-blue-700 text-xs font-semibold transition-colors"
                                      >
                                        <Edit3 size={13} />
                                        <span>Sửa câu này trong Đề</span>
                                      </button>
                                    </div>
                                  </div>

                                  {/* MCQ Distractor Breakdown */}
                                  {item.distractors && item.distractors.length > 0 && (
                                    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                                      <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                                        <span className="text-xs font-bold text-slate-800">
                                          Phân tích phương án nhiễu (MCQ)
                                        </span>
                                        <span className="text-[11px] text-slate-500 tabular-nums">
                                          Tỉ lệ bỏ trống: {(item.blankRate * 100).toFixed(1)}%
                                        </span>
                                      </div>
                                      <table className="w-full text-left text-xs">
                                        <thead>
                                          <tr className="border-b border-slate-100 text-[11px] text-slate-500">
                                            <th className="py-2 px-4 w-16">Phương án</th>
                                            <th className="py-2 px-4">Nội dung</th>
                                            <th className="py-2 px-3 w-28 text-right">Tổng chọn</th>
                                            <th className="py-2 px-3 w-28 text-right">Nhóm cao</th>
                                            <th className="py-2 px-3 w-28 text-right">Nhóm thấp</th>
                                            <th className="py-2 px-4 w-56">Nhận xét nhiễu</th>
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                          {item.distractors.map(d => {
                                            const unused = !d.isCorrect && d.totalCount === 0 && item.sampleSize >= 5;
                                            const inverted = !d.isCorrect && d.highPct > d.lowPct + 5;
                                            return (
                                              <tr key={d.label} className={d.isCorrect ? 'bg-emerald-50/40' : ''}>
                                                <td className="py-2 px-4 font-bold text-slate-800">
                                                  {d.label} {d.isCorrect && '✓'}
                                                </td>
                                                <td className="py-2 px-4 text-slate-700">
                                                  <LatexText text={d.text} />
                                                </td>
                                                <td className="py-2 px-3 text-right tabular-nums font-semibold">
                                                  {d.totalPct.toFixed(1)}% ({d.totalCount})
                                                </td>
                                                <td className="py-2 px-3 text-right tabular-nums text-slate-700">
                                                  {d.highPct.toFixed(1)}%
                                                </td>
                                                <td className="py-2 px-3 text-right tabular-nums text-slate-700">
                                                  {d.lowPct.toFixed(1)}%
                                                </td>
                                                <td className="py-2 px-4 text-[11px]">
                                                  {d.isCorrect ? (
                                                    <span className="font-semibold text-emerald-700">Đáp án đúng</span>
                                                  ) : inverted ? (
                                                    <span className="font-semibold text-rose-700">
                                                      Nhiễu hút HS giỏi nhiều hơn HS yếu
                                                    </span>
                                                  ) : unused ? (
                                                    <span className="font-semibold text-amber-700">
                                                      Nhiễu chưa hiệu quả (0% chọn)
                                                    </span>
                                                  ) : (
                                                    <span className="text-slate-500">Hoạt động bình thường</span>
                                                  )}
                                                </td>
                                              </tr>
                                            );
                                          })}
                                        </tbody>
                                      </table>
                                    </div>
                                  )}

                                  {/* Group-TF Sub-Question Breakdown */}
                                  {item.subStats && item.subStats.length > 0 && (
                                    <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
                                      <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                                        <span className="text-xs font-bold text-slate-800">
                                          Phân tích từng ý Đúng / Sai (a, b, c, d)
                                        </span>
                                        <span className="text-[11px] text-slate-500 tabular-nums">
                                          Tỉ lệ bỏ trống toàn câu: {(item.blankRate * 100).toFixed(1)}%
                                        </span>
                                      </div>
                                      <table className="w-full text-left text-xs">
                                        <thead>
                                          <tr className="border-b border-slate-100 text-[11px] text-slate-500">
                                            <th className="py-2 px-4 w-12">Ý</th>
                                            <th className="py-2 px-4">Nội dung mệnh đề</th>
                                            <th className="py-2 px-3 w-20">Đáp án</th>
                                            <th className="py-2 px-3 w-24 text-right">Độ khó (p)</th>
                                            <th className="py-2 px-3 w-24 text-right">Phân cách (D)</th>
                                            <th className="py-2 px-3 w-28 text-right">pCao / pThấp</th>
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                          {item.subStats.map(sq => (
                                            <tr key={sq.label}>
                                              <td className="py-2 px-4 font-bold text-slate-800">{sq.label})</td>
                                              <td className="py-2 px-4 text-slate-700">
                                                <LatexText text={sq.text} />
                                              </td>
                                              <td className="py-2 px-3 font-bold">
                                                <span className={sq.correctAnswer === 'True' ? 'text-emerald-700' : 'text-rose-700'}>
                                                  {sq.correctAnswer === 'True' ? 'Đúng' : 'Sai'}
                                                </span>
                                              </td>
                                              <td className="py-2 px-3 text-right tabular-nums font-bold text-slate-900">
                                                {sq.p.toFixed(2)}
                                              </td>
                                              <td className="py-2 px-3 text-right tabular-nums font-bold">
                                                <span
                                                  className={
                                                    sq.d < 0
                                                      ? 'text-rose-700'
                                                      : sq.d < 0.2
                                                      ? 'text-amber-700'
                                                      : 'text-emerald-700'
                                                  }
                                                >
                                                  {sq.d >= 0 ? `+${sq.d.toFixed(2)}` : sq.d.toFixed(2)}
                                                </span>
                                              </td>
                                              <td className="py-2 px-3 text-right tabular-nums text-slate-600">
                                                {sq.pHigh.toFixed(2)} / {sq.pLow.toFixed(2)}
                                              </td>
                                            </tr>
                                          ))}
                                        </tbody>
                                      </table>
                                    </div>
                                  )}

                                  {/* Short-answer summary */}
                                  {item.question.type === 'short' && (
                                    <div className="bg-white rounded-xl border border-slate-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                                      <div>
                                        <span className="font-semibold text-slate-500">Đáp án chuẩn: </span>
                                        <span className="font-bold text-emerald-700">{item.question.correctAnswer || '—'}</span>
                                      </div>
                                      <div className="flex items-center gap-4 tabular-nums text-slate-600">
                                        <span>Làm đúng: <strong>{item.correctCount}/{item.sampleSize}</strong></span>
                                        <span>Bỏ trống: <strong>{(item.blankRate * 100).toFixed(1)}%</strong></span>
                                      </div>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {filteredItems.length === 0 && (
                  <div className="py-12 text-center text-xs text-slate-500">
                    Không có câu hỏi nào khớp điều kiện lọc hiện tại.
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
