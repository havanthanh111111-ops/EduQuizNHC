import React, { useState, useEffect, useRef, useCallback } from 'react';
import { 
  Quiz, Question, Grade, QuestionType, QuestionLevel, ClassRoom, User, LiveReviewSession, LiveReviewStudentAnswer 
} from '../../types';
import { 
  Pencil, Highlighter, Eraser, Move, Type, Square, Circle, ArrowRight,
  RotateCcw, RotateCw, Trash2, Download, Maximize2, Minimize2, ChevronLeft, ChevronRight, ChevronUp, ChevronDown,
  FileUp, BookOpen, Database, Sparkles, Eye, EyeOff, Layers, CheckCircle2,
  AlertCircle, HelpCircle, Share2, Copy, Save, Check, RefreshCw, X, Sliders, Image as ImageIcon, Loader2,
  Radio, Tv, BarChart2, Clock, Users, Zap, Play, Square as SquareIcon, Calendar, QrCode, ScanLine, Smartphone
} from 'lucide-react';
import LatexText from '../LatexText';
import { parseQuestionsFromPDF, parseQuestionsFromText, generateSolutionForQuestionWithAI, safeJsonParse, stripUnresolvedDocxTokens } from '../../services/gemini';
import { extractDocxWithImages, attachDocxImagesToQuestions } from '../../services/docxExtractor';
import { getQuizById } from '../../services/storage';
import { 
  saveLiveReviewSession, 
  getActiveLiveReviewSessions, 
  getLiveReviewSessionById,
  activateLiveReviewQuestion, 
  extendLiveReviewQuestionTimer,
  clearLiveReviewQuestionAnswers,
  lockLiveReviewQuestion, 
  toggleLiveReviewAnswer, 
  toggleLiveReviewSolution, 
  toggleLiveReviewStats,
  endLiveReviewSession, 
  subscribeToLiveReviewSession, 
  subscribeToStudentAnswers, 
  getStudentAnswersForQuestion,
  resolveQuestionCorrectOption,
  submitLiveReviewAnswer,
  checkIsStudentAnswerCorrect
} from '../../services/liveReviewService';
import { PlickersAnswer, getStudentsForPlickersClass } from '../../services/plickersEngine';
import LiveReviewStatsModal from './LiveReviewStatsModal';
import PlickersCardPrintModal from './PlickersCardPrintModal';
import PlickersScannerModal, { PLICKERS_LAST_CLASS_KEY } from './PlickersScannerModal';
import PlickersRemoteModal from './PlickersRemoteModal';

interface QuestionReviewBoardProps {
  quizzes: Quiz[];
  bankQuestions?: Question[];
  initialQuizId?: string | null;
  remotePlickersSessionId?: string | null;
  remotePlickersClassId?: string | null;
  onRemoteSessionConsumed?: () => void;
  onRemoteSessionInvalid?: () => void;
  classes?: ClassRoom[];
  students?: User[];
  onClose?: () => void;
}

type DrawTool = 'pen' | 'highlighter' | 'laser' | 'eraser' | 'line' | 'arrow' | 'rect' | 'circle' | 'text';

interface DrawingStroke {
  id: string;
  tool: DrawTool;
  color: string;
  width: number;
  points: { x: number; y: number }[];
  text?: string;
}

export default function QuestionReviewBoard({
  quizzes,
  bankQuestions = [],
  initialQuizId = null,
  remotePlickersSessionId = null,
  remotePlickersClassId = null,
  onRemoteSessionConsumed,
  onRemoteSessionInvalid,
  classes = [],
  students = [],
  onClose
}: QuestionReviewBoardProps) {
  // Source State
  const [sourceType, setSourceType] = useState<'quiz' | 'file' | 'bank'>('quiz');
  const [selectedQuizId, setSelectedQuizId] = useState<string>(
    initialQuizId || (quizzes.length > 0 ? quizzes[0].id : '')
  );

  const toLocalDateTimeInputValue = (date: Date) => {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
  };

  // ==========================================
  // LIVE INTERACTIVE REVIEW SESSION STATE (ĐỐ VUI)
  // ==========================================
  const [isLiveSetupOpen, setIsLiveSetupOpen] = useState<boolean>(false);
  const [liveSession, setLiveSession] = useState<LiveReviewSession | null>(null);
  const [selectedLiveClassIds, setSelectedLiveClassIds] = useState<string[]>([]);
  const [liveStartTime, setLiveStartTime] = useState<string>(() => {
    const d = new Date();
    d.setMinutes(d.getMinutes() - 2);
    return toLocalDateTimeInputValue(d);
  });
  const [liveEndTime, setLiveEndTime] = useState<string>(() => {
    const d = new Date();
    d.setMinutes(d.getMinutes() + 90);
    return toLocalDateTimeInputValue(d);
  });
  const [liveDurationPerQuestion, setLiveDurationPerQuestion] = useState<number>(60);
  const [customDurationsPerQuestion, setCustomDurationsPerQuestion] = useState<Record<number, number>>({});
  const [editingTimeIdx, setEditingTimeIdx] = useState<number | null>(null);
  const [customTimeInput, setCustomTimeInput] = useState<string>('60');
  const [allowPracticeRetry, setAllowPracticeRetry] = useState<boolean>(true);
  const [studentLiveAnswers, setStudentLiveAnswers] = useState<LiveReviewStudentAnswer[]>([]);
  const [isStatsModalOpen, setIsStatsModalOpen] = useState<boolean>(false);
  const [isPlickersScannerOpen, setIsPlickersScannerOpen] = useState<boolean>(false);
  const [isPlickersRemoteOpen, setIsPlickersRemoteOpen] = useState<boolean>(false);
  const [isPlickersPrintOpen, setIsPlickersPrintOpen] = useState<boolean>(false);
  const [plickersPrintClassId, setPlickersPrintClassId] = useState<string | undefined>(undefined);
  const [lastPlickersClassId, setLastPlickersClassId] = useState<string>(() => {
    if (remotePlickersClassId) return remotePlickersClassId;
    try {
      return localStorage.getItem(PLICKERS_LAST_CLASS_KEY) || '';
    } catch {
      return '';
    }
  });
  const [questionCountdown, setQuestionCountdown] = useState<number>(0);
  const [isStartingLive, setIsStartingLive] = useState<boolean>(false);
  const isLockingRef = useRef<boolean>(false);
  const pendingRemoteQuestionIdxRef = useRef<number | null>(null);
  const lastLocalQuestionChangeRef = useRef<number>(0);
  const lastLocalStatsChangeRef = useRef<number>(0);
  const lastLocalAnswerChangeRef = useRef<number>(0);
  const lastLocalSolutionChangeRef = useRef<number>(0);
  const lastSeenSessionUpdatedAtRef = useRef<string>('');
  const lastSeenShowStatsRef = useRef<boolean | undefined>(undefined);
  const lastSeenShowAnswerRef = useRef<boolean | undefined>(undefined);
  const lastSeenShowSolutionRef = useRef<boolean | undefined>(undefined);
  const isRemotePhoneModeRef = useRef<boolean>(Boolean(remotePlickersSessionId));
  const consumedRemoteSessionRef = useRef<string | null>(null);
  const currentIdxRef = useRef<number>(0);

  // Khóa cuộn của trang nền (html/body) khi mở Không Gian Sửa Bài để không xuất hiện thanh trượt "chết" bên ngoài
  useEffect(() => {
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
    };
  }, []);

  const getQuestionDuration = useCallback(
    (idx: number) => customDurationsPerQuestion[idx] ?? liveDurationPerQuestion,
    [customDurationsPerQuestion, liveDurationPerQuestion]
  );

  const handleSetQuestionDuration = async (idx: number, seconds: number) => {
    const cleanSec = Math.max(5, Math.min(1800, Math.round(seconds || liveDurationPerQuestion)));
    setCustomDurationsPerQuestion(prev => {
      const next = { ...prev };
      if (cleanSec === liveDurationPerQuestion) {
        delete next[idx];
      } else {
        next[idx] = cleanSec;
      }
      if (selectedQuizId) {
        try {
          localStorage.setItem(`eduquiz_live_custom_times_${selectedQuizId}`, JSON.stringify(next));
        } catch (e) {}
      }
      return next;
    });
    setEditingTimeIdx(null);

    // Nếu đang phát sóng đúng câu này và chưa khóa -> cập nhật luôn đồng hồ đang chạy mà giữ nguyên bài nộp
    if (liveSession && idx === currentIdx && !liveSession.isQuestionLocked) {
      try {
        const updated = await extendLiveReviewQuestionTimer(liveSession, cleanSec);
        setLiveSession(updated);
      } catch (e) {}
    }
  };

  const handleResetQuestionDuration = async (idx: number) => {
    setCustomDurationsPerQuestion(prev => {
      if (prev[idx] === undefined) return prev;
      const next = { ...prev };
      delete next[idx];
      if (selectedQuizId) {
        try {
          localStorage.setItem(`eduquiz_live_custom_times_${selectedQuizId}`, JSON.stringify(next));
        } catch (e) {}
      }
      return next;
    });
    setEditingTimeIdx(null);

    if (liveSession && idx === currentIdx && !liveSession.isQuestionLocked) {
      try {
        const updated = await extendLiveReviewQuestionTimer(liveSession, liveDurationPerQuestion);
        setLiveSession(updated);
      } catch (e) {}
    }
  };
  
  // Loaded Questions
  const [questions, setQuestions] = useState<Question[]>([]);
  const [currentIdx, setCurrentIdx] = useState<number>(0);
  currentIdxRef.current = currentIdx;
  const [isLoadingFile, setIsLoadingFile] = useState<boolean>(false);
  const [isLoadingQuiz, setIsLoadingQuiz] = useState<boolean>(false);
  const [titleName, setTitleName] = useState<string>('Không gian sửa bài');

  // Interactive View Settings (Mặc định ẩn đáp án & lời giải trên màn hình lớn để HS tự giải)
  const [showSolution, setShowSolution] = useState<boolean>(false);
  const [showCorrectAnswer, setShowCorrectAnswer] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(true);
  const [fontSize, setFontSize] = useState<'normal' | 'large' | 'xlarge'>('large');

  // Dynamic Collapsible Menu Panels (set up once, collapse to maximize question space)
  const readPanelPrefs = () => {
    try {
      const raw = localStorage.getItem('eduquiz_review_panels_v1');
      if (raw) {
        const p = JSON.parse(raw);
        return {
          top: typeof p.top === 'boolean' ? p.top : true,
          draw: typeof p.draw === 'boolean' ? p.draw : false,
          live: typeof p.live === 'boolean' ? p.live : true,
        };
      }
    } catch {}
    return { top: true, draw: false, live: true };
  };
  const [showTopMenu, setShowTopMenu] = useState<boolean>(() => readPanelPrefs().top);
  const [showDrawToolbar, setShowDrawToolbar] = useState<boolean>(() => readPanelPrefs().draw);
  const [showLiveBar, setShowLiveBar] = useState<boolean>(() => readPanelPrefs().live);

  useEffect(() => {
    try {
      localStorage.setItem(
        'eduquiz_review_panels_v1',
        JSON.stringify({ top: showTopMenu, draw: showDrawToolbar, live: showLiveBar })
      );
    } catch {}
  }, [showTopMenu, showDrawToolbar, showLiveBar]);

  const anySecondaryPanelOpen = showTopMenu || showDrawToolbar || (Boolean(liveSession) && showLiveBar);
  const toggleAllPanels = () => {
    if (anySecondaryPanelOpen) {
      setShowTopMenu(false);
      setShowDrawToolbar(false);
      setShowLiveBar(false);
    } else {
      setShowTopMenu(true);
      setShowDrawToolbar(true);
      if (liveSession) setShowLiveBar(true);
    }
  };

  // Drawing Canvas State
  const [activeTool, setActiveTool] = useState<DrawTool>('pen');
  const [penColor, setPenColor] = useState<string>('#ef4444'); // Red default
  const [penWidth, setPenWidth] = useState<number>(1.5);
  const [drawingsPerQuestion, setDrawingsPerQuestion] = useState<{ [qIdx: number]: DrawingStroke[] }>({});
  const [redoStackPerQuestion, setRedoStackPerQuestion] = useState<{ [qIdx: number]: DrawingStroke[] }>({});
  
  // Floating Tool Cursor position (Pen, Highlighter, Eraser, Laser)
  const [hoverCursorPos, setHoverCursorPos] = useState<{ x: number; y: number } | null>(null);

  // AI Explanation State
  const [aiExplanation, setAiExplanation] = useState<string | null>(null);
  const [isGeneratingAi, setIsGeneratingAi] = useState<boolean>(false);

  // Copy Zalo Toast
  const [copiedToast, setCopiedToast] = useState<boolean>(false);

  // Canvas Refs & Drawing Logic
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const isDrawingRef = useRef<boolean>(false);
  const currentStrokeRef = useRef<DrawingStroke | null>(null);

  // Load questions when selectedQuizId changes or sourceType changes
  useEffect(() => {
    let isMounted = true;
    if (sourceType === 'quiz' && selectedQuizId) {
      const qz = quizzes.find(q => q.id === selectedQuizId);
      if (qz) {
        setTitleName(qz.title);
        setShowCorrectAnswer(false);
        setShowSolution(false);
        setAiExplanation(null);
        if (qz.questions && qz.questions.length > 0) {
          setQuestions(qz.questions);
          const nextIdx = pendingRemoteQuestionIdxRef.current !== null
            ? Math.max(0, Math.min(qz.questions.length - 1, pendingRemoteQuestionIdxRef.current))
            : 0;
          pendingRemoteQuestionIdxRef.current = null;
          setCurrentIdx(nextIdx);
        } else {
          setIsLoadingQuiz(true);
          getQuizById(selectedQuizId, true).then(fullQuiz => {
            if (isMounted) {
              if (fullQuiz && fullQuiz.questions && fullQuiz.questions.length > 0) {
                setQuestions(fullQuiz.questions);
                const nextIdx = pendingRemoteQuestionIdxRef.current !== null
                  ? Math.max(0, Math.min(fullQuiz.questions.length - 1, pendingRemoteQuestionIdxRef.current))
                  : 0;
                pendingRemoteQuestionIdxRef.current = null;
                setCurrentIdx(nextIdx);
              } else {
                setQuestions([]);
                setCurrentIdx(0);
              }
              setIsLoadingQuiz(false);
            }
          }).catch(err => {
            console.error("Lỗi tải chi tiết đề thi:", err);
            if (isMounted) setIsLoadingQuiz(false);
          });
        }
      }
    } else if (sourceType === 'bank' && bankQuestions.length > 0) {
      setQuestions(bankQuestions);
      setTitleName('Ngân hàng câu hỏi chọn lọc');
      setCurrentIdx(0);
    }
    return () => { isMounted = false; };
  }, [sourceType, selectedQuizId, quizzes, bankQuestions]);

  // Set initial quiz if passed via props
  useEffect(() => {
    let isMounted = true;
    if (initialQuizId && quizzes.length > 0) {
      const matched = quizzes.find(q => q.id === initialQuizId);
      if (matched) {
        setSelectedQuizId(matched.id);
        setSourceType('quiz');
        setTitleName(matched.title);
        setShowCorrectAnswer(false);
        setShowSolution(false);
        setAiExplanation(null);
        if (matched.questions && matched.questions.length > 0) {
          setQuestions(matched.questions);
          setCurrentIdx(0);
        } else {
          setIsLoadingQuiz(true);
          getQuizById(matched.id, true).then(full => {
            if (isMounted) {
              if (full && full.questions) {
                setQuestions(full.questions);
              }
              setCurrentIdx(0);
              setIsLoadingQuiz(false);
            }
          }).catch(() => {
            if (isMounted) setIsLoadingQuiz(false);
          });
        }
      }
    }
    return () => { isMounted = false; };
  }, [initialQuizId, quizzes]);

  // Tự động kết nối thẳng vào phiên quét thẻ khi mở từ mã QR trên Laptop (Điện thoại làm tay cầm quét)
  useEffect(() => {
    if (!remotePlickersSessionId || consumedRemoteSessionRef.current === remotePlickersSessionId) {
      return;
    }
    let cancelled = false;
    getLiveReviewSessionById(remotePlickersSessionId).then(session => {
      if (cancelled) return;
      consumedRemoteSessionRef.current = remotePlickersSessionId;
      // Xóa ngay tham số QR khỏi thanh địa chỉ để lần sau mở điện thoại không bị kẹt ở màn hình Sửa bài
      onRemoteSessionConsumed?.();
      if (!session || session.status !== 'active') {
        onRemoteSessionInvalid?.();
        return;
      }
      pendingRemoteQuestionIdxRef.current = session.currentQuestionIndex || 0;
      lastSeenSessionUpdatedAtRef.current = session.updatedAt || '';
      lastSeenShowStatsRef.current = session.showStats;
      lastSeenShowAnswerRef.current = session.showAnswer;
      lastSeenShowSolutionRef.current = session.showSolution;
      isRemotePhoneModeRef.current = true;
      setLiveSession(session);
      setSelectedLiveClassIds(session.targetClassIds || []);
      setSourceType('quiz');
      setSelectedQuizId(session.quizId);
      setCurrentIdx(session.currentQuestionIndex || 0);
      const preferredClass = remotePlickersClassId || session.targetClassIds?.[0] || '';
      if (preferredClass) {
        setLastPlickersClassId(preferredClass);
        try {
          localStorage.setItem(PLICKERS_LAST_CLASS_KEY, preferredClass);
        } catch {}
      }
      setIsPlickersScannerOpen(true);
    }).catch(() => {
      if (!cancelled) {
        consumedRemoteSessionRef.current = remotePlickersSessionId;
        onRemoteSessionConsumed?.();
        onRemoteSessionInvalid?.();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [remotePlickersSessionId, remotePlickersClassId, onRemoteSessionConsumed, onRemoteSessionInvalid]);

  // Kiểm tra phiên sửa bài đố vui đang mở trên hệ thống cho đúng đề thi này & nạp thời gian riêng từng câu nếu có
  useEffect(() => {
    setEditingTimeIdx(null);
    if (selectedQuizId) {
      try {
        const savedTimes = localStorage.getItem(`eduquiz_live_custom_times_${selectedQuizId}`);
        setCustomDurationsPerQuestion(savedTimes ? JSON.parse(savedTimes) : {});
      } catch (e) {
        setCustomDurationsPerQuestion({});
      }
    } else {
      setCustomDurationsPerQuestion({});
    }

    let isCancelled = false;
    getActiveLiveReviewSessions().then(sessions => {
      if (isCancelled) return;
      if (sessions && sessions.length > 0 && selectedQuizId) {
        const match = sessions.find(s => s.quizId === selectedQuizId) || null;
        if (match) {
          setLiveSession(match);
          setSelectedLiveClassIds(match.targetClassIds || []);
          lastSeenSessionUpdatedAtRef.current = match.updatedAt || '';
        } else if (remotePlickersSessionId && consumedRemoteSessionRef.current === remotePlickersSessionId) {
          // Giữ nguyên phiên vừa kết nối từ mã QR
        } else {
          setLiveSession(null);
          setStudentLiveAnswers([]);
        }
      } else if (!(remotePlickersSessionId && consumedRemoteSessionRef.current === remotePlickersSessionId)) {
        setLiveSession(null);
        setStudentLiveAnswers([]);
      }
    });
    return () => { isCancelled = true; };
  }, [selectedQuizId, remotePlickersSessionId]);

  // Lắng nghe cập nhật phiên sửa bài và câu trả lời học sinh theo thời gian thực
  useEffect(() => {
    if (!liveSession?.id) {
      setStudentLiveAnswers([]);
      return;
    }

    let isActive = true;
    const currentActivationId = liveSession.activationId;

    const unsubSession = subscribeToLiveReviewSession(liveSession.id, updated => {
      if (!isActive) return;
      if (updated) {
        // Đồng bộ 2 chiều Laptop ↔ Điện thoại: khi thiết bị kia chuyển câu, thiết bị này tự nhảy theo
        const isStrictlyNewer =
          !lastSeenSessionUpdatedAtRef.current ||
          (updated.updatedAt && updated.updatedAt > lastSeenSessionUpdatedAtRef.current);
        const passedLocalGuard = Date.now() - lastLocalQuestionChangeRef.current > 2500;
        if (
          typeof updated.currentQuestionIndex === 'number' &&
          updated.currentQuestionIndex !== currentIdxRef.current &&
          isStrictlyNewer &&
          passedLocalGuard
        ) {
          lastSeenSessionUpdatedAtRef.current = updated.updatedAt || '';
          lastSeenShowStatsRef.current = updated.showStats;
          lastSeenShowAnswerRef.current = updated.showAnswer;
          lastSeenShowSolutionRef.current = updated.showSolution;
          setCurrentIdx(updated.currentQuestionIndex);
          setStudentLiveAnswers([]);
          setShowCorrectAnswer(false);
          setShowSolution(false);
          setIsStatsModalOpen(false);
          setAiExplanation(null);
        } else {
          if (isStrictlyNewer && updated.updatedAt) {
            lastSeenSessionUpdatedAtRef.current = updated.updatedAt;
          }

          // Đồng bộ mở/đóng bảng thống kê giữa Điện thoại và Laptop/TV
          const passedStatsGuard = Date.now() - lastLocalStatsChangeRef.current > 2000;
          if (updated.showStats !== lastSeenShowStatsRef.current) {
            lastSeenShowStatsRef.current = updated.showStats;
            if (passedStatsGuard && !isRemotePhoneModeRef.current) {
              if (updated.showStats) {
                setIsPlickersRemoteOpen(false);
                setIsStatsModalOpen(true);
              } else {
                setIsStatsModalOpen(false);
              }
            }
          }

          // Đồng bộ bật/tắt đáp án & lời giải từ Điện thoại lên Laptop/TV
          const passedAnsGuard = Date.now() - lastLocalAnswerChangeRef.current > 2000;
          if (updated.showAnswer !== lastSeenShowAnswerRef.current) {
            lastSeenShowAnswerRef.current = updated.showAnswer;
            if (passedAnsGuard) {
              setShowCorrectAnswer(Boolean(updated.showAnswer));
            }
          }

          const passedSolGuard = Date.now() - lastLocalSolutionChangeRef.current > 2000;
          if (updated.showSolution !== lastSeenShowSolutionRef.current) {
            lastSeenShowSolutionRef.current = updated.showSolution;
            if (passedSolGuard) {
              setShowSolution(Boolean(updated.showSolution));
            }
          }
        }

        setLiveSession(prev => {
          if (
            prev &&
            prev.id === updated.id &&
            prev.currentQuestionIndex === updated.currentQuestionIndex &&
            prev.activationId === updated.activationId &&
            prev.isQuestionLocked === updated.isQuestionLocked &&
            prev.showAnswer === updated.showAnswer &&
            prev.showSolution === updated.showSolution &&
            prev.showStats === updated.showStats &&
            prev.questionActivatedAt === updated.questionActivatedAt &&
            prev.timeLimitSeconds === updated.timeLimitSeconds &&
            prev.updatedAt === updated.updatedAt
          ) {
            return prev;
          }
          return updated;
        });
      } else {
        setLiveSession(null);
        setStudentLiveAnswers([]);
        setIsStatsModalOpen(false);
      }
    });

    const unsubAnswers = subscribeToStudentAnswers(
      liveSession.id,
      currentIdx,
      answers => {
        if (isActive) setStudentLiveAnswers(answers);
      },
      1500,
      currentActivationId
    );

    getStudentAnswersForQuestion(liveSession.id, currentIdx, currentActivationId).then(answers => {
      if (isActive) setStudentLiveAnswers(answers);
    });

    return () => {
      isActive = false;
      unsubSession();
      unsubAnswers();
    };
  }, [liveSession?.id, liveSession?.activationId, currentIdx]);

  // Reset guard mỗi khi câu hỏi được kích hoạt lại
  useEffect(() => {
    isLockingRef.current = false;
  }, [liveSession?.id, liveSession?.questionActivatedAt, liveSession?.currentQuestionIndex, liveSession?.activationId]);

  // Đếm ngược thời gian câu hỏi hiện tại trên màn hình Giáo viên
  useEffect(() => {
    if (!liveSession || !liveSession.questionActivatedAt || liveSession.timeLimitSeconds <= 0 || liveSession.isQuestionLocked) {
      setQuestionCountdown(0);
      return;
    }

    const targetTime = new Date(liveSession.questionActivatedAt).getTime() + liveSession.timeLimitSeconds * 1000;
    
    const updateCountdown = () => {
      const now = Date.now();
      const diff = Math.max(0, Math.ceil((targetTime - now) / 1000));
      setQuestionCountdown(diff);

      if (diff === 0 && !liveSession.isQuestionLocked && !isLockingRef.current) {
        isLockingRef.current = true;
        lockLiveReviewQuestion(liveSession)
          .then(updated => setLiveSession(updated))
          .catch(() => { isLockingRef.current = false; });
      }
    };

    updateCountdown();
    const interval = setInterval(updateCountdown, 500);

    return () => clearInterval(interval);
  }, [liveSession?.id, liveSession?.questionActivatedAt, liveSession?.timeLimitSeconds, liveSession?.isQuestionLocked]);

  // Bắt đầu buổi sửa bài trực tiếp
  const handleStartLiveSession = async () => {
    if (selectedLiveClassIds.length === 0) {
      alert("Vui lòng chọn ít nhất 1 Lớp học để phát sóng buổi sửa bài!");
      return;
    }
    const currentQuiz = quizzes.find(q => q.id === selectedQuizId);
    if (!currentQuiz) {
      alert("Vui lòng chọn một đề thi hợp lệ để bắt đầu.");
      return;
    }

    setIsStartingLive(true);
    try {
      const targetClassNames = selectedLiveClassIds.map(id => {
        const c = classes.find(item => item.id === id);
        return c?.name || id;
      });

      const newSession: LiveReviewSession = {
        id: `live_review_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        quizId: currentQuiz.id,
        quizTitle: currentQuiz.title,
        grade: currentQuiz.grade,
        academicYear: currentQuiz.academicYear,
        targetClassIds: selectedLiveClassIds,
        targetClassNames,
        startTime: new Date(liveStartTime).toISOString(),
        endTime: new Date(liveEndTime).toISOString(),
        status: 'active',
        currentQuestionIndex: currentIdx,
        timeLimitSeconds: getQuestionDuration(currentIdx),
        questionActivatedAt: new Date().toISOString(),
        activationId: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        isQuestionLocked: false,
        showAnswer: false,
        showSolution: false,
        allowPracticeRetry,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      setStudentLiveAnswers([]);
      await saveLiveReviewSession(newSession);
      setLiveSession(newSession);
      setIsLiveSetupOpen(false);
      alert(`Đã bắt đầu phát sóng Sửa bài Đố vui Trực tiếp cho lớp ${targetClassNames.join(', ')}! Học sinh khi đăng nhập sẽ thấy đề thi.`);
    } catch (err: any) {
      alert("Lỗi khi mở phòng sửa bài: " + (err?.message || 'Lỗi'));
    } finally {
      setIsStartingLive(false);
    }
  };

  // Kích hoạt lại câu hỏi hiện tại (xóa câu trả lời cũ để thu thập lượt mới từ 0)
  const handleActivateQuestion = async (durationSec: number = getQuestionDuration(currentIdx)) => {
    if (!liveSession) return;
    setStudentLiveAnswers([]);
    try {
      const updated = await activateLiveReviewQuestion(liveSession, currentIdx, durationSec, { clearOldAnswers: true });
      setLiveSession(updated);
      setStudentLiveAnswers([]);
    } catch (e) {}
  };

  // Xóa kết quả đã ghi nhận của câu hiện tại (về 0)
  const handleResetQuestionAnswers = async () => {
    setStudentLiveAnswers([]);
    if (!liveSession) return;
    try {
      await clearLiveReviewQuestionAnswers(liveSession.id, currentIdx);
      setStudentLiveAnswers([]);
    } catch (e) {}
  };

  // Ghi nhận đáp án quét từ thẻ Plickers (hoạt động cả khi đang Live lẫn offline trên máy chiếu)
  const handleRecordPlickersAnswer = useCallback(
    (cardNumber: number, answer: PlickersAnswer, student?: User) => {
      const targetUser: User = student || ({
        id: `plickers_card_${cardNumber}`,
        fullName: `Thẻ #${String(cardNumber).padStart(2, '0')}`,
        studentCode: `THE-${String(cardNumber).padStart(2, '0')}`,
        role: 'student',
      } as User);

      const q = questions[currentIdx];
      const isCorrect = q ? checkIsStudentAnswerCorrect(q, answer) : undefined;
      const record: LiveReviewStudentAnswer = {
        studentId: targetUser.id,
        studentName: targetUser.fullName,
        studentCode: targetUser.studentCode || 'N/A',
        answer,
        submittedAt: new Date().toISOString(),
        isCorrect,
        ...(liveSession?.activationId ? { activationId: liveSession.activationId } : {}),
      };

      setStudentLiveAnswers(prev => {
        const idx = prev.findIndex(a => a.studentId === targetUser.id);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = record;
          return next;
        }
        return [...prev, record];
      });

      if (liveSession) {
        submitLiveReviewAnswer(
          liveSession.id,
          currentIdx,
          targetUser,
          answer,
          isCorrect,
          q,
          liveSession.activationId
        ).catch(() => {});
      }
    },
    [currentIdx, liveSession, questions]
  );

  // Khóa câu hỏi (dừng nhận trả lời)
  const handleLockQuestion = async () => {
    if (!liveSession) return;
    try {
      const updated = await lockLiveReviewQuestion(liveSession);
      setLiveSession(updated);
    } catch (e) {}
  };

  // Gia hạn thêm thời gian cho câu hiện tại (VD: +30s) mà không xóa câu trả lời đã nộp
  const handleExtendQuestionTimer = async (seconds: number = 30) => {
    if (!liveSession) return;
    try {
      const remaining = (questionCountdown > 0 ? questionCountdown : 0) + seconds;
      const updated = await extendLiveReviewQuestionTimer(liveSession, remaining);
      setLiveSession(updated);
    } catch (e) {}
  };

  // Bật/tắt hiện đáp án đúng cho học sinh & đồng bộ TV
  const handleToggleAnswerForStudents = async (show: boolean) => {
    lastLocalAnswerChangeRef.current = Date.now();
    lastSeenShowAnswerRef.current = show;
    setShowCorrectAnswer(show);
    if (!liveSession) return;
    try {
      const updated = await toggleLiveReviewAnswer(liveSession, show);
      lastSeenSessionUpdatedAtRef.current = updated.updatedAt || '';
      setLiveSession(updated);
    } catch (e) {}
  };

  // Bật/tắt hiện lời giải chi tiết cho học sinh & đồng bộ TV
  const handleToggleSolutionForStudents = async (show: boolean) => {
    lastLocalSolutionChangeRef.current = Date.now();
    lastSeenShowSolutionRef.current = show;
    setShowSolution(show);
    if (!liveSession) return;
    try {
      const updated = await toggleLiveReviewSolution(liveSession, show);
      lastSeenSessionUpdatedAtRef.current = updated.updatedAt || '';
      setLiveSession(updated);
    } catch (e) {}
  };

  // Chốt đáp án & hiện bảng thống kê đồng bộ sang Laptop/TV
  const handleLockAndShowStats = async () => {
    lastLocalStatsChangeRef.current = Date.now();
    lastSeenShowStatsRef.current = true;
    if (liveSession) {
      const optimistic: LiveReviewSession = { ...liveSession, isQuestionLocked: true, showStats: true };
      setLiveSession(optimistic);
      try {
        const updated = await toggleLiveReviewStats(liveSession, true, { lock: true });
        lastSeenSessionUpdatedAtRef.current = updated.updatedAt || '';
        setLiveSession(updated);
      } catch (e) {}
    }
    if (!isRemotePhoneModeRef.current) {
      setIsPlickersScannerOpen(false);
      setIsStatsModalOpen(true);
    }
  };

  // Đóng bảng thống kê đồng bộ giữa Điện thoại và Laptop/TV
  const handleHideStats = async () => {
    lastLocalStatsChangeRef.current = Date.now();
    lastSeenShowStatsRef.current = false;
    setIsStatsModalOpen(false);
    if (liveSession) {
      setLiveSession(prev => (prev ? { ...prev, showStats: false } : prev));
      try {
        const updated = await toggleLiveReviewStats(liveSession, false);
        lastSeenSessionUpdatedAtRef.current = updated.updatedAt || '';
        setLiveSession(updated);
      } catch (e) {}
    }
  };

  // Dừng buổi sửa bài trực tiếp
  const handleEndLiveSession = async () => {
    if (!liveSession) return;
    if (confirm("Bạn có chắc chắn muốn kết thúc buổi sửa bài đố vui trực tiếp này không?")) {
      await endLiveReviewSession(liveSession);
      setLiveSession(null);
      setStudentLiveAnswers([]);
      alert("Đã kết thúc buổi sửa bài trực tiếp!");
    }
  };

  // Khởi tạo phiên đồng bộ nhẹ Laptop (TV) ↔ Điện thoại (quét thẻ Plickers, không tự khóa giờ)
  const handleStartPlickersRemoteSession = async (classId: string) => {
    const currentQuiz = quizzes.find(q => q.id === selectedQuizId);
    const chosenClass = classes.find(c => c.id === classId);
    const now = new Date();
    const end = new Date(now.getTime() + 4 * 60 * 60 * 1000);
    const newSession: LiveReviewSession = {
      id: `live_review_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      quizId: currentQuiz?.id || selectedQuizId || `plickers_${Date.now()}`,
      quizTitle: currentQuiz?.title || titleName,
      grade: currentQuiz?.grade || '12',
      academicYear: currentQuiz?.academicYear,
      targetClassIds: classId ? [classId] : [],
      targetClassNames: chosenClass ? [chosenClass.name] : ['Plickers'],
      startTime: now.toISOString(),
      endTime: end.toISOString(),
      status: 'active',
      currentQuestionIndex: currentIdx,
      timeLimitSeconds: 0,
      questionActivatedAt: now.toISOString(),
      activationId: `act_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      isQuestionLocked: false,
      showAnswer: false,
      showSolution: false,
      allowPracticeRetry: false,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };

    if (classId) {
      setLastPlickersClassId(classId);
      try {
        localStorage.setItem(PLICKERS_LAST_CLASS_KEY, classId);
      } catch {}
    }
    setStudentLiveAnswers([]);
    lastLocalQuestionChangeRef.current = Date.now();
    lastSeenSessionUpdatedAtRef.current = newSession.updatedAt || '';
    await saveLiveReviewSession(newSession);
    setLiveSession(newSession);
  };

  // Chuyển câu hỏi & Tự động đồng bộ câu hỏi sang màn hình học sinh / điện thoại quét thẻ
  const handleChangeQuestion = (newIdx: number) => {
    const clamped = Math.max(0, Math.min(Math.max(0, questions.length - 1), newIdx));
    lastLocalQuestionChangeRef.current = Date.now();
    lastLocalStatsChangeRef.current = Date.now();
    lastSeenShowStatsRef.current = false;
    lastSeenShowAnswerRef.current = false;
    lastSeenShowSolutionRef.current = false;
    setCurrentIdx(clamped);
    setStudentLiveAnswers([]);
    setShowCorrectAnswer(false);
    setShowSolution(false);
    setIsStatsModalOpen(false);
    setAiExplanation(null);
    if (liveSession) {
      const nextDuration = liveSession.timeLimitSeconds === 0 ? 0 : getQuestionDuration(clamped);
      activateLiveReviewQuestion(liveSession, clamped, nextDuration).then(updated => {
        lastSeenSessionUpdatedAtRef.current = updated.updatedAt || '';
        setLiveSession(updated);
      }).catch(() => {});
    }
  };

  // Current Question
  const currentQ = questions[currentIdx] || null;

  // Helper to render any stroke accurately on canvas
  const renderStroke = (ctx: CanvasRenderingContext2D, stroke: DrawingStroke) => {
    if (!stroke || !stroke.points || !Array.isArray(stroke.points) || stroke.points.length === 0) return;

    ctx.save();
    ctx.strokeStyle = stroke.color || '#ef4444';
    ctx.lineWidth = stroke.width || 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (stroke.tool === 'highlighter') {
      ctx.globalAlpha = 0.35;
      ctx.globalCompositeOperation = 'source-over';
    } else if (stroke.tool === 'eraser') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.lineWidth = (stroke.width || 1.5) * 4;
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1.0;
    }

    const p0 = stroke.points[0];
    if (!p0) {
      ctx.restore();
      return;
    }

    if (stroke.tool === 'pen' || stroke.tool === 'highlighter' || stroke.tool === 'eraser') {
      const isSinglePoint = stroke.points.length === 1 || (
        stroke.points.length === 2 && 
        Math.abs(stroke.points[0].x - stroke.points[1].x) < 1 && 
        Math.abs(stroke.points[0].y - stroke.points[1].y) < 1
      );

      if (isSinglePoint) {
        // Draw solid circular dot for quick taps / accent marks / dots so they never disappear
        ctx.beginPath();
        ctx.arc(p0.x, p0.y, Math.max(ctx.lineWidth / 2, 0.75), 0, Math.PI * 2);
        if (stroke.tool === 'eraser') {
          ctx.fill();
        } else {
          ctx.fillStyle = stroke.color || '#ef4444';
          ctx.fill();
        }
      } else {
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y);
        for (let i = 1; i < stroke.points.length; i++) {
          const pt = stroke.points[i];
          if (pt) ctx.lineTo(pt.x, pt.y);
        }
        ctx.stroke();
      }
    } else if (stroke.tool === 'line') {
      ctx.globalCompositeOperation = 'source-over';
      const start = stroke.points[0];
      const end = stroke.points[stroke.points.length - 1];
      if (start && end) {
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();
      }
    } else if (stroke.tool === 'arrow') {
      ctx.globalCompositeOperation = 'source-over';
      const start = stroke.points[0];
      const end = stroke.points[stroke.points.length - 1];
      if (start && end) {
        ctx.beginPath();
        ctx.moveTo(start.x, start.y);
        ctx.lineTo(end.x, end.y);
        ctx.stroke();

        // Arrow head
        const headlen = 14;
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const angle = Math.atan2(dy, dx);
        ctx.beginPath();
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(end.x - headlen * Math.cos(angle - Math.PI / 6), end.y - headlen * Math.sin(angle - Math.PI / 6));
        ctx.moveTo(end.x, end.y);
        ctx.lineTo(end.x - headlen * Math.cos(angle + Math.PI / 6), end.y - headlen * Math.sin(angle + Math.PI / 6));
        ctx.stroke();
      }
    } else if (stroke.tool === 'rect') {
      ctx.globalCompositeOperation = 'source-over';
      const start = stroke.points[0];
      const end = stroke.points[stroke.points.length - 1];
      if (start && end) {
        ctx.strokeRect(start.x, start.y, end.x - start.x, end.y - start.y);
      }
    } else if (stroke.tool === 'circle') {
      ctx.globalCompositeOperation = 'source-over';
      const start = stroke.points[0];
      const end = stroke.points[stroke.points.length - 1];
      if (start && end) {
        const rx = Math.abs(end.x - start.x) / 2;
        const ry = Math.abs(end.y - start.y) / 2;
        const cx = Math.min(start.x, end.x) + rx;
        const cy = Math.min(start.y, end.y) + ry;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx, ry, 0, 0, 2 * Math.PI);
        ctx.stroke();
      }
    } else if (stroke.tool === 'text' && stroke.text) {
      ctx.globalCompositeOperation = 'source-over';
      ctx.font = 'bold 18px sans-serif';
      ctx.fillStyle = stroke.color || '#ef4444';
      if (p0) ctx.fillText(stroke.text, p0.x, p0.y);
    }

    ctx.restore();
  };

  // Handle Canvas Resize and Redraw
  const redrawCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // Match canvas display size
    const parent = canvas.parentElement;
    if (parent) {
      if (canvas.width !== parent.clientWidth || canvas.height !== parent.clientHeight) {
        canvas.width = parent.clientWidth;
        canvas.height = parent.clientHeight;
      }
    }

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const strokes = (drawingsPerQuestion && drawingsPerQuestion[currentIdx]) ? drawingsPerQuestion[currentIdx] : [];
    if (!Array.isArray(strokes) || strokes.length === 0) return;

    strokes.forEach(stroke => {
      renderStroke(ctx, stroke);
    });
  }, [drawingsPerQuestion, currentIdx]);

  useEffect(() => {
    redrawCanvas();
  }, [currentIdx, drawingsPerQuestion, redrawCanvas]);

  // Window resize re-aligns canvas
  useEffect(() => {
    const handleResize = () => redrawCanvas();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [redrawCanvas]);

  // Handle Pointer Drawing Events
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch (err) {}

    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    setHoverCursorPos({ x, y });

    if (activeTool === 'laser') {
      return;
    }

    if (activeTool === 'text') {
      const userText = prompt('Nhập chữ/ghi chú muốn dán vào bảng:');
      if (userText && userText.trim()) {
        const newStroke: DrawingStroke = {
          id: `${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
          tool: 'text',
          color: penColor,
          width: penWidth,
          points: [{ x, y }],
          text: userText.trim()
        };
        setDrawingsPerQuestion(prev => ({
          ...prev,
          [currentIdx]: [...((prev && prev[currentIdx]) || []), newStroke]
        }));
      }
      return;
    }

    isDrawingRef.current = true;
    const stroke: DrawingStroke = {
      id: `${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      tool: activeTool,
      color: penColor,
      width: penWidth,
      points: [{ x, y }]
    };
    currentStrokeRef.current = stroke;

    // Immediate visual feedback on canvas
    const ctx = canvas.getContext('2d');
    if (ctx && (activeTool === 'pen' || activeTool === 'highlighter' || activeTool === 'eraser')) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = stroke.width;
      ctx.strokeStyle = stroke.color;
      if (activeTool === 'highlighter') {
        ctx.globalAlpha = 0.35;
        ctx.globalCompositeOperation = 'source-over';
      } else if (activeTool === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.lineWidth = stroke.width * 4;
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1.0;
      }
      ctx.beginPath();
      ctx.arc(x, y, Math.max(ctx.lineWidth / 2, 0.75), 0, Math.PI * 2);
      if (activeTool === 'eraser') {
        ctx.fill();
      } else {
        ctx.fillStyle = stroke.color;
        ctx.fill();
      }
      ctx.restore();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    setHoverCursorPos({ x, y });

    if (activeTool === 'laser') {
      return;
    }

    if (!isDrawingRef.current || !currentStrokeRef.current) return;

    const stroke = currentStrokeRef.current;
    const pts = stroke.points;
    const prevPt = pts[pts.length - 1];

    // Minimal distance threshold to avoid redundant duplicate points
    if (prevPt && Math.hypot(x - prevPt.x, y - prevPt.y) < 0.5) {
      return;
    }

    pts.push({ x, y });

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (stroke.tool === 'pen' || stroke.tool === 'highlighter' || stroke.tool === 'eraser') {
      // 0ms latency hardware-accelerated direct line segment rendering
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = stroke.width;
      ctx.strokeStyle = stroke.color;

      if (stroke.tool === 'highlighter') {
        ctx.globalAlpha = 0.35;
        ctx.globalCompositeOperation = 'source-over';
      } else if (stroke.tool === 'eraser') {
        ctx.globalCompositeOperation = 'destination-out';
        ctx.lineWidth = stroke.width * 4;
      } else {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1.0;
      }

      ctx.beginPath();
      if (prevPt) {
        ctx.moveTo(prevPt.x, prevPt.y);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      ctx.restore();
    } else {
      // For shapes (line, arrow, rect, circle), redraw saved strokes + preview
      redrawCanvas();
      renderStroke(ctx, stroke);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch (err) {}

    if (!isDrawingRef.current || !currentStrokeRef.current) {
      isDrawingRef.current = false;
      currentStrokeRef.current = null;
      return;
    }

    // Safely snapshot completed stroke BEFORE resetting ref
    const finishedStroke: DrawingStroke = {
      ...currentStrokeRef.current,
      points: [...currentStrokeRef.current.points]
    };

    // Ensure single points (fast tap, dots, accents) have at least two points or are clearly registered
    if (finishedStroke.points.length === 1) {
      const p0 = finishedStroke.points[0];
      finishedStroke.points.push({ x: p0.x + 0.1, y: p0.y + 0.1 });
    }

    isDrawingRef.current = false;
    currentStrokeRef.current = null;

    // Persist completed stroke to React state
    setDrawingsPerQuestion(prev => ({
      ...prev,
      [currentIdx]: [...((prev && prev[currentIdx]) || []), finishedStroke]
    }));

    // Clear redo stack on new stroke
    setRedoStackPerQuestion(prev => ({ ...prev, [currentIdx]: [] }));
  };

  // Undo / Redo
  const handleUndo = () => {
    setDrawingsPerQuestion(prev => {
      const currentList = (prev && prev[currentIdx]) ? prev[currentIdx] : [];
      if (!Array.isArray(currentList) || currentList.length === 0) return prev;
      const popped = currentList[currentList.length - 1];
      const nextList = currentList.slice(0, -1);

      setRedoStackPerQuestion(rPrev => ({
        ...rPrev,
        [currentIdx]: [...((rPrev && rPrev[currentIdx]) || []), popped]
      }));

      return { ...prev, [currentIdx]: nextList };
    });
  };

  const handleRedo = () => {
    setRedoStackPerQuestion(prev => {
      const currentRedo = (prev && prev[currentIdx]) ? prev[currentIdx] : [];
      if (!Array.isArray(currentRedo) || currentRedo.length === 0) return prev;
      const popped = currentRedo[currentRedo.length - 1];
      const nextRedo = currentRedo.slice(0, -1);

      setDrawingsPerQuestion(dPrev => ({
        ...dPrev,
        [currentIdx]: [...((dPrev && dPrev[currentIdx]) || []), popped]
      }));

      return { ...prev, [currentIdx]: nextRedo };
    });
  };

  const handleClearCanvas = () => {
    if (confirm('Xóa tất cả các ghi chú vẽ trên câu này?')) {
      setDrawingsPerQuestion(prev => ({ ...prev, [currentIdx]: [] }));
      setRedoStackPerQuestion(prev => ({ ...prev, [currentIdx]: [] }));
    }
  };

  // Upload File (PDF, Word, TXT, JSON)
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsLoadingFile(true);
    try {
      if (file.name.endsWith('.json')) {
        const text = await file.text();
        const parsed = safeJsonParse(text, []);
        const normBr = (s?: string) => typeof s === 'string'
          ? s.replace(/<br\s*\/?>\r?\n/gi, '\n').replace(/\r?\n<br\s*\/?>/gi, '\n').replace(/<br\s*\/?>/gi, '\n')
          : s;
        const normalizeQs = (arr: any[]) => arr.map((item: any) => ({
          ...item,
          context: item.context ? normBr(item.context) : item.context,
          text: normBr(item.text || ''),
          solution: item.solution ? normBr(item.solution) : item.solution,
          options: Array.isArray(item.options) ? item.options.map((o: any) => typeof o === 'string' ? normBr(o) : o) : item.options,
          correctAnswer: typeof item.correctAnswer === 'string' ? normBr(item.correctAnswer) : item.correctAnswer,
          subQuestions: Array.isArray(item.subQuestions)
            ? item.subQuestions.map((sq: any) => ({ ...sq, text: normBr(sq.text || '') }))
            : item.subQuestions,
        }));
        if (Array.isArray(parsed) && parsed.length > 0) {
          setQuestions(normalizeQs(parsed));
          setTitleName(file.name.replace('.json', ''));
          setSourceType('file');
          setCurrentIdx(0);
          setShowCorrectAnswer(false);
          setShowSolution(false);
          setAiExplanation(null);
        } else if (parsed?.questions && Array.isArray(parsed.questions)) {
          setQuestions(normalizeQs(parsed.questions));
          setTitleName(parsed.title || file.name.replace('.json', ''));
          setSourceType('file');
          setCurrentIdx(0);
          setShowCorrectAnswer(false);
          setShowSolution(false);
          setAiExplanation(null);
        } else {
          alert('File JSON không đúng cấu trúc đề thi');
        }
      } else if (file.type === 'application/pdf' || file.name.endsWith('.pdf')) {
        const base64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const res = reader.result as string;
            resolve(res.split(',')[1] || res);
          };
          reader.onerror = reject;
          reader.readAsDataURL(file);
        });
        const parsedQs = await parseQuestionsFromPDF(base64);
        if (parsedQs && parsedQs.length > 0) {
          setQuestions(parsedQs);
          setTitleName(file.name.replace('.pdf', ''));
          setSourceType('file');
          setCurrentIdx(0);
          setShowCorrectAnswer(false);
          setShowSolution(false);
          setAiExplanation(null);
        } else {
          alert('Không tìm thấy câu hỏi từ file PDF này');
        }
      } else if (file.name.toLowerCase().endsWith('.docx')) {
        const arrayBuffer = await file.arrayBuffer();
        const docxRes = await extractDocxWithImages(arrayBuffer);
        if (!docxRes.text.trim()) {
          alert('Không đọc được nội dung văn bản trong file Word (.docx) này.');
        } else {
          let parsedQs = await parseQuestionsFromText(docxRes.text, false);
          if (docxRes.images.length > 0 && parsedQs.length > 0) {
            const imgRes = await attachDocxImagesToQuestions(parsedQs, docxRes.text, docxRes.images);
            parsedQs = imgRes.questions;
          } else if (parsedQs.length > 0) {
            parsedQs = stripUnresolvedDocxTokens(parsedQs);
          }
          if (parsedQs && parsedQs.length > 0) {
            setQuestions(parsedQs);
            setTitleName(file.name.replace(/\.docx$/i, ''));
            setSourceType('file');
            setCurrentIdx(0);
            setShowCorrectAnswer(false);
            setShowSolution(false);
            setAiExplanation(null);
          } else {
            alert('Không trích xuất được câu hỏi từ file Word (.docx) này');
          }
        }
      } else {
        // Raw text
        const text = await file.text();
        const parsedQs = await parseQuestionsFromText(text);
        if (parsedQs && parsedQs.length > 0) {
          setQuestions(parsedQs);
          setTitleName(file.name);
          setSourceType('file');
          setCurrentIdx(0);
          setShowCorrectAnswer(false);
          setShowSolution(false);
          setAiExplanation(null);
        } else {
          alert('Không trích xuất được câu hỏi từ tệp tin');
        }
      }
    } catch (err) {
      console.error("Lỗi đọc file:", err);
      alert('Đã xảy ra lỗi khi bóc tách đề từ file này.');
    } finally {
      setIsLoadingFile(false);
      if (e.target) e.target.value = '';
    }
  };

  // Toggle Fullscreen
  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => {});
    } else {
      document.exitFullscreen().then(() => setIsFullscreen(false)).catch(() => {});
    }
  };

  // Download Current Slide Screenshot as PNG
  const handleDownloadSlide = () => {
    const canvas = canvasRef.current;
    const parent = containerRef.current;
    if (!canvas || !parent) return;

    // Create a composite canvas
    const exportCanvas = document.createElement('canvas');
    exportCanvas.width = parent.clientWidth;
    exportCanvas.height = parent.clientHeight;
    const ctx = exportCanvas.getContext('2d');
    if (!ctx) return;

    // Fill white background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);

    // Render HTML content via drawing or trigger canvas capture
    const imageUri = canvas.toDataURL('image/png');
    const link = document.createElement('a');
    link.download = `SuaBai_Cau_${currentIdx + 1}_${titleName.slice(0, 20)}.png`;
    link.href = imageUri;
    link.click();
  };

  // Generate AI Explanation / Solution notes
  const handleGenerateAiNotes = async () => {
    if (!currentQ) return;
    setIsGeneratingAi(true);
    setAiExplanation(null);

    try {
      const res = await generateSolutionForQuestionWithAI(currentQ, '12');
      if (res) {
        setAiExplanation(res);
      } else {
        setAiExplanation(`💡 **Phương pháp giải & Lưu ý cốt lõi:**\n• Xem xét kỹ dữ liệu đề bài đưa ra và đơn vị đo.\n• Áp dụng đúng công thức lý thuyết nền tảng.\n• Chú ý loại trừ các phương án gây nhiễu.`);
      }
    } catch (e) {
      setAiExplanation(`💡 **Lưu ý giảng bài:**\n- Hướng dẫn học sinh gạch chân từ khóa quan trọng trong câu hỏi.\n- Phân tích cẩn thận các phương án sai để tránh nhầm lẫn.`);
    } finally {
      setIsGeneratingAi(false);
    }
  };

  // Copy Question Text & Drawings info to Zalo
  const handleCopyZaloNotice = () => {
    if (!currentQ) return;
    const text = `📢 [GHI CHÚ SỬA BÀI - CÂU ${currentIdx + 1}]
━━━━━━━━━━━━━━━━━━━━
📝 Đề thi: ${titleName}
📌 Nội dung câu hỏi: ${currentQ.text}
${currentQ.options ? currentQ.options.map((opt, i) => `${String.fromCharCode(65 + i)}. ${opt}`).join('\n') : ''}
${currentQ.correctAnswer ? `✅ Đáp án đúng: ${currentQ.correctAnswer}` : ''}
${currentQ.solution ? `💡 Lời giải: ${currentQ.solution}` : ''}
━━━━━━━━━━━━━━━━━━━━
👉 Thầy/Cô chúc các em ôn tập tốt và ghi nhớ các dạng câu này!`;

    navigator.clipboard.writeText(text);
    setCopiedToast(true);
    setTimeout(() => setCopiedToast(false), 3000);
  };

  // Đảm bảo kết thúc buổi livestream an toàn khi đóng bảng
  const handleSafeClose = async () => {
    if (liveSession) {
      const confirmEnd = window.confirm("Bạn đang mở phiên sửa bài đố vui trực tiếp cho học sinh. Bạn có muốn kết thúc phiên trực tiếp này trước khi thoát không?");
      if (confirmEnd) {
        try {
          await endLiveReviewSession(liveSession);
          setLiveSession(null);
          setStudentLiveAnswers([]);
        } catch (e) {}
      }
    }
    if (onClose) onClose();
  };

  // Keyboard Navigation (ArrowLeft / ArrowRight)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        if (currentIdx < questions.length - 1) handleChangeQuestion(currentIdx + 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        if (currentIdx > 0) handleChangeQuestion(currentIdx - 1);
      } else if (e.key === 'Escape') {
        handleSafeClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentIdx, questions.length, onClose, liveSession, liveDurationPerQuestion]);

  return (
    <div 
      ref={containerRef}
      className="fixed inset-0 z-[100] flex flex-col bg-slate-950 text-slate-100 font-sans select-none overflow-hidden shadow-2xl animate-fade-in"
    >
      {/* ⚡ SLIM ALWAYS-VISIBLE MASTER BAR (CHỈ ~44px — BẬT/TẮT MENU ĐỘNG) */}
      <div className="bg-slate-950 border-b border-slate-800 px-2.5 sm:px-4 py-1.5 flex items-center justify-between gap-2 shrink-0 z-30">
        <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
          {onClose && (
            <button
              onClick={handleSafeClose}
              className="px-2.5 py-1 bg-rose-950/80 hover:bg-rose-900 border border-rose-800 text-rose-300 hover:text-white rounded-lg text-[11px] font-black uppercase flex items-center gap-1 transition cursor-pointer shrink-0"
              title="Thoát không gian sửa bài (phím ESC)"
            >
              <X className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Thoát</span>
            </button>
          )}

          {questions.length > 0 && (
            <span className="px-2 py-1 bg-slate-900 border border-slate-800 rounded-lg text-[11px] font-bold text-slate-200 whitespace-nowrap shrink-0">
              Câu {currentIdx + 1}/{questions.length}
            </span>
          )}

          {liveSession && (
            <button
              onClick={() => setShowLiveBar(v => !v)}
              className="flex items-center gap-1.5 bg-rose-950/90 hover:bg-rose-900 border border-rose-600/80 px-2 py-1 rounded-lg text-[11px] font-bold text-rose-200 cursor-pointer shrink-0"
              title="Bấm để bật/tắt thanh điều khiển Live"
            >
              <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping" />
              <span className="truncate max-w-[110px] sm:max-w-[200px]">
                {liveSession.targetClassNames.join(', ')} • {studentLiveAnswers.length} HS
              </span>
            </button>
          )}
        </div>

        {/* Dynamic Menu Panel Toggles */}
        <div className="flex items-center gap-1 sm:gap-1.5 overflow-x-auto no-scrollbar">
          {/* Quick 1-tap Scan & Stats shortcuts when menus are collapsed */}
          {!showTopMenu && (
            <button
              onClick={() => setIsPlickersScannerOpen(true)}
              disabled={!currentQ && !liveSession}
              className="px-2 py-1 bg-emerald-700 hover:bg-emerald-600 border border-emerald-500/80 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer disabled:opacity-40 shrink-0"
              title="Quét thẻ Plickers"
            >
              <ScanLine className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Quét thẻ</span>
            </button>
          )}
          {liveSession && !showLiveBar && (
            <button
              onClick={() => setIsStatsModalOpen(true)}
              className="px-2 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer shrink-0"
              title="Xem biểu đồ thống kê A/B/C/D"
            >
              <BarChart2 className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Thống kê</span>
            </button>
          )}

          <button
            onClick={() => setShowTopMenu(v => !v)}
            className={`px-2 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1 transition cursor-pointer shrink-0 ${
              showTopMenu
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white'
            }`}
            title={showTopMenu ? 'Ẩn thanh Đề & Chức năng' : 'Mở thanh Đề & Chức năng (Plickers, AI, cỡ chữ)'}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Đề &amp; Menu</span>
          </button>

          <button
            onClick={() => setShowDrawToolbar(v => !v)}
            className={`px-2 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1 transition cursor-pointer shrink-0 ${
              showDrawToolbar
                ? 'bg-red-600 border-red-500 text-white'
                : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white'
            }`}
            title={
              showDrawToolbar
                ? 'Tắt Bút vẽ để ẩn thanh công cụ và cuộn trang mượt bằng chuột/cảm ứng'
                : 'Bật thanh Bút vẽ để viết / khoanh trực tiếp lên câu hỏi'
            }
          >
            <Pencil className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{showDrawToolbar ? 'Đang vẽ' : 'Bút vẽ'}</span>
          </button>

          {liveSession && (
            <button
              onClick={() => setShowLiveBar(v => !v)}
              className={`px-2 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1 transition cursor-pointer shrink-0 ${
                showLiveBar
                  ? 'bg-rose-600 border-rose-500 text-white'
                  : 'bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800 hover:text-white'
              }`}
              title={showLiveBar ? 'Ẩn thanh Live' : 'Mở thanh Live'}
            >
              <Radio className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Live</span>
            </button>
          )}

          <button
            onClick={toggleAllPanels}
            className="px-2 py-1 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-amber-300 rounded-lg text-[11px] font-bold flex items-center gap-1 transition cursor-pointer shrink-0"
            title={anySecondaryPanelOpen ? 'Thu gọn toàn bộ menu để tối đa vùng xem câu hỏi' : 'Mở lại các thanh menu'}
          >
            {anySecondaryPanelOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{anySecondaryPanelOpen ? 'Thu gọn' : 'Mở menu'}</span>
          </button>

          <button
            onClick={toggleFullscreen}
            className="p-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-lg text-slate-300 hover:text-white transition cursor-pointer shrink-0"
            title={isFullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình trình chiếu'}
          >
            {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {/* 🔴 COLLAPSIBLE TOP TOOLBAR: SOURCE, PLICKERS, AI & DISPLAY OPTIONS */}
      {showTopMenu && (
      <div className="bg-slate-950/95 border-b border-slate-800 px-3 sm:px-4 py-2 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-2 shrink-0 z-20">
        {/* Left: Source Picker */}
        <div className="flex items-center gap-2 sm:gap-3 flex-wrap min-w-0">
          <div className="hidden sm:flex items-center gap-1.5 bg-slate-900 border border-slate-800 rounded-xl px-2.5 py-1">
            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            <span className="text-[11px] font-black uppercase tracking-wider text-amber-300">Sửa Bài</span>
          </div>

          {/* Source Tabs */}
          <div className="hidden md:flex items-center bg-slate-900 p-1 rounded-xl border border-slate-800 text-xs font-medium">
            <button
              onClick={() => setSourceType('quiz')}
              className={`px-3 py-1 rounded-lg flex items-center gap-1.5 transition ${
                sourceType === 'quiz' ? 'bg-blue-600 text-white font-semibold shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" /> Đề từ hệ thống
            </button>
            <button
              onClick={() => setSourceType('file')}
              className={`px-3 py-1 rounded-lg flex items-center gap-1.5 transition ${
                sourceType === 'file' ? 'bg-blue-600 text-white font-semibold shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <FileUp className="w-3.5 h-3.5" /> Tải tệp (PDF/Word)
            </button>
            <button
              onClick={() => setSourceType('bank')}
              className={`px-3 py-1 rounded-lg flex items-center gap-1.5 transition ${
                sourceType === 'bank' ? 'bg-blue-600 text-white font-semibold shadow' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Database className="w-3.5 h-3.5" /> Ngân hàng câu
            </button>
          </div>

          {/* Quiz Selector Dropdown */}
          {sourceType === 'quiz' && (
            <select
              value={selectedQuizId}
              onChange={(e) => setSelectedQuizId(e.target.value)}
              className="bg-slate-900 border border-slate-700 text-slate-200 text-xs rounded-xl px-2.5 sm:px-3 py-1.5 flex-1 min-w-[140px] max-w-full sm:max-w-[260px] lg:max-w-[320px] truncate focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              {quizzes.length === 0 ? (
                <option value="">Chưa có đề thi nào</option>
              ) : (
                quizzes.map(q => (
                  <option key={q.id} value={q.id}>
                    [{q.grade ? `K${q.grade}` : 'Chung'}] {q.title} ({q.questionCount ?? q.questions?.length ?? 0} câu)
                  </option>
                ))
              )}
            </select>
          )}

          {/* File Upload Input */}
          {sourceType === 'file' && (
            <label className="cursor-pointer bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold px-3 py-1.5 rounded-xl flex items-center gap-1.5 transition shadow">
              <FileUp className="w-4 h-4" />
              <span>{isLoadingFile ? 'Đang đọc file...' : 'Chọn file PDF / Word / JSON'}</span>
              <input 
                type="file" 
                accept=".pdf,.doc,.docx,.txt,.json" 
                onChange={handleFileUpload} 
                className="hidden" 
                disabled={isLoadingFile}
              />
            </label>
          )}
        </div>

        {/* Right Controls: Question Navigation & Display Options (always visible / wrappable on phones) */}
        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap w-full xl:w-auto">
          {/* Live Review Button / Status */}
          {liveSession ? (
            <div className="flex items-center gap-1.5 bg-rose-950/90 border border-rose-600 px-2.5 py-1.5 rounded-xl shadow-lg shadow-rose-950/40 shrink-0">
              <span className="w-2 h-2 rounded-full bg-rose-500 animate-ping"></span>
              <span className="text-[11px] sm:text-xs font-black uppercase text-rose-300 truncate max-w-[160px] sm:max-w-none">
                Live: {liveSession.targetClassNames.join(', ')}
              </span>
            </div>
          ) : (
            <button
              onClick={() => setIsLiveSetupOpen(true)}
              className="px-2.5 sm:px-3 py-1.5 bg-gradient-to-r from-rose-600 to-amber-600 hover:from-rose-500 hover:to-amber-500 text-white rounded-xl text-xs font-black uppercase flex items-center gap-1.5 transition shadow-lg shadow-rose-600/30 cursor-pointer shrink-0"
              title="Phát sóng buổi sửa bài đố vui trực tiếp cho các lớp"
            >
              <Radio className="w-3.5 h-3.5 text-white animate-pulse" />
              <span className="sm:hidden">Phát Live</span>
              <span className="hidden sm:inline">Sửa bài đố vui trực tiếp</span>
            </button>
          )}

          {/* Plickers Card Tools (Scan, Phone Remote QR & Print) — always visible with text on phones */}
          <button
            onClick={() => setIsPlickersScannerOpen(true)}
            disabled={!currentQ && !liveSession}
            className="px-2.5 sm:px-3 py-1.5 bg-emerald-700 hover:bg-emerald-600 border border-emerald-500/80 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition shadow cursor-pointer disabled:opacity-40 shrink-0"
            title="Quét thẻ giơ tay kiểu Plickers bằng camera để thống kê A, B, C, D ngay trên lớp"
          >
            <ScanLine className="w-3.5 h-3.5 text-emerald-200" />
            <span className="sm:hidden">Quét thẻ</span>
            <span className="hidden sm:inline">Quét thẻ Plickers</span>
            {!liveSession && studentLiveAnswers.length > 0 && (
              <span className="bg-white/20 px-1.5 py-0.2 rounded text-[10px] font-black">{studentLiveAnswers.length}</span>
            )}
          </button>

          <button
            onClick={() => setIsPlickersRemoteOpen(true)}
            disabled={!currentQ && !liveSession}
            className="px-2.5 py-1.5 bg-sky-800 hover:bg-sky-700 border border-sky-500/70 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer disabled:opacity-40 shrink-0"
            title="Hiện mã QR kết nối điện thoại quét thẻ đồng bộ trực tiếp với Laptop/TV"
          >
            <Smartphone className="w-3.5 h-3.5 text-sky-200" />
            <span className="sm:hidden">QR ĐT</span>
            <span className="hidden sm:inline">Kết nối ĐT</span>
          </button>

          <button
            onClick={() => {
              const preferred = lastPlickersClassId && lastPlickersClassId !== '__blank__'
                ? lastPlickersClassId
                : (liveSession?.targetClassIds?.[0] || classes[0]?.id);
              setPlickersPrintClassId(preferred);
              setIsPlickersPrintOpen(true);
            }}
            className="px-2.5 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-emerald-300 hover:text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition cursor-pointer shrink-0"
            title="In bộ thẻ vuông Plickers A/B/C/D cho lớp học"
          >
            <QrCode className="w-3.5 h-3.5" />
            <span>In thẻ</span>
          </button>

          {/* AI Phân Tích Bẫy Button */}
          <button
            onClick={handleGenerateAiNotes}
            disabled={isGeneratingAi || !currentQ}
            className="px-3 py-1.5 bg-purple-900/90 hover:bg-purple-800 border border-purple-600 text-purple-200 hover:text-white rounded-xl text-xs font-bold flex items-center gap-1.5 transition shadow disabled:opacity-40 cursor-pointer"
            title="Bấm để AI phân tích phương pháp giải & các bẫy học sinh dễ sai"
          >
            <Sparkles className="w-3.5 h-3.5 text-purple-300 animate-pulse" />
            <span className="hidden sm:inline">{isGeneratingAi ? 'AI đang phân tích...' : 'AI Phân Tích Bẫy'}</span>
          </button>

          {/* Answer Toggle */}
          <button
            onClick={() => setShowCorrectAnswer(!showCorrectAnswer)}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
              showCorrectAnswer 
                ? 'bg-emerald-950/80 text-emerald-300 border-emerald-700' 
                : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
            }`}
            title={showCorrectAnswer ? 'Nhấn để ẩn đáp án đúng' : 'Nhấn để hiển thị đáp án đúng'}
          >
            {showCorrectAnswer ? <EyeOff className="w-3.5 h-3.5 text-emerald-400" /> : <Eye className="w-3.5 h-3.5 text-emerald-400" />}
            <span className="hidden sm:inline">{showCorrectAnswer ? 'Ẩn đáp án' : 'Hiện đáp án'}</span>
          </button>

          {/* Solution Toggle */}
          <button
            onClick={() => setShowSolution(!showSolution)}
            className={`px-2.5 py-1.5 rounded-xl border text-xs font-medium flex items-center gap-1.5 transition cursor-pointer ${
              showSolution 
                ? 'bg-amber-950/80 text-amber-300 border-amber-700' 
                : 'bg-slate-900 text-slate-400 border-slate-800 hover:text-white'
            }`}
            title={showSolution ? 'Nhấn để ẩn lời giải chi tiết' : 'Nhấn để hiển thị lời giải chi tiết'}
          >
            {showSolution ? <EyeOff className="w-3.5 h-3.5 text-amber-400" /> : <Eye className="w-3.5 h-3.5 text-amber-400" />}
            <span className="hidden sm:inline">{showSolution ? 'Ẩn lời giải' : 'Hiện lời giải'}</span>
          </button>

          {/* Text Size Switcher */}
          <div className="flex items-center bg-slate-900 border border-slate-800 rounded-xl p-0.5 text-xs text-slate-300">
            <button 
              onClick={() => setFontSize('normal')}
              className={`px-2 py-1 rounded-lg ${fontSize === 'normal' ? 'bg-slate-700 text-white font-bold' : 'hover:bg-slate-800'}`}
              title="Cỡ chữ vừa"
            >
              A
            </button>
            <button 
              onClick={() => setFontSize('large')}
              className={`px-2 py-1 rounded-lg ${fontSize === 'large' ? 'bg-slate-700 text-white font-bold' : 'hover:bg-slate-800'}`}
              title="Cỡ chữ to"
            >
              A+
            </button>
            <button 
              onClick={() => setFontSize('xlarge')}
              className={`px-2 py-1 rounded-lg ${fontSize === 'xlarge' ? 'bg-slate-700 text-white font-bold' : 'hover:bg-slate-800'}`}
              title="Cỡ chữ rất to (Cho Máy Chiếu)"
            >
              A++
            </button>
          </div>

          {/* Hide Top Menu Button */}
          <button
            onClick={() => setShowTopMenu(false)}
            className="px-2 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700 rounded-xl text-slate-400 hover:text-white transition text-xs font-semibold flex items-center gap-1 cursor-pointer shrink-0"
            title="Ẩn thanh Đề & Menu để rộng màn hình"
          >
            <ChevronUp className="w-3.5 h-3.5" />
            <span className="hidden lg:inline">Ẩn</span>
          </button>
        </div>
      </div>
      )}

      {/* 🟢 COLLAPSIBLE SECONDARY TOOLBAR: INTERACTIVE DRAWING TOOLS BAR */}
      {showDrawToolbar && (
      <div className="bg-slate-950/90 backdrop-blur border-b border-slate-800/80 px-4 py-1.5 flex items-center justify-between gap-2 overflow-x-auto shrink-0 z-20">
        {/* Drawing Tools Selector */}
        <div className="flex items-center gap-1">
          <span className="text-[11px] font-bold uppercase text-slate-500 mr-1 hidden lg:inline">Công cụ vẽ:</span>
          
          <button
            onClick={() => setActiveTool('pen')}
            className={`p-2 rounded-xl flex items-center gap-1.5 text-xs font-semibold transition ${
              activeTool === 'pen' ? 'bg-red-600 text-white shadow-lg shadow-red-600/30 ring-2 ring-red-400' : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
            }`}
            title="Bút vẽ tự do"
          >
            <Pencil className="w-4 h-4" />
            <span className="hidden md:inline">Bút vẽ</span>
          </button>

          <button
            onClick={() => setActiveTool('highlighter')}
            className={`p-2 rounded-xl flex items-center gap-1.5 text-xs font-semibold transition ${
              activeTool === 'highlighter' ? 'bg-amber-500 text-slate-950 shadow-lg shadow-amber-500/30 ring-2 ring-amber-300' : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
            }`}
            title="Bút tô sáng (Dạ quang)"
          >
            <Highlighter className="w-4 h-4" />
            <span className="hidden md:inline">Tô sáng</span>
          </button>

          <button
            onClick={() => setActiveTool('laser')}
            className={`p-2 rounded-xl flex items-center gap-1.5 text-xs font-semibold transition ${
              activeTool === 'laser' ? 'bg-rose-500 text-white shadow-lg shadow-rose-500/30 ring-2 ring-rose-300 animate-pulse' : 'bg-slate-900 text-slate-300 hover:bg-slate-800'
            }`}
            title="Đèn Laser chỉ điểm"
          >
            <span className="w-2.5 h-2.5 bg-rose-400 rounded-full animate-ping"></span>
            <span className="hidden md:inline">Đèn Laser</span>
          </button>

          <div className="w-px h-5 bg-slate-800 my-auto mx-1"></div>

          <button
            onClick={() => setActiveTool('line')}
            className={`p-1.5 rounded-lg text-xs font-medium transition ${
              activeTool === 'line' ? 'bg-blue-600 text-white' : 'bg-slate-900 text-slate-400 hover:text-white'
            }`}
            title="Thước kẻ đường thẳng"
          >
            /
          </button>

          <button
            onClick={() => setActiveTool('arrow')}
            className={`p-1.5 rounded-lg text-xs font-medium transition ${
              activeTool === 'arrow' ? 'bg-blue-600 text-white' : 'bg-slate-900 text-slate-400 hover:text-white'
            }`}
            title="Mũi tên chỉ hướng"
          >
            <ArrowRight className="w-4 h-4" />
          </button>

          <button
            onClick={() => setActiveTool('rect')}
            className={`p-1.5 rounded-lg text-xs font-medium transition ${
              activeTool === 'rect' ? 'bg-blue-600 text-white' : 'bg-slate-900 text-slate-400 hover:text-white'
            }`}
            title="Khung chữ nhật"
          >
            <Square className="w-4 h-4" />
          </button>

          <button
            onClick={() => setActiveTool('circle')}
            className={`p-1.5 rounded-lg text-xs font-medium transition ${
              activeTool === 'circle' ? 'bg-blue-600 text-white' : 'bg-slate-900 text-slate-400 hover:text-white'
            }`}
            title="Hình tròn / OVAL"
          >
            <Circle className="w-4 h-4" />
          </button>

          <button
            onClick={() => setActiveTool('text')}
            className={`p-1.5 rounded-lg text-xs font-medium transition ${
              activeTool === 'text' ? 'bg-blue-600 text-white' : 'bg-slate-900 text-slate-400 hover:text-white'
            }`}
            title="Dán chữ/Ghi chú lên bảng"
          >
            <Type className="w-4 h-4" />
          </button>

          <button
            onClick={() => setActiveTool('eraser')}
            className={`p-1.5 rounded-lg text-xs font-medium transition ${
              activeTool === 'eraser' ? 'bg-slate-700 text-amber-300 ring-2 ring-amber-400' : 'bg-slate-900 text-slate-400 hover:text-white'
            }`}
            title="Tẩy xóa nét vẽ"
          >
            <Eraser className="w-4 h-4" />
          </button>
        </div>

        {/* Color Palette & Stroke Width */}
        <div className="flex items-center gap-2">
          {/* Colors */}
          <div className="flex items-center gap-1 bg-slate-900 border border-slate-800 p-1 rounded-xl">
            {[
              { color: '#ef4444', name: 'Đỏ' },
              { color: '#f97316', name: 'Cam' },
              { color: '#facc15', name: 'Vàng' },
              { color: '#10b981', name: 'Xanh lá' },
              { color: '#06b6d4', name: 'Xanh ngọc' },
              { color: '#3b82f6', name: 'Xanh dương' },
              { color: '#ec4899', name: 'Hồng' },
              { color: '#ffffff', name: 'Trắng' },
              { color: '#000000', name: 'Đen' }
            ].map(({ color: c, name }) => (
              <button
                key={c}
                onClick={() => setPenColor(c)}
                title={`Màu ${name}`}
                className={`w-5 h-5 rounded-full border border-slate-700 transition transform ${
                  penColor === c ? 'scale-125 ring-2 ring-white shadow-md' : 'opacity-70 hover:opacity-100'
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>

          {/* Pen Width */}
          <div className="hidden sm:flex items-center gap-1 bg-slate-900 border border-slate-800 p-1 rounded-xl text-xs text-slate-300">
            {[0.75, 1, 1.5, 2, 4, 8].map(w => (
              <button
                key={w}
                onClick={() => setPenWidth(w)}
                className={`px-2 py-0.5 rounded-md font-mono ${penWidth === w ? 'bg-blue-600 text-white font-bold' : 'hover:bg-slate-800'}`}
              >
                {w}px
              </button>
            ))}
          </div>

          <div className="w-px h-5 bg-slate-800 my-auto mx-0.5"></div>

          {/* Action Tools: Undo, Redo, Clear */}
          <div className="flex items-center gap-1">
            <button
              onClick={handleUndo}
              disabled={!(drawingsPerQuestion[currentIdx] && drawingsPerQuestion[currentIdx].length > 0)}
              className="p-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-lg text-slate-300 disabled:opacity-30 transition"
              title="Hoàn tác (Undo)"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={handleRedo}
              disabled={!(redoStackPerQuestion[currentIdx] && redoStackPerQuestion[currentIdx].length > 0)}
              className="p-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-lg text-slate-300 disabled:opacity-30 transition"
              title="Làm lại (Redo)"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={handleClearCanvas}
              className="p-1.5 bg-rose-950/80 hover:bg-rose-900 border border-rose-800/80 text-rose-300 rounded-lg text-xs font-semibold flex items-center gap-1 transition"
              title="Xóa tất cả vẽ trên câu này"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">Xóa vẽ</span>
            </button>

            {/* Download Screenshot */}
            <button
              onClick={handleDownloadSlide}
              className="p-1.5 bg-blue-600 hover:bg-blue-500 text-white rounded-lg text-xs font-semibold flex items-center gap-1 transition shadow"
              title="Chụp ảnh slide sửa bài"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Tải ảnh slide</span>
            </button>

            {/* Copy Zalo Notice */}
            <button
              onClick={handleCopyZaloNotice}
              className="p-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-semibold flex items-center gap-1 transition shadow"
              title="Copy tóm tắt câu này dán Zalo"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Gửi Zalo</span>
            </button>
            <button
              onClick={() => setShowDrawToolbar(false)}
              className="p-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-400 hover:text-white rounded-lg text-xs font-semibold flex items-center gap-1 transition cursor-pointer shrink-0"
              title="Ẩn thanh bút vẽ & chuyển sang chế độ cuộn trang"
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
      )}

      {/* Copy Zalo Toast Notification */}
      {copiedToast && (
        <div className="absolute top-14 right-6 z-50 bg-emerald-500 text-slate-950 font-bold text-xs px-4 py-2 rounded-xl shadow-2xl flex items-center gap-2 animate-bounce">
          <Check className="w-4 h-4" /> Đã copy tóm tắt câu hỏi vào Khay nhớ tạm (Zalo)!
        </div>
      )}

      {/* 🔴 COLLAPSIBLE LIVE BROADCAST CONTROL BAR (BĂNG ĐIỀU KHIỂN ĐỐ VUI TRỰC TIẾP) */}
      {liveSession && showLiveBar && (
        <div className="bg-gradient-to-r from-rose-950 via-slate-900 to-amber-950 border-b border-rose-800/80 px-3 sm:px-4 py-2 flex items-center justify-between gap-2 flex-wrap shrink-0 z-20 shadow-xl">
          {/* Status info */}
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-2 bg-rose-900/70 border border-rose-600 px-3 py-1 rounded-xl text-white">
              <Radio className="w-4 h-4 text-rose-400 animate-pulse" />
              <span className="text-xs font-black uppercase tracking-wider">
                {liveSession.timeLimitSeconds <= 0 ? 'ĐỒNG BỘ PLICKERS:' : 'ĐỐ VUI TRỰC TIẾP:'}{' '}
                <span className="text-amber-300">{liveSession.targetClassNames.join(', ')}</span>
              </span>
            </div>

            {/* Countdown timer for question */}
            <div className={`flex items-center gap-1.5 px-3 py-1 rounded-xl border font-mono font-bold text-xs ${
              liveSession.isQuestionLocked 
                ? 'bg-slate-800 border-slate-700 text-slate-400' 
                : liveSession.timeLimitSeconds <= 0
                  ? 'bg-emerald-950 border-emerald-600 text-emerald-300'
                  : questionCountdown <= 10 
                    ? 'bg-rose-900/90 border-rose-500 text-rose-200 animate-bounce' 
                    : 'bg-emerald-950 border-emerald-600 text-emerald-300'
            }`}>
              <Clock className="w-3.5 h-3.5" />
              <span>
                {liveSession.isQuestionLocked
                  ? 'ĐÃ KHÓA CÂU'
                  : liveSession.timeLimitSeconds <= 0
                    ? 'Mở tự do'
                    : `${questionCountdown}s`}
              </span>
            </div>

            {/* Submissions count */}
            <div className="flex items-center gap-1.5 bg-blue-950/80 border border-blue-700 px-2.5 py-1 rounded-xl text-blue-300 text-xs font-bold">
              <Users className="w-3.5 h-3.5 text-blue-400" />
              <span>{studentLiveAnswers.length} HS đã nộp</span>
            </div>
          </div>

          {/* Live Action Buttons */}
          <div className="flex items-center gap-2 flex-wrap">
            {/* Activate question button */}
            <button
              onClick={() => handleActivateQuestion(getQuestionDuration(currentIdx))}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-md shadow-emerald-600/30 transition cursor-pointer"
              title="Kích hoạt câu này trên màn hình học sinh và bắt đầu đếm ngược"
            >
              <Zap className="w-3.5 h-3.5 text-yellow-300 animate-pulse" />
              <span>
                Kích hoạt câu ({getQuestionDuration(currentIdx)}s{customDurationsPerQuestion[currentIdx] !== undefined ? ' riêng' : ''})
              </span>
            </button>

            {/* Extend timer +30s */}
            {!liveSession.isQuestionLocked && (
              <button
                onClick={() => handleExtendQuestionTimer(30)}
                className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-200 rounded-xl text-xs font-semibold flex items-center gap-1 transition cursor-pointer"
                title="Cộng thêm 30 giây cho học sinh trả lời"
              >
                <span>+30s</span>
              </button>
            )}

            {/* Lock Question */}
            {!liveSession.isQuestionLocked ? (
              <button
                onClick={handleLockQuestion}
                className="px-3 py-1.5 bg-amber-600 hover:bg-amber-500 text-slate-950 font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-md transition cursor-pointer"
                title="Khóa ngay không nhận câu trả lời nữa"
              >
                <SquareIcon className="w-3.5 h-3.5" />
                <span>Khóa nhận bài</span>
              </button>
            ) : (
              <span className="text-[11px] bg-slate-800 text-slate-400 px-2.5 py-1 rounded-xl border border-slate-700 font-semibold">
                🔒 Đã khóa câu
              </span>
            )}

            {/* View Live Stats Modal */}
            <button
              onClick={() => setIsStatsModalOpen(true)}
              className="px-3 py-1.5 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-lg shadow-blue-600/30 transition cursor-pointer"
              title="Mở biểu đồ thống kê tỉ lệ A, B, C, D của học sinh"
            >
              <BarChart2 className="w-3.5 h-3.5 text-cyan-300" />
              <span>Thống kê kết quả ({studentLiveAnswers.length})</span>
            </button>

            {/* Quick Plickers Card Scan & QR Remote inside Live Bar */}
            <button
              onClick={() => setIsPlickersScannerOpen(true)}
              disabled={!currentQ}
              className="px-2.5 py-1.5 bg-emerald-700 hover:bg-emerald-600 border border-emerald-500 text-white font-bold rounded-xl text-xs flex items-center gap-1.5 transition cursor-pointer disabled:opacity-40"
              title="Mở camera quét thẻ Plickers cho câu hỏi này"
            >
              <ScanLine className="w-3.5 h-3.5 text-emerald-200" />
              <span>Quét thẻ</span>
            </button>

            <button
              onClick={() => setIsPlickersRemoteOpen(true)}
              className="px-2.5 py-1.5 bg-sky-800 hover:bg-sky-700 border border-sky-500 text-white font-bold rounded-xl text-xs flex items-center gap-1.5 transition cursor-pointer"
              title="Hiện mã QR kết nối điện thoại quét thẻ đồng bộ với Laptop"
            >
              <Smartphone className="w-3.5 h-3.5 text-sky-200" />
              <span>QR ĐT</span>
            </button>

            {/* Reveal Answer to Students */}
            <button
              onClick={() => handleToggleAnswerForStudents(!liveSession.showAnswer)}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border transition flex items-center gap-1 cursor-pointer ${
                liveSession.showAnswer
                  ? 'bg-emerald-900 border-emerald-600 text-emerald-200'
                  : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
              }`}
              title="Bật/tắt hiện đáp án đúng cho học sinh"
            >
              {liveSession.showAnswer ? <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" /> : <EyeOff className="w-3.5 h-3.5" />}
              <span>{liveSession.showAnswer ? 'HS thấy đáp án' : 'Hiện đáp án cho HS'}</span>
            </button>

            {/* Reveal Solution to Students */}
            <button
              onClick={() => handleToggleSolutionForStudents(!liveSession.showSolution)}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-bold border transition flex items-center gap-1 cursor-pointer ${
                liveSession.showSolution
                  ? 'bg-amber-900 border-amber-600 text-amber-200'
                  : 'bg-slate-800 border-slate-700 text-slate-300 hover:bg-slate-700'
              }`}
              title="Bật/tắt hiện lời giải chi tiết cho học sinh"
            >
              <Eye className="w-3.5 h-3.5 text-amber-400" />
              <span>{liveSession.showSolution ? 'HS thấy lời giải' : 'Hiện lời giải cho HS'}</span>
            </button>

            {/* End Live Broadcast */}
            <button
              onClick={handleEndLiveSession}
              className="px-2.5 py-1.5 bg-rose-950 hover:bg-rose-900 border border-rose-700 text-rose-300 hover:text-white rounded-xl text-xs font-semibold flex items-center gap-1 transition cursor-pointer"
              title="Dừng và đóng phiên đố vui trực tiếp"
            >
              <X className="w-3.5 h-3.5" />
              <span>Dừng phát</span>
            </button>
            {/* Collapse Live Bar (keeps session running!) */}
            <button
              onClick={() => setShowLiveBar(false)}
              className="px-2 py-1.5 bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 hover:text-white rounded-xl text-xs font-semibold flex items-center gap-1 transition cursor-pointer"
              title="Thu gọn thanh Live (phiên vẫn đang chạy)"
            >
              <ChevronUp className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* 🟡 MAIN CONTENT WORKSPACE: SIDEBAR & CANVAS ARENA */}
      <div className="flex-1 min-h-0 flex overflow-hidden relative">
        {/* LEFT SIDEBAR: QUESTION LIST & SELECTOR */}
        <div 
          className={`bg-slate-950 border-r border-slate-800 flex flex-col min-h-0 transition-all duration-300 z-10 shrink-0 ${
            sidebarOpen ? 'w-64 sm:w-72' : 'w-12'
          }`}
        >
          {/* Sidebar Header */}
          <div className="p-3 border-b border-slate-800 flex items-center justify-between">
            {sidebarOpen ? (
              <div className="flex items-center justify-between w-full">
                <span className="text-xs font-extrabold uppercase text-slate-400 tracking-wider truncate">
                  Danh sách ({questions.length} câu)
                </span>
                <button
                  onClick={() => setSidebarOpen(false)}
                  className="p-1 text-slate-400 hover:text-white rounded-lg"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => setSidebarOpen(true)}
                className="p-1 text-slate-400 hover:text-white rounded-lg mx-auto"
                title="Mở danh sách câu"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Default & Custom Timer Subheader */}
          {sidebarOpen && questions.length > 0 && (
            <div className="px-3 py-2 bg-slate-900/70 border-b border-slate-800/80 flex items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-1.5 text-slate-400">
                <Clock className="w-3 h-3 text-amber-400 shrink-0" />
                <span className="font-semibold">Mặc định:</span>
                <select
                  value={liveDurationPerQuestion}
                  onChange={e => setLiveDurationPerQuestion(Number(e.target.value))}
                  className="bg-slate-950 border border-slate-700 text-amber-300 font-bold rounded-md px-1.5 py-0.5 text-[11px] focus:outline-none focus:border-blue-500 cursor-pointer"
                  title="Thời gian mặc định cho các câu chưa đặt thời gian riêng"
                >
                  <option value={30}>30s</option>
                  <option value={45}>45s</option>
                  <option value={60}>60s</option>
                  <option value={90}>90s</option>
                  <option value={120}>120s</option>
                  <option value={180}>180s</option>
                  <option value={240}>240s</option>
                  <option value={300}>300s</option>
                </select>
              </div>
              {Object.keys(customDurationsPerQuestion).length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setCustomDurationsPerQuestion({});
                    setEditingTimeIdx(null);
                    if (selectedQuizId) {
                      try { localStorage.removeItem(`eduquiz_live_custom_times_${selectedQuizId}`); } catch (e) {}
                    }
                  }}
                  className="text-[10px] text-amber-400 hover:text-amber-300 underline font-semibold cursor-pointer shrink-0"
                  title="Đặt tất cả câu về thời gian mặc định"
                >
                  {Object.keys(customDurationsPerQuestion).length} câu riêng • Xóa
                </button>
              )}
            </div>
          )}

          {/* Question Grid List */}
          {sidebarOpen && (
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {isLoadingQuiz ? (
                <div className="text-center py-12 text-slate-400 text-xs flex flex-col items-center justify-center gap-2">
                  <Loader2 className="w-6 h-6 animate-spin text-blue-500" />
                  <span>Đang tải danh sách câu hỏi...</span>
                </div>
              ) : questions.length === 0 ? (
                <div className="text-center py-10 text-slate-500 text-xs">
                  Chưa có câu hỏi nào.
                  <br />
                  Vui lòng chọn đề hoặc tải tệp PDF/Word.
                </div>
              ) : (
                questions.map((q, idx) => {
                  const isCurrent = idx === currentIdx;
                  const hasDrawing = (drawingsPerQuestion[idx] || []).length > 0;
                  const customSec = customDurationsPerQuestion[idx];
                  const effectiveSec = customSec ?? liveDurationPerQuestion;
                  const hasCustomDuration = customSec !== undefined;
                  const isEditingThisTime = editingTimeIdx === idx;

                  return (
                    <div
                      key={q.id || idx}
                      role="button"
                      tabIndex={0}
                      onClick={() => handleChangeQuestion(idx)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleChangeQuestion(idx);
                        }
                      }}
                      className={`w-full text-left p-2.5 rounded-xl border transition cursor-pointer ${
                        isCurrent 
                          ? 'bg-blue-900/60 border-blue-500 text-white shadow-lg shadow-blue-900/40 ring-1 ring-blue-400' 
                          : 'bg-slate-900/80 border-slate-800/80 text-slate-300 hover:bg-slate-850 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-start gap-2.5">
                        <div className={`w-7 h-7 rounded-lg flex items-center justify-center font-bold text-xs shrink-0 ${
                          isCurrent ? 'bg-blue-500 text-white' : 'bg-slate-800 text-slate-300'
                        }`}>
                          {idx + 1}
                        </div>

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1 flex-wrap mb-1">
                            {q.type === 'mcq' && (
                              <span className="text-[10px] bg-sky-950 text-sky-300 border border-sky-800 px-1.5 py-0.2 rounded font-mono">
                                Trắc nghiệm
                              </span>
                            )}
                            {q.type === 'group-tf' && (
                              <span className="text-[10px] bg-purple-950 text-purple-300 border border-purple-800 px-1.5 py-0.2 rounded font-mono">
                                Đúng/Sai
                              </span>
                            )}
                            {q.type === 'short' && (
                              <span className="text-[10px] bg-amber-950 text-amber-300 border border-amber-800 px-1.5 py-0.2 rounded font-mono">
                                Trả lời ngắn
                              </span>
                            )}

                            {q.level && (
                              <span className="text-[10px] bg-slate-800 text-slate-300 px-1 rounded font-bold">
                                {q.level}
                              </span>
                            )}

                            {hasDrawing && (
                              <span className="text-[10px] bg-red-950 text-red-300 border border-red-800 px-1 rounded flex items-center gap-0.5">
                                <Pencil className="w-2.5 h-2.5" /> Có vẽ
                              </span>
                            )}

                            {/* Per-question Timer Badge */}
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                if (isEditingThisTime) {
                                  setEditingTimeIdx(null);
                                } else {
                                  setEditingTimeIdx(idx);
                                  setCustomTimeInput(String(effectiveSec));
                                }
                              }}
                              className={`ml-auto px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold flex items-center gap-0.5 border transition cursor-pointer shrink-0 ${
                                hasCustomDuration
                                  ? 'bg-amber-500/20 text-amber-300 border-amber-500/60 shadow-xs'
                                  : 'bg-slate-800/90 text-slate-400 border-slate-700 hover:text-white hover:border-slate-500'
                              }`}
                              title={
                                hasCustomDuration
                                  ? `Thời gian riêng: ${effectiveSec}s (bấm để chỉnh)`
                                  : `Thời gian mặc định: ${effectiveSec}s (bấm để đặt số giây riêng cho câu này)`
                              }
                            >
                              <Clock className="w-2.5 h-2.5" />
                              <span>{effectiveSec}s</span>
                            </button>
                          </div>

                          <p className="text-xs text-slate-300 line-clamp-2 leading-relaxed">
                            {q.text || 'Nội dung câu hỏi...'}
                          </p>
                        </div>
                      </div>

                      {/* Inline Per-Question Custom Time Picker */}
                      {isEditingThisTime && (
                        <div
                          onClick={e => e.stopPropagation()}
                          className="mt-2.5 pt-2 border-t border-slate-700/80 space-y-2 bg-slate-950/80 p-2 rounded-lg"
                        >
                          <div className="flex items-center justify-between text-[10px] text-slate-400 font-bold">
                            <span>Đặt thời gian câu {idx + 1}:</span>
                            {hasCustomDuration && (
                              <button
                                type="button"
                                onClick={() => handleResetQuestionDuration(idx)}
                                className="text-sky-400 hover:text-sky-300 underline cursor-pointer"
                              >
                                Về mặc định ({liveDurationPerQuestion}s)
                              </button>
                            )}
                          </div>
                          <div className="grid grid-cols-4 gap-1">
                            {[30, 45, 60, 90, 120, 180, 240, 300].map(sec => (
                              <button
                                key={sec}
                                type="button"
                                onClick={() => handleSetQuestionDuration(idx, sec)}
                                className={`py-1 rounded text-[10px] font-mono font-bold border transition cursor-pointer ${
                                  effectiveSec === sec
                                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                                    : 'bg-slate-900 text-slate-300 border-slate-700 hover:border-slate-500'
                                }`}
                              >
                                {sec}s
                              </button>
                            ))}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <input
                              type="number"
                              min={5}
                              max={1800}
                              value={customTimeInput}
                              onChange={e => setCustomTimeInput(e.target.value)}
                              onKeyDown={e => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  const val = parseInt(customTimeInput, 10);
                                  if (!isNaN(val) && val >= 5) handleSetQuestionDuration(idx, val);
                                }
                              }}
                              className="w-20 bg-slate-900 border border-slate-700 rounded px-2 py-1 text-[11px] font-mono text-white focus:outline-none focus:border-amber-400"
                              placeholder="Giây"
                            />
                            <span className="text-[10px] text-slate-400">giây</span>
                            <button
                              type="button"
                              onClick={() => {
                                const val = parseInt(customTimeInput, 10);
                                if (!isNaN(val) && val >= 5) handleSetQuestionDuration(idx, val);
                              }}
                              className="ml-auto px-2 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[10px] font-bold cursor-pointer"
                            >
                              Lưu
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingTimeIdx(null)}
                              className="px-1.5 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-[10px] cursor-pointer"
                            >
                              Đóng
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* CENTER MAIN INTERACTIVE REVIEW ARENA */}
        <div className="flex-1 min-h-0 flex flex-col bg-slate-900 overflow-hidden relative">
          {/* Main Question Display Area with Canvas Overlay & Working Dark Scrollbar */}
          <div className="flex-1 min-h-0 overflow-y-auto review-scrollbar p-4 md:p-6 pb-20 relative">
            {isLoadingQuiz ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-400 space-y-4 py-20">
                <Loader2 className="w-12 h-12 text-blue-500 animate-spin mx-auto" />
                <h3 className="text-base font-bold text-slate-200">Đang tải toàn bộ câu hỏi của đề thi...</h3>
                <p className="text-xs text-slate-500">Vui lòng chờ trong giây lát</p>
              </div>
            ) : !currentQ ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-6 text-slate-500 space-y-4">
                <HelpCircle className="w-16 h-16 text-slate-700 animate-bounce" />
                <h3 className="text-base font-bold text-slate-400">Chưa chọn câu hỏi nào để sửa bài</h3>
                <p className="text-xs max-w-md text-slate-500">
                  Vui lòng chọn đề thi từ danh sách phía trên hoặc tải tệp PDF/Word câu hỏi lên để bắt đầu giảng bài.
                </p>
              </div>
            ) : (
              <div className={`max-w-4xl mx-auto space-y-6 relative ${
                fontSize === 'large' ? 'text-lg' : fontSize === 'xlarge' ? 'text-xl' : 'text-base'
              }`}>
                {/* INTERACTIVE CANVAS OVERLAY (Tự chuyển Cuộn trang mượt khi tắt thanh Bút vẽ) */}
                <canvas
                  ref={canvasRef}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  className={`absolute inset-0 z-30 w-full h-full ${
                    showDrawToolbar
                      ? `touch-none pointer-events-auto ${activeTool === 'laser' ? 'cursor-none' : activeTool === 'text' ? 'cursor-text' : 'cursor-crosshair'}`
                      : 'pointer-events-none'
                  }`}
                />

                {/* Laser Pointer Glow Effect */}
                {hoverCursorPos && activeTool === 'laser' && (
                  <div 
                    className="absolute z-40 w-4 h-4 rounded-full bg-rose-500 shadow-[0_0_20px_10px_rgba(244,63,94,0.9)] pointer-events-none transform -translate-x-1/2 -translate-y-1/2 transition-transform duration-75"
                    style={{ left: hoverCursorPos.x, top: hoverCursorPos.y }}
                  />
                )}

                {/* Context Text (If present) */}
                {currentQ.context && (
                  <div className="bg-slate-800/80 border-l-4 border-amber-500 p-4 rounded-r-2xl text-slate-200 text-sm leading-relaxed mb-4 relative z-10 pointer-events-none">
                    <span className="font-bold text-amber-400 block mb-1">📌 Dữ liệu dùng chung:</span>
                    <LatexText text={currentQ.context} />
                  </div>
                )}

                {/* Question Header Card */}
                <div className="bg-slate-800/80 border border-slate-700/80 rounded-2xl p-6 shadow-xl relative z-10 pointer-events-none space-y-4">
                  <div className="flex items-center justify-between gap-3 border-b border-slate-700/60 pb-3">
                    <div className="flex items-center gap-2">
                      <span className="bg-blue-600 text-white font-extrabold text-sm px-3 py-1 rounded-xl shadow">
                        CÂU {currentIdx + 1}
                      </span>
                      {currentQ.level && (
                        <span className="bg-slate-700 text-slate-200 text-xs font-bold px-2.5 py-1 rounded-xl">
                          Mức độ: {currentQ.level}
                        </span>
                      )}
                      <span className="text-xs text-slate-400 font-mono">
                        ({currentQ.type === 'mcq' ? 'Trắc nghiệm 4 đáp án' : currentQ.type === 'group-tf' ? 'Đúng / Sai' : 'Trả lời ngắn'})
                      </span>
                    </div>

                    <div className="flex items-center gap-2 relative z-40 pointer-events-auto">
                      <button
                        onClick={() => setShowCorrectAnswer(!showCorrectAnswer)}
                        className={`px-3 py-1.5 rounded-xl border text-xs font-bold flex items-center gap-1.5 transition shadow cursor-pointer ${
                          showCorrectAnswer
                            ? 'bg-emerald-950/90 hover:bg-emerald-900 border-emerald-600 text-emerald-300'
                            : 'bg-slate-900/90 hover:bg-slate-800 border-slate-700 text-slate-300 hover:text-white'
                        }`}
                        title={showCorrectAnswer ? 'Nhấn để ẩn đáp án đúng' : 'Nhấn để hiển thị đáp án đúng'}
                      >
                        {showCorrectAnswer ? <EyeOff className="w-3.5 h-3.5 text-emerald-400" /> : <Eye className="w-3.5 h-3.5 text-emerald-400" />}
                        <span>{showCorrectAnswer ? 'Ẩn đáp án' : 'Hiện đáp án'}</span>
                      </button>
                      <button
                        onClick={handleGenerateAiNotes}
                        disabled={isGeneratingAi}
                        className="bg-purple-950/90 hover:bg-purple-900 border border-purple-700 text-purple-200 text-xs font-bold px-3 py-1.5 rounded-xl flex items-center gap-1.5 transition shadow cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-purple-400" />
                        <span>{isGeneratingAi ? 'AI đang phân tích...' : 'AI Phân Tích Bẫy'}</span>
                      </button>
                    </div>
                  </div>

                  {/* Question Text */}
                  <div className="text-slate-100 font-medium leading-relaxed">
                    <LatexText text={currentQ.text} />
                  </div>

                  {/* Question Image if present */}
                  {currentQ.imageUrl && (
                    <div className="my-4 text-center">
                      <img 
                        src={currentQ.imageUrl} 
                        alt="Hình vẽ câu hỏi" 
                        className="max-h-80 mx-auto rounded-xl border border-slate-700 shadow-lg object-contain" 
                      />
                    </div>
                  )}

                  {/* Options Display (For MCQ) */}
                  {currentQ.type === 'mcq' && currentQ.options && (() => {
                    const { index: correctIdx, letter: correctLetter, text: correctText } = resolveQuestionCorrectOption(currentQ);
                    return (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
                        {currentQ.options.map((opt, optIdx) => {
                          const letter = String.fromCharCode(65 + optIdx);
                          const isCorrect = showCorrectAnswer && (
                            (correctIdx >= 0 && optIdx === correctIdx) ||
                            (correctLetter && letter === correctLetter) ||
                            (correctText && opt.trim().toLowerCase() === correctText.trim().toLowerCase())
                          );

                          return (
                            <div
                              key={optIdx}
                              className={`p-3.5 rounded-xl border transition flex items-start gap-3 ${
                                isCorrect 
                                  ? 'bg-emerald-950/80 border-emerald-500 text-emerald-200 ring-2 ring-emerald-500/50 shadow-lg' 
                                  : 'bg-slate-900/80 border-slate-700/60 text-slate-200'
                              }`}
                            >
                            <span className={`w-7 h-7 rounded-lg flex items-center justify-center font-bold text-xs shrink-0 ${
                              isCorrect ? 'bg-emerald-500 text-slate-950 font-black' : 'bg-slate-800 text-slate-300'
                            }`}>
                              {letter}
                            </span>
                            <div className="flex-1 text-sm pt-0.5">
                              <LatexText text={opt} />
                            </div>
                            {isCorrect && (
                              <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })()}

                  {/* SubQuestions Display (For Group True/False) */}
                  {currentQ.type === 'group-tf' && currentQ.subQuestions && (
                    <div className="space-y-2 pt-2">
                      {currentQ.subQuestions.map((sub, sIdx) => {
                        const subLetter = String.fromCharCode(97 + sIdx); // a), b), c), d)
                        return (
                          <div 
                            key={sub.id || sIdx}
                            className="bg-slate-900/90 border border-slate-700/60 rounded-xl p-3 flex items-center justify-between gap-3"
                          >
                            <div className="flex items-start gap-2 flex-1 text-sm text-slate-200">
                              <span className="font-bold text-amber-400 shrink-0">{subLetter})</span>
                              <LatexText text={sub.text} />
                            </div>
                            {showCorrectAnswer && (
                              <span className={`px-2.5 py-1 rounded-lg text-xs font-bold border shrink-0 ${
                                sub.correctAnswer === 'True' 
                                  ? 'bg-emerald-950 text-emerald-300 border-emerald-700' 
                                  : 'bg-rose-950 text-rose-300 border-rose-700'
                              }`}>
                                {sub.correctAnswer === 'True' ? 'ĐÚNG' : 'SAI'}
                              </span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {/* Short Answer Display */}
                  {currentQ.type === 'short' && (
                    <div className="bg-slate-900/90 border border-slate-700/60 rounded-xl p-4 flex items-center justify-between gap-3 mt-2">
                      <span className="text-xs font-bold text-slate-400 uppercase">Đáp án ngắn:</span>
                      {showCorrectAnswer ? (
                        <span className="font-mono text-emerald-300 font-bold bg-emerald-950 border border-emerald-700 px-3 py-1 rounded-lg">
                          {currentQ.correctAnswer || 'Chưa cập nhật'}
                        </span>
                      ) : (
                        <span className="text-xs text-slate-500 italic">[Đã ẩn đáp án]</span>
                      )}
                    </div>
                  )}
                </div>

                {/* AI Explanation / Trap Analysis Box */}
                {aiExplanation && (
                  <div className="bg-purple-950/95 border-2 border-purple-600 rounded-2xl p-5 shadow-2xl space-y-2 relative z-50 pointer-events-auto animate-fade-in">
                    <div className="flex items-center justify-between border-b border-purple-800/80 pb-2">
                      <div className="flex items-center gap-2 text-purple-300 font-bold text-xs uppercase tracking-wide">
                        <Sparkles className="w-4 h-4 text-purple-400" />
                        <span>AI Trợ Lý Phân Tích Bẫy & Hướng Dẫn Giảng</span>
                      </div>
                      <button onClick={() => setAiExplanation(null)} className="text-purple-300 hover:text-white p-1.5 rounded-xl hover:bg-purple-900 cursor-pointer pointer-events-auto">
                        <X className="w-5 h-5 font-black" />
                      </button>
                    </div>
                    <div className="text-sm text-purple-100 leading-relaxed whitespace-pre-wrap font-sans pt-1">
                      {aiExplanation}
                    </div>
                  </div>
                )}

                {/* Solution & Explanation Card (Always visible writing frame box) */}
                {currentQ && (
                  <div className="space-y-2 pt-2">
                    <div className="flex items-center justify-between px-1">
                      <span className="text-[10px] font-bold text-slate-400 uppercase tracking-widest flex items-center gap-1">
                        ✍️ Vùng viết
                      </span>
                      <button
                        onClick={() => setShowSolution(!showSolution)}
                        className="text-[11px] text-amber-300 hover:text-white bg-slate-800/90 hover:bg-slate-700 px-3 py-1 rounded-lg border border-slate-700 transition cursor-pointer flex items-center gap-1 shadow-xs"
                        title={showSolution ? "Ẩn chữ lời giải để lấy không gian viết rộng" : "Hiện lại chữ lời giải chi tiết"}
                      >
                        {showSolution ? <EyeOff className="w-3.5 h-3.5 text-amber-400" /> : <Eye className="w-3.5 h-3.5 text-amber-400" />}
                        <span>{showSolution ? 'Ẩn lời giải' : 'Hiện lời giải'}</span>
                      </button>
                    </div>

                    <div className="bg-slate-900/60 border-2 border-slate-700/80 rounded-2xl p-6 shadow-xl space-y-3 relative z-10 pointer-events-auto min-h-[160px]">
                      {showSolution ? (
                        <div className="space-y-3">
                          <div className="flex items-center gap-2 text-amber-400 font-bold text-xs uppercase tracking-wide border-b border-slate-800 pb-2.5">
                            <Eye className="w-4 h-4" />
                            <span>Lời Giải Chi Tiết</span>
                          </div>
                          <div className="text-amber-100/90 text-sm leading-relaxed">
                            {currentQ.solution ? (
                              <LatexText text={currentQ.solution} />
                            ) : (
                              <p className="italic text-slate-400 text-xs">
                                Chưa có câu văn lời giải chi tiết. Giáo viên có thể viết trực tiếp lên khung bảng này.
                              </p>
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="h-full flex items-center justify-center text-slate-600 text-xs italic select-none py-8">
                          <span className="opacity-30 font-semibold tracking-wider uppercase text-[11px]">Vùng bảng trống (Sẵn sàng viết / vẽ)</span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* BOTTOM NAVIGATION FOOTER BAR */}
          <div className="bg-slate-950 border-t border-slate-800 px-4 sm:px-6 py-2 flex items-center justify-between gap-4 shrink-0 z-20">
            {/* Prev Question */}
            <button
              onClick={() => handleChangeQuestion(Math.max(0, currentIdx - 1))}
              disabled={currentIdx === 0}
              className="px-4 py-2 bg-slate-900 hover:bg-slate-800 border border-slate-800 rounded-xl text-slate-200 disabled:opacity-30 text-xs font-bold flex items-center gap-2 transition cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Câu Trước</span>
            </button>

            {/* Question Counter Indicator */}
            <div className="text-center">
              <span className="text-xs font-bold text-slate-300">
                Câu <span className="text-blue-400 text-sm font-extrabold">{currentIdx + 1}</span> / {questions.length}
              </span>
              <p className="text-[10px] text-slate-500 truncate max-w-[200px] sm:max-w-xs mx-auto">
                {titleName}
              </p>
            </div>

            {/* Next Question */}
            <button
              onClick={() => handleChangeQuestion(Math.min(questions.length - 1, currentIdx + 1))}
              disabled={currentIdx >= questions.length - 1}
              className="px-4 py-2 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold flex items-center gap-2 shadow-lg shadow-blue-600/30 disabled:opacity-30 transition cursor-pointer"
            >
              <span>Câu Tiếp Theo</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* 🔴 LIVE BROADCAST SETUP MODAL (HỘP THOẠI MỞ PHÒNG ĐỐ VUI TRỰC TIẾP) */}
      {isLiveSetupOpen && (
        <div className="fixed inset-0 z-[120] bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-lg shadow-2xl overflow-hidden flex flex-col max-h-[90vh] animate-scale-in">
            {/* Header */}
            <div className="p-4 bg-gradient-to-r from-rose-950 via-slate-900 to-amber-950 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-rose-600/30 border border-rose-500 rounded-xl text-rose-300">
                  <Radio className="w-5 h-5 animate-pulse" />
                </div>
                <div>
                  <h3 className="text-sm font-black uppercase text-white tracking-wide">
                    Phát Sóng Sửa Bài Đố Vui Trực Tiếp
                  </h3>
                  <p className="text-xs text-rose-300/80">
                    Học sinh các lớp được chỉ định sẽ tham gia tương tác trả lời theo thời gian thực
                  </p>
                </div>
              </div>
              <button
                onClick={() => setIsLiveSetupOpen(false)}
                className="text-slate-400 hover:text-white p-1 rounded-lg transition"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 space-y-4 overflow-y-auto flex-1 text-xs text-slate-200">
              {/* Quiz Info */}
              <div className="bg-slate-950 border border-slate-800 rounded-xl p-3">
                <span className="text-[10px] font-bold text-slate-500 uppercase block mb-1">Đề thi phát sóng:</span>
                <p className="font-bold text-sm text-amber-300">{titleName}</p>
                <p className="text-slate-400 mt-0.5">{questions.length} câu hỏi</p>
              </div>

              {/* Target Classes Selection (Requirement 1) */}
              <div>
                <div className="flex items-center justify-between mb-2">
                  <label className="font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5">
                    <Users className="w-3.5 h-3.5 text-blue-400" />
                    <span>1. Chia sẻ cho Lớp học (Bắt buộc)</span>
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedLiveClassIds(classes.map(c => c.id))}
                      className="text-[11px] text-blue-400 hover:text-blue-300 underline"
                    >
                      Chọn tất cả
                    </button>
                    <span className="text-slate-600">•</span>
                    <button
                      type="button"
                      onClick={() => setSelectedLiveClassIds([])}
                      className="text-[11px] text-slate-400 hover:text-slate-300 underline"
                    >
                      Bỏ chọn
                    </button>
                  </div>
                </div>

                {classes.length === 0 ? (
                  <div className="p-3 bg-slate-950 border border-slate-800 rounded-xl text-center text-slate-400">
                    Chưa có danh sách lớp học nào. Vui lòng tạo lớp học trong mục Quản trị.
                  </div>
                ) : (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-36 overflow-y-auto p-1 bg-slate-950 rounded-xl border border-slate-800">
                    {classes.map(c => {
                      const isSelected = selectedLiveClassIds.includes(c.id);
                      return (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => {
                            setSelectedLiveClassIds(prev => 
                              isSelected ? prev.filter(id => id !== c.id) : [...prev, c.id]
                            );
                          }}
                          className={`p-2 rounded-lg border text-left flex items-center justify-between gap-1 transition ${
                            isSelected 
                              ? 'bg-blue-900/60 border-blue-500 text-blue-200' 
                              : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700'
                          }`}
                        >
                          <span className="truncate font-semibold">{c.name}</span>
                          {isSelected && <Check className="w-3.5 h-3.5 text-blue-400 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Time Window [t1, t2] (Requirement 1) */}
              <div>
                <label className="font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5 mb-2">
                  <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                  <span>2. Khung giờ phát sóng [t1 - t2]</span>
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <span className="text-[10px] text-slate-400 block mb-1">Thời gian bắt đầu (t1):</span>
                    <input
                      type="datetime-local"
                      value={liveStartTime}
                      onChange={e => setLiveStartTime(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400 block mb-1">Thời gian kết thúc (t2):</span>
                    <input
                      type="datetime-local"
                      value={liveEndTime}
                      onChange={e => setLiveEndTime(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl px-3 py-2 text-white focus:outline-none focus:border-blue-500"
                    />
                  </div>
                </div>
              </div>

              {/* Timer Limit Per Question (Requirement 2) */}
              <div>
                <label className="font-bold uppercase tracking-wider text-slate-300 flex items-center gap-1.5 mb-2">
                  <Clock className="w-3.5 h-3.5 text-amber-400" />
                  <span>3. Thời gian trả lời mặc định (có thể chỉnh riêng từng câu ở cột trái)</span>
                </label>
                <div className="grid grid-cols-5 gap-2">
                  {[
                    { label: '30 giây', sec: 30 },
                    { label: '1 phút', sec: 60 },
                    { label: '1.5 phút', sec: 90 },
                    { label: '2 phút', sec: 120 },
                    { label: '3 phút', sec: 180 }
                  ].map(item => (
                    <button
                      key={item.sec}
                      type="button"
                      onClick={() => setLiveDurationPerQuestion(item.sec)}
                      className={`p-2 rounded-xl border text-center font-bold transition ${
                        liveDurationPerQuestion === item.sec 
                          ? 'bg-amber-500 text-slate-950 border-amber-400 shadow-md' 
                          : 'bg-slate-950 border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Requirement 4: Allow re-do in Practice tab */}
              <div className="bg-slate-950/70 border border-slate-800 p-3 rounded-xl flex items-start gap-2.5">
                <input
                  type="checkbox"
                  id="allowPracticeRetry"
                  checked={allowPracticeRetry}
                  onChange={e => setAllowPracticeRetry(e.target.checked)}
                  className="mt-0.5 rounded text-blue-600 focus:ring-blue-500 cursor-pointer"
                />
                <label htmlFor="allowPracticeRetry" className="cursor-pointer text-slate-300">
                  <span className="font-bold text-white block">Hiển thị trong mục "Luyện tập" để học sinh làm lại (Yêu cầu 4)</span>
                  <span className="text-[11px] text-slate-400">
                    Sau buổi sửa bài, đề này sẽ được gắn nhãn luyện tập để học sinh có thể ôn luyện làm lại nhiều lần.
                  </span>
                </label>
              </div>
            </div>

            {/* Footer Buttons */}
            <div className="p-4 bg-slate-950 border-t border-slate-800 flex items-center justify-end gap-3">
              <button
                type="button"
                onClick={() => setIsLiveSetupOpen(false)}
                className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-xl font-bold transition"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={handleStartLiveSession}
                disabled={isStartingLive || selectedLiveClassIds.length === 0}
                className="px-5 py-2 bg-gradient-to-r from-rose-600 to-amber-600 hover:from-rose-500 hover:to-amber-500 text-white rounded-xl font-black uppercase flex items-center gap-2 shadow-lg shadow-rose-600/30 transition disabled:opacity-40 cursor-pointer"
              >
                {isStartingLive ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Đang khởi tạo...</span>
                  </>
                ) : (
                  <>
                    <Play className="w-4 h-4 fill-white" />
                    <span>Bắt Đầu Phát Sóng Ngay</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 🔴 LIVE REVIEW STATS MODAL (BIỂU ĐỒ CỘT THỐNG KÊ TRẢ LỜI CỦA HỌC SINH - YÊU CẦU 3) */}
      {isStatsModalOpen && (liveSession || studentLiveAnswers.length > 0) && (
        <LiveReviewStatsModal
          session={liveSession || undefined}
          currentQuestionIndex={currentIdx}
          currentQuestion={currentQ}
          studentAnswers={studentLiveAnswers}
          allStudents={students}
          isOpen={isStatsModalOpen}
          onClose={handleHideStats}
          onToggleShowAnswer={handleToggleAnswerForStudents}
          onToggleShowSolution={handleToggleSolutionForStudents}
          onLockQuestion={handleLockQuestion}
          onResetAnswers={handleResetQuestionAnswers}
        />
      )}

      {/* 🟢 PLICKERS MULTI-CARD CAMERA SCANNER */}
      {isPlickersScannerOpen && (
        <PlickersScannerModal
          question={currentQ}
          questionIndex={currentIdx}
          totalQuestions={questions.length}
          classes={classes}
          students={students}
          initialClassId={
            lastPlickersClassId || liveSession?.targetClassIds?.[0] || classes[0]?.id
          }
          isSyncedWithSession={Boolean(liveSession)}
          isRemoteMode={isRemotePhoneModeRef.current}
          isStatsVisible={Boolean(liveSession?.showStats)}
          isAnswerVisible={Boolean(liveSession?.showAnswer ?? showCorrectAnswer)}
          isSolutionVisible={Boolean(liveSession?.showSolution ?? showSolution)}
          existingAnswers={studentLiveAnswers}
          onClassChange={cid => setLastPlickersClassId(cid)}
          onNavigateQuestion={handleChangeQuestion}
          onRecordAnswer={handleRecordPlickersAnswer}
          onResetAnswers={handleResetQuestionAnswers}
          onOpenPrintModal={cid => {
            setPlickersPrintClassId(cid);
            setIsPlickersPrintOpen(true);
          }}
          onOpenStatsModal={() => {
            setIsPlickersScannerOpen(false);
            setIsStatsModalOpen(true);
          }}
          onLockAndShowStats={handleLockAndShowStats}
          onHideStats={handleHideStats}
          onToggleAnswer={handleToggleAnswerForStudents}
          onToggleSolution={handleToggleSolutionForStudents}
          onClose={() => setIsPlickersScannerOpen(false)}
        />
      )}

      {/* 🟢 PLICKERS REMOTE PHONE QR PAIRING MODAL */}
      {isPlickersRemoteOpen && (
        <PlickersRemoteModal
          liveSession={liveSession}
          quizTitle={titleName}
          currentQuestionIndex={currentIdx}
          classes={classes}
          defaultClassId={
            (lastPlickersClassId && lastPlickersClassId !== '__blank__' ? lastPlickersClassId : '') ||
            liveSession?.targetClassIds?.[0] ||
            classes[0]?.id ||
            ''
          }
          answersCount={studentLiveAnswers.length}
          classStudentCount={(() => {
            const cid =
              liveSession?.targetClassIds?.[0] ||
              (lastPlickersClassId && lastPlickersClassId !== '__blank__' ? lastPlickersClassId : '') ||
              classes[0]?.id ||
              '';
            return cid ? getStudentsForPlickersClass(students, cid, classes).length : 0;
          })()}
          onStartRemoteSession={handleStartPlickersRemoteSession}
          onOpenScannerHere={() => setIsPlickersScannerOpen(true)}
          onClose={() => setIsPlickersRemoteOpen(false)}
        />
      )}

      {/* 🟢 PLICKERS PRINTABLE CARDS GENERATOR */}
      {isPlickersPrintOpen && (
        <PlickersCardPrintModal
          classes={classes}
          students={students}
          initialClassId={
            plickersPrintClassId ||
            (lastPlickersClassId && lastPlickersClassId !== '__blank__' ? lastPlickersClassId : '') ||
            liveSession?.targetClassIds?.[0] ||
            classes[0]?.id
          }
          onClose={() => setIsPlickersPrintOpen(false)}
        />
      )}
    </div>
  );
}
