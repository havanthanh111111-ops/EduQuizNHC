import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ClassRoom, LiveReviewStudentAnswer, Question, User } from '../../types';
import {
  PlickersAnswer,
  PlickersDetection,
  detectPlickersCardsFromCanvas,
  detectPlickersCardsFromImageSrc,
  getStudentsForPlickersClass,
} from '../../services/plickersEngine';
import { resolveQuestionCorrectOption } from '../../services/liveReviewService';
import {
  BarChart2,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  Lock,
  Monitor,
  Printer,
  Radio,
  RotateCcw,
  ScanLine,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';

export const PLICKERS_LAST_CLASS_KEY = 'eduquiz_plickers_last_class_id';

interface PlickersScannerModalProps {
  question: Question | null;
  questionIndex: number;
  totalQuestions?: number;
  classes: ClassRoom[];
  students: User[];
  initialClassId?: string;
  isSyncedWithSession?: boolean;
  isRemoteMode?: boolean;
  isStatsVisible?: boolean;
  isAnswerVisible?: boolean;
  isSolutionVisible?: boolean;
  existingAnswers: LiveReviewStudentAnswer[];
  onClassChange?: (classId: string) => void;
  onNavigateQuestion?: (newIdx: number) => void;
  onRecordAnswer: (cardNumber: number, answer: PlickersAnswer, student?: User) => void;
  onResetAnswers: () => void;
  onOpenPrintModal: (classId?: string) => void;
  onOpenStatsModal: () => void;
  onLockAndShowStats?: () => void;
  onHideStats?: () => void;
  onToggleAnswer?: (show: boolean) => void;
  onToggleSolution?: (show: boolean) => void;
  onClose: () => void;
}

const OPTION_COLORS: Record<PlickersAnswer, { bar: string; badge: string; stroke: string }> = {
  A: { bar: 'bg-blue-500', badge: 'bg-blue-600 text-white', stroke: '#3b82f6' },
  B: { bar: 'bg-amber-500', badge: 'bg-amber-500 text-slate-950', stroke: '#f59e0b' },
  C: { bar: 'bg-purple-500', badge: 'bg-purple-600 text-white', stroke: '#a855f7' },
  D: { bar: 'bg-rose-500', badge: 'bg-rose-600 text-white', stroke: '#f43f5e' },
};

const extractLetter = (raw: any): PlickersAnswer | null => {
  const s = String(raw || '').trim().toUpperCase();
  if (s === 'A' || s === 'B' || s === 'C' || s === 'D') return s;
  if (/^[A-D][.)\s]/.test(s)) return s[0] as PlickersAnswer;
  return null;
};

const playSubtleChime = () => {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = 880;
    gain.gain.value = 0.04;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.06);
  } catch {
    // ignore audio block
  }
};

export default function PlickersScannerModal({
  question,
  questionIndex,
  totalQuestions = 0,
  classes,
  students,
  initialClassId,
  isSyncedWithSession = false,
  isRemoteMode = false,
  isStatsVisible = false,
  isAnswerVisible = false,
  isSolutionVisible = false,
  existingAnswers,
  onClassChange,
  onNavigateQuestion,
  onRecordAnswer,
  onResetAnswers,
  onOpenPrintModal,
  onOpenStatsModal,
  onLockAndShowStats,
  onHideStats,
  onToggleAnswer,
  onToggleSolution,
  onClose,
}: PlickersScannerModalProps) {
  const resolvePreferredClassId = (): string => {
    if (initialClassId === '__blank__') return '';
    if (initialClassId) return initialClassId;
    try {
      const saved = localStorage.getItem(PLICKERS_LAST_CLASS_KEY);
      if (saved === '__blank__') return '';
      if (saved) return saved;
    } catch {}
    return classes[0]?.id || '';
  };

  const [selectedClassId, setSelectedClassId] = useState<string>(resolvePreferredClassId);
  const [userChoseBlankCards, setUserChoseBlankCards] = useState<boolean>(() => {
    if (initialClassId === '__blank__') return true;
    try {
      return !initialClassId && localStorage.getItem(PLICKERS_LAST_CLASS_KEY) === '__blank__';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (userChoseBlankCards || classes.length === 0) return;
    if (!selectedClassId || !classes.some(c => c.id === selectedClassId)) {
      const preferred = resolvePreferredClassId();
      const valid = preferred && classes.some(c => c.id === preferred) ? preferred : classes[0].id;
      setSelectedClassId(valid);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [classes, initialClassId, selectedClassId, userChoseBlankCards]);

  const handleSelectClass = (nextId: string) => {
    const isBlank = nextId === '';
    setUserChoseBlankCards(isBlank);
    setSelectedClassId(nextId);
    const stored = isBlank ? '__blank__' : nextId;
    try {
      localStorage.setItem(PLICKERS_LAST_CLASS_KEY, stored);
    } catch {}
    onClassChange?.(stored);
  };
  const [cameraError, setCameraError] = useState<string>('');
  const [liveDetections, setLiveDetections] = useState<PlickersDetection[]>([]);
  const [revealCorrect, setRevealCorrect] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [isScanningPhoto, setIsScanningPhoto] = useState<boolean>(false);
  const [photoToast, setPhotoToast] = useState<string>('');
  const [showMobileRoster, setShowMobileRoster] = useState<boolean>(false);

  // Map cardNumber -> locked answer (synced with existingAnswers so reopening preserves tally)
  const [scannedMap, setScannedMap] = useState<Record<number, PlickersAnswer>>({});

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  // Anti-flicker hit counters for answer changes or hamming === 1 confirmations
  const pendingRef = useRef<Map<number, { answer: PlickersAnswer; streak: number }>>(new Map());
  const scannedMapRef = useRef<Record<number, PlickersAnswer>>({});
  scannedMapRef.current = scannedMap;

  const classSlots = useMemo(() => {
    if (!selectedClassId) return [];
    return getStudentsForPlickersClass(students, selectedClassId, classes);
  }, [students, selectedClassId, classes]);

  const slotByCard = useMemo(() => {
    const m = new Map<number, User>();
    classSlots.forEach(s => m.set(s.cardNumber, s.student));
    return m;
  }, [classSlots]);

  // Reset transient live buffers immediately when switching questions (local or remote sync from Laptop)
  useEffect(() => {
    pendingRef.current.clear();
    setLiveDetections([]);
    setScannedMap({});
  }, [questionIndex]);

  // Seed scannedMap from existingAnswers matching the current class or plickers_card_# IDs
  useEffect(() => {
    const next: Record<number, PlickersAnswer> = {};
    const cardByStudentId = new Map<string, number>();
    classSlots.forEach(slot => cardByStudentId.set(slot.student.id, slot.cardNumber));

    existingAnswers.forEach(ans => {
      const letter = extractLetter(ans.answer);
      if (!letter) return;
      if (cardByStudentId.has(ans.studentId)) {
        next[cardByStudentId.get(ans.studentId)!] = letter;
      } else if (ans.studentId.startsWith('plickers_card_')) {
        const num = parseInt(ans.studentId.replace('plickers_card_', ''), 10);
        if (!isNaN(num) && num >= 1) next[num] = letter;
      }
    });
    setScannedMap(next);
  }, [existingAnswers, classSlots]);

  const correctLetter = useMemo(() => {
    if (!question || question.type !== 'mcq') return '';
    return resolveQuestionCorrectOption(question).letter;
  }, [question]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
  }, []);

  const isStartingCameraRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);

  const attachStreamToVideo = useCallback(() => {
    const video = videoRef.current;
    const stream = streamRef.current;
    if (!video || !stream) return;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    video.play().catch(() => {});
  }, []);

  const startCamera = useCallback(async () => {
    if (isStartingCameraRef.current) return;
    setCameraError('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Trình duyệt không hỗ trợ mở Camera trực tiếp. Bạn có thể bấm "Chụp ảnh lớp" bên dưới.');
      return;
    }

    // Reuse existing live stream immediately if still active
    const existing = streamRef.current;
    if (existing && existing.getVideoTracks().some(t => t.readyState === 'live')) {
      attachStreamToVideo();
      return;
    }

    isStartingCameraRef.current = true;
    stopCamera();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      if (!isMountedRef.current) {
        stream.getTracks().forEach(t => t.stop());
        return;
      }
      streamRef.current = stream;
      attachStreamToVideo();
    } catch (err: any) {
      if (isMountedRef.current) {
        setCameraError('Không mở được Camera: ' + (err?.message || 'Vui lòng cấp quyền Camera'));
      }
    } finally {
      isStartingCameraRef.current = false;
    }
  }, [attachStreamToVideo, stopCamera]);

  // Clean up camera stream on unmount
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopCamera();
    };
  }, [stopCamera]);

  // Start or resume camera preview instantly whenever scanner view is visible
  const showingSyncedRemotePanel = isSyncedWithSession && isStatsVisible;
  useEffect(() => {
    if (showingSyncedRemotePanel) return;
    const existing = streamRef.current;
    if (existing && existing.getVideoTracks().some(t => t.readyState === 'live')) {
      attachStreamToVideo();
    } else if (!cameraError) {
      startCamera();
    }
  }, [showingSyncedRemotePanel, cameraError, attachStreamToVideo, startCamera]);

  const commitDetections = useCallback(
    (detections: PlickersDetection[], immediateAll = false) => {
      let playedSound = false;
      const updates: Array<{ cardNumber: number; answer: PlickersAnswer }> = [];

      detections.forEach(det => {
        const currentAns = scannedMapRef.current[det.cardNumber];
        if (currentAns === det.answer) {
          pendingRef.current.delete(det.cardNumber);
          return;
        }

        const shouldAcceptNow = immediateAll || (!currentAns && det.hammingDistance === 0);
        if (shouldAcceptNow) {
          pendingRef.current.delete(det.cardNumber);
          updates.push({ cardNumber: det.cardNumber, answer: det.answer });
          if (!currentAns && !playedSound) {
            playedSound = true;
          }
          return;
        }

        // Require 2 consecutive matching frames to confirm h=1 or an answer change
        const prev = pendingRef.current.get(det.cardNumber);
        if (prev && prev.answer === det.answer) {
          const nextStreak = prev.streak + 1;
          if (nextStreak >= 2) {
            pendingRef.current.delete(det.cardNumber);
            updates.push({ cardNumber: det.cardNumber, answer: det.answer });
            if (!currentAns && !playedSound) {
              playedSound = true;
            }
          } else {
            pendingRef.current.set(det.cardNumber, { answer: det.answer, streak: nextStreak });
          }
        } else {
          pendingRef.current.set(det.cardNumber, { answer: det.answer, streak: 1 });
        }
      });

      if (updates.length > 0) {
        setScannedMap(prev => {
          const next = { ...prev };
          updates.forEach(u => {
            next[u.cardNumber] = u.answer;
          });
          return next;
        });
        updates.forEach(u => {
          onRecordAnswer(u.cardNumber, u.answer, slotByCard.get(u.cardNumber));
        });
        if (playedSound && soundEnabled) {
          playSubtleChime();
        }
      }
    },
    [onRecordAnswer, slotByCard, soundEnabled]
  );

  // Real-time card scanning loop (~220ms per frame)
  useEffect(() => {
    if (cameraError) return;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    let running = false;
    const timer = window.setInterval(() => {
      if (running || isScanningPhoto || (isSyncedWithSession && isStatsVisible)) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return;

      running = true;
      try {
        const maxEdge = 820;
        const scale = Math.min(1, maxEdge / Math.max(video.videoWidth, video.videoHeight));
        const pw = Math.max(1, Math.round(video.videoWidth * scale));
        const ph = Math.max(1, Math.round(video.videoHeight * scale));
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        ctx.drawImage(video, 0, 0, pw, ph);
        const dets = detectPlickersCardsFromCanvas(canvas);
        setLiveDetections(dets);
        if (dets.length > 0) {
          commitDetections(dets, false);
        }
      } finally {
        running = false;
      }
    }, 220);

    return () => {
      window.clearInterval(timer);
    };
  }, [cameraError, isScanningPhoto, isSyncedWithSession, isStatsVisible, commitDetections]);

  // High-res photo scan fallback (great for iPhone 12MP capture across wide classrooms)
  const handleScanStillPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setIsScanningPhoto(true);
    setPhotoToast('');
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Không đọc được ảnh'));
        reader.readAsDataURL(file);
      });
      const { detections } = await detectPlickersCardsFromImageSrc(dataUrl, 1600);
      setLiveDetections(detections);
      if (detections.length > 0) {
        commitDetections(detections, true);
        setPhotoToast(`Đã nhận diện thêm ${detections.length} thẻ trong ảnh!`);
      } else {
        setPhotoToast('Chưa thấy thẻ Plickers rõ nét trong ảnh — hãy chụp gần hơn hoặc đủ sáng.');
      }
    } catch (err: any) {
      setPhotoToast(err?.message || 'Lỗi quét ảnh');
    } finally {
      setIsScanningPhoto(false);
      window.setTimeout(() => setPhotoToast(''), 4000);
    }
  };

  // Manual cycle on roster chip (useful if a student's card is damaged/occluded)
  const handleManualCycle = (cardNumber: number) => {
    const order: PlickersAnswer[] = ['A', 'B', 'C', 'D'];
    const cur = scannedMap[cardNumber];
    const nextIdx = cur ? (order.indexOf(cur) + 1) % 4 : 0;
    const nextAns = order[nextIdx];
    setScannedMap(prev => ({ ...prev, [cardNumber]: nextAns }));
    onRecordAnswer(cardNumber, nextAns, slotByCard.get(cardNumber));
  };

  const handleClearCurrent = () => {
    pendingRef.current.clear();
    setScannedMap({});
    setLiveDetections([]);
    onResetAnswers();
  };

  // Live tally statistics
  const stats = useMemo(() => {
    const counts: Record<PlickersAnswer, number> = { A: 0, B: 0, C: 0, D: 0 };
    const entries = Object.values(scannedMap);
    entries.forEach(ans => {
      counts[ans]++;
    });
    const total = entries.length;
    return { counts, total };
  }, [scannedMap]);

  const rosterNumbers = useMemo(() => {
    if (classSlots.length > 0) {
      const extra = Object.keys(scannedMap)
        .map(Number)
        .filter(n => n > classSlots.length)
        .sort((a, b) => a - b);
      return [...classSlots.map(s => s.cardNumber), ...extra];
    }
    return Object.keys(scannedMap)
      .map(Number)
      .sort((a, b) => a - b);
  }, [classSlots, scannedMap]);

  const shortName = (fullName?: string): string => {
    if (!fullName) return '';
    const parts = fullName.trim().split(/\s+/);
    return parts.slice(-2).join(' ');
  };

  const handlePrimaryStatsAction = () => {
    if (onLockAndShowStats) {
      onLockAndShowStats();
    } else {
      onOpenStatsModal();
    }
  };

  return (
    <div className="fixed inset-0 z-[2180] bg-slate-950/95 lg:bg-slate-950/90 backdrop-blur-xs flex items-stretch lg:items-center justify-center p-0 lg:p-4">
      <div className="bg-slate-900 lg:border border-slate-700 lg:rounded-2xl w-full h-full lg:h-auto lg:max-w-6xl lg:max-h-[94vh] flex flex-col overflow-hidden shadow-2xl text-white">
        {/* Hidden high-res photo capture input */}
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={handleScanStillPhoto}
        />

        {/* Compact Header (1 slim row on phone, fuller on desktop) */}
        <div className="px-3 py-2 lg:px-4 lg:py-3 border-b border-slate-800 bg-slate-950 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="hidden sm:flex w-8 h-8 rounded-xl bg-emerald-500/20 border border-emerald-400/40 items-center justify-center shrink-0">
              <ScanLine size={16} className="text-emerald-300" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="hidden lg:inline text-sm font-bold">Quét thẻ Plickers</span>
                <div className="inline-flex items-center gap-0.5 bg-amber-400 text-slate-950 rounded-lg overflow-hidden shrink-0">
                  {onNavigateQuestion && totalQuestions > 1 && (
                    <button
                      onClick={() => onNavigateQuestion(Math.max(0, questionIndex - 1))}
                      disabled={questionIndex <= 0}
                      className="px-1.5 py-1 hover:bg-amber-300 disabled:opacity-40 cursor-pointer"
                      title="Câu trước"
                    >
                      <ChevronLeft size={14} />
                    </button>
                  )}
                  <span className="text-xs font-black px-2 py-0.5 whitespace-nowrap">
                    Câu {questionIndex + 1}
                    {totalQuestions > 0 ? `/${totalQuestions}` : ''}
                  </span>
                  {onNavigateQuestion && totalQuestions > 1 && (
                    <button
                      onClick={() => onNavigateQuestion(Math.min(totalQuestions - 1, questionIndex + 1))}
                      disabled={questionIndex >= totalQuestions - 1}
                      className="px-1.5 py-1 hover:bg-amber-300 disabled:opacity-40 cursor-pointer"
                      title="Câu tiếp theo"
                    >
                      <ChevronRight size={14} />
                    </button>
                  )}
                </div>
                {isSyncedWithSession && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold bg-emerald-950 border border-emerald-500/70 text-emerald-300 px-1.5 py-0.5 rounded-md shrink-0">
                    <Radio size={10} className="animate-pulse" />
                    <span className="hidden sm:inline">Đồng bộ Laptop</span>
                    <span className="sm:hidden">TV</span>
                  </span>
                )}
              </div>
              <p className="hidden lg:block text-[11px] text-slate-400 mt-0.5">
                {isSyncedWithSession
                  ? 'Đang đồng bộ câu hỏi & bảng thống kê trực tiếp với Laptop/TV'
                  : 'Lia camera chậm qua cả lớp — thẻ tự động khóa đáp án A/B/C/D theo hướng xoay'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <select
              value={selectedClassId}
              onChange={e => handleSelectClass(e.target.value)}
              className="px-2 py-1.5 bg-slate-800 border border-slate-700 rounded-lg text-[11px] sm:text-xs text-white font-semibold max-w-[110px] sm:max-w-none"
              title="Chọn lớp để ghép số thẻ với tên học sinh"
            >
              <option value="">Số thẻ</option>
              {classes.map(c => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>

            {!isRemoteMode && (
              <button
                onClick={() => onOpenPrintModal(selectedClassId || undefined)}
                className="hidden sm:flex px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-xs font-semibold items-center gap-1.5 cursor-pointer"
                title="In bộ thẻ Plickers cho lớp này"
              >
                <Printer size={13} />
                <span className="hidden md:inline">In thẻ</span>
              </button>
            )}

            <button
              onClick={() => setSoundEnabled(v => !v)}
              className="p-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-slate-300 cursor-pointer"
              title={soundEnabled ? 'Tắt tiếng báo khi nhận thẻ' : 'Bật tiếng báo khi nhận thẻ'}
            >
              {soundEnabled ? <Volume2 size={14} className="text-emerald-400" /> : <VolumeX size={14} />}
            </button>

            <button
              onClick={onClose}
              className="p-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg text-slate-300 hover:text-white cursor-pointer"
              title="Đóng camera"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Main Content */}
        {showingSyncedRemotePanel && (
          /* SIMPLIFIED TV REMOTE CONTROL VIEW (while Laptop/TV displays the Stats Chart) */
          <div className="flex-1 flex flex-col justify-between p-4 sm:p-6 overflow-y-auto bg-gradient-to-b from-slate-950 via-slate-900 to-slate-950">
            <div className="max-w-lg w-full mx-auto space-y-5 my-auto">
              <div className="text-center space-y-2">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-blue-600/20 border border-blue-500/60 flex items-center justify-center">
                  <Monitor size={28} className="text-cyan-300" />
                </div>
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-950 border border-emerald-500/60 text-emerald-300 text-[11px] font-bold">
                  <Radio size={12} className="animate-pulse" />
                  <span>Đang hiện bảng thống kê trên Laptop / TV</span>
                </div>
                <div className="text-3xl font-black text-white pt-1">
                  {stats.total}
                  {classSlots.length > 0 && (
                    <span className="text-lg font-semibold text-slate-400"> / {classSlots.length} HS</span>
                  )}
                </div>
              </div>

              {/* Compact 4-card tally for teacher's quick peek */}
              <div className="grid grid-cols-4 gap-2">
                {(['A', 'B', 'C', 'D'] as PlickersAnswer[]).map(letter => {
                  const count = stats.counts[letter];
                  const pct = stats.total > 0 ? Math.round((count / stats.total) * 100) : 0;
                  const isRight = isAnswerVisible && correctLetter === letter;
                  return (
                    <div
                      key={letter}
                      className={`rounded-2xl p-3 border text-center transition ${
                        isRight
                          ? 'bg-emerald-950/90 border-emerald-400 ring-2 ring-emerald-400/40'
                          : 'bg-slate-900 border-slate-700'
                      }`}
                    >
                      <div className={`w-7 h-7 mx-auto rounded-lg flex items-center justify-center text-xs font-black ${
                        isRight ? 'bg-emerald-500 text-slate-950' : OPTION_COLORS[letter].badge
                      }`}>
                        {letter}
                      </div>
                      <div className="text-2xl font-black mt-1.5">{count}</div>
                      <div className="text-[10px] text-slate-400 font-bold">{pct}%</div>
                    </div>
                  );
                })}
              </div>

              {/* Big thumb-friendly TV control buttons */}
              <div className="space-y-2.5 pt-1">
                <div className="grid grid-cols-2 gap-2.5">
                  <button
                    onClick={() => onToggleAnswer?.(!isAnswerVisible)}
                    className={`py-3.5 px-3 rounded-2xl text-xs sm:text-sm font-black flex items-center justify-center gap-2 border transition cursor-pointer ${
                      isAnswerVisible
                        ? 'bg-emerald-600 border-emerald-400 text-white shadow-lg shadow-emerald-600/30'
                        : 'bg-slate-800 border-slate-600 text-slate-100 hover:bg-slate-700'
                    }`}
                  >
                    {isAnswerVisible ? <EyeOff size={17} /> : <Eye size={17} />}
                    <span>{isAnswerVisible ? 'Ẩn đáp án TV' : 'Hiện đáp án TV'}</span>
                  </button>

                  <button
                    onClick={() => onToggleSolution?.(!isSolutionVisible)}
                    className={`py-3.5 px-3 rounded-2xl text-xs sm:text-sm font-black flex items-center justify-center gap-2 border transition cursor-pointer ${
                      isSolutionVisible
                        ? 'bg-indigo-600 border-indigo-400 text-white shadow-lg shadow-indigo-600/30'
                        : 'bg-slate-800 border-slate-600 text-slate-100 hover:bg-slate-700'
                    }`}
                  >
                    <FileText size={17} />
                    <span>{isSolutionVisible ? 'Ẩn lời giải TV' : 'Hiện lời giải TV'}</span>
                  </button>
                </div>

                {onHideStats && (
                  <button
                    onClick={onHideStats}
                    className="w-full py-3.5 bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white rounded-2xl text-xs sm:text-sm font-bold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ScanLine size={17} className="text-emerald-400" />
                    <span>Đóng thống kê &amp; Quét tiếp</span>
                  </button>
                )}

                {onNavigateQuestion && totalQuestions > 1 && questionIndex < totalQuestions - 1 && (
                  <button
                    onClick={() => onNavigateQuestion(questionIndex + 1)}
                    className="w-full py-4 bg-blue-600 hover:bg-blue-500 text-white rounded-2xl text-sm font-black flex items-center justify-center gap-2 shadow-lg shadow-blue-600/30 cursor-pointer"
                  >
                    <span>Qua câu tiếp theo (Câu {questionIndex + 2})</span>
                    <ChevronRight size={18} />
                  </button>
                )}
              </div>
            </div>

            <div className="pt-4 text-center text-[11px] text-slate-500">
              {correctLetter && !isAnswerVisible && (
                <span>Đáp án đúng (chỉ mình thầy/cô thấy): <strong className="text-slate-300">{correctLetter}</strong></span>
              )}
            </div>
          </div>
        )}

        {/* Keep scanner & video element mounted so resuming from stats is instant with no black screen */}
        <div
          className={
            showingSyncedRemotePanel
              ? 'hidden'
              : 'flex-1 overflow-y-auto lg:overflow-hidden flex flex-col lg:grid lg:grid-cols-12 min-h-0'
          }
        >
            {/* Camera Arena */}
            <div className="lg:col-span-7 bg-black p-2 sm:p-3 flex flex-col items-center justify-center relative flex-1 min-h-[280px] lg:min-h-0">
              {photoToast && (
                <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold shadow-lg flex items-center gap-1.5 whitespace-nowrap">
                  <CheckCircle2 size={14} />
                  <span>{photoToast}</span>
                </div>
              )}

              {cameraError ? (
                <div className="text-center p-6 space-y-3">
                  <p className="text-xs text-rose-300">{cameraError}</p>
                  <button
                    onClick={() => photoInputRef.current?.click()}
                    className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Camera size={15} />
                    <span>Chụp ảnh lớp để quét</span>
                  </button>
                </div>
              ) : (
                <div className="relative inline-block max-w-full max-h-[58vh] lg:max-h-[68vh] rounded-xl overflow-hidden bg-slate-950">
                  <video
                    ref={videoRef}
                    playsInline
                    autoPlay
                    muted
                    className="block max-h-[58vh] lg:max-h-[68vh] max-w-full w-auto h-auto rounded-xl"
                  />
                  {/* Detected card polygons */}
                  {liveDetections.length > 0 && (
                    <>
                      <svg
                        className="absolute inset-0 w-full h-full pointer-events-none"
                        viewBox="0 0 1 1"
                        preserveAspectRatio="none"
                      >
                        {liveDetections.map(det => {
                          const color = OPTION_COLORS[det.answer].stroke;
                          return (
                            <polygon
                              key={`${det.cardNumber}_${det.answer}`}
                              points={det.corners.map(p => `${p.x},${p.y}`).join(' ')}
                              fill="rgba(16, 185, 129, 0.16)"
                              stroke={color}
                              strokeWidth="3"
                              vectorEffect="non-scaling-stroke"
                            />
                          );
                        })}
                      </svg>
                      {liveDetections.map(det => {
                        const st = slotByCard.get(det.cardNumber);
                        const label = st ? `${shortName(st.fullName)} • ${det.answer}` : `#${det.cardNumber} • ${det.answer}`;
                        return (
                          <div
                            key={`lbl_${det.cardNumber}`}
                            className={`absolute -translate-x-1/2 -translate-y-1/2 px-2 py-0.5 rounded-md text-[11px] font-black shadow-lg pointer-events-none whitespace-nowrap border border-white/80 ${OPTION_COLORS[det.answer].badge}`}
                            style={{ left: `${det.center.x * 100}%`, top: `${det.center.y * 100}%` }}
                          >
                            {label}
                          </div>
                        );
                      })}
                    </>
                  )}

                  {/* Top-left compact tally overlay on phones */}
                  <div className="lg:hidden absolute top-2 left-2 px-2.5 py-1 rounded-lg bg-black/75 border border-white/15 text-xs font-black text-white">
                    {stats.total}
                    {classSlots.length > 0 && <span className="text-slate-300 font-semibold">/{classSlots.length} HS</span>}
                  </div>

                  {/* Live detection counter badge */}
                  <div className="absolute bottom-2 left-2 px-2.5 py-1 rounded-lg bg-black/75 border border-white/15 text-[11px] font-semibold text-white flex items-center gap-1.5">
                    <span
                      className={`w-2 h-2 rounded-full ${
                        liveDetections.length > 0 ? 'bg-emerald-400 animate-pulse' : 'bg-slate-400'
                      }`}
                    />
                    <span>
                      {liveDetections.length > 0
                        ? `Đang thấy ${liveDetections.length} thẻ`
                        : 'Đưa camera về phía lớp'}
                    </span>
                  </div>
                </div>
              )}

              {/* Desktop photo scan fallback */}
              <div className="hidden lg:flex mt-3 items-center justify-center gap-2">
                <button
                  onClick={() => photoInputRef.current?.click()}
                  disabled={isScanningPhoto}
                  className="px-3.5 py-1.5 bg-slate-800 hover:bg-slate-700 border border-slate-600 rounded-xl text-xs font-semibold text-slate-100 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isScanningPhoto ? <Loader2 size={14} className="animate-spin" /> : <Camera size={14} />}
                  <span>{isScanningPhoto ? 'Đang quét ảnh...' : 'Chụp ảnh lớp (nét xa 12MP)'}</span>
                </button>
              </div>
            </div>

            {/* PHONE: Simple compact tally strip + optional expandable roster */}
            <div className="lg:hidden bg-slate-900 border-t border-slate-800 px-3 py-2.5 space-y-2 shrink-0">
              <div className="grid grid-cols-4 gap-1.5">
                {(['A', 'B', 'C', 'D'] as PlickersAnswer[]).map(letter => (
                  <div
                    key={letter}
                    className="bg-slate-950 border border-slate-800 rounded-xl px-2 py-1.5 flex items-center justify-between"
                  >
                    <span className={`w-5 h-5 rounded flex items-center justify-center text-[10px] font-black ${OPTION_COLORS[letter].badge}`}>
                      {letter}
                    </span>
                    <span className="text-sm font-black text-white">{stats.counts[letter]}</span>
                  </div>
                ))}
              </div>

              <div className="flex items-center justify-between gap-2 text-[11px]">
                <button
                  onClick={() => setShowMobileRoster(v => !v)}
                  className="text-slate-300 hover:text-white font-semibold flex items-center gap-1 cursor-pointer"
                >
                  {showMobileRoster ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  <span>{showMobileRoster ? 'Ẩn danh sách' : `Danh sách thẻ (${rosterNumbers.length})`}</span>
                </button>
                {stats.total > 0 && (
                  <button
                    onClick={handleClearCurrent}
                    className="text-rose-400 hover:text-rose-300 font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw size={11} />
                    <span>Xóa về 0</span>
                  </button>
                )}
              </div>

              {showMobileRoster && rosterNumbers.length > 0 && (
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-[160px] overflow-y-auto pr-0.5 pt-1">
                  {rosterNumbers.map(cardNum => {
                    const st = slotByCard.get(cardNum);
                    const ans = scannedMap[cardNum];
                    return (
                      <button
                        key={cardNum}
                        onClick={() => handleManualCycle(cardNum)}
                        className={`px-2 py-1.5 rounded-lg border text-left text-[11px] flex items-center justify-between gap-1 cursor-pointer ${
                          ans ? 'bg-slate-800 border-slate-600 text-white' : 'bg-slate-950/60 border-slate-800 text-slate-500'
                        }`}
                      >
                        <span className="truncate font-semibold">
                          #{String(cardNum).padStart(2, '0')} {st ? shortName(st.fullName) : ''}
                        </span>
                        <span className={`px-1.5 py-0.5 rounded text-[10px] font-black shrink-0 ${ans ? OPTION_COLORS[ans].badge : 'bg-slate-800 text-slate-500'}`}>
                          {ans || '—'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* DESKTOP: Full Real-Time A/B/C/D Stats + Roster */}
            <div className="hidden lg:flex lg:col-span-5 bg-slate-900 border-l border-slate-800 p-4 flex-col gap-4 overflow-y-auto">
              {/* Summary */}
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] uppercase font-bold text-slate-400">Đã thu thập</div>
                  <div className="text-2xl font-black text-white">
                    {stats.total}
                    {classSlots.length > 0 && (
                      <span className="text-sm font-semibold text-slate-400"> / {classSlots.length} HS</span>
                    )}
                  </div>
                </div>
                <button
                  onClick={() => setRevealCorrect(v => !v)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border flex items-center gap-1.5 cursor-pointer ${
                    revealCorrect
                      ? 'bg-emerald-600 border-emerald-500 text-white'
                      : 'bg-slate-800 border-slate-700 text-slate-200 hover:bg-slate-700'
                  }`}
                >
                  {revealCorrect ? <EyeOff size={13} /> : <Eye size={13} />}
                  <span>{revealCorrect ? `Đáp án: ${correctLetter || '—'}` : 'Hiện đáp án đúng'}</span>
                </button>
              </div>

              {/* A / B / C / D Bars */}
              <div className="space-y-2.5 bg-slate-950/70 border border-slate-800 rounded-xl p-3.5">
                {(['A', 'B', 'C', 'D'] as PlickersAnswer[]).map(letter => {
                  const count = stats.counts[letter];
                  const pct = stats.total > 0 ? Math.round((count / stats.total) * 100) : 0;
                  const isRight = revealCorrect && correctLetter === letter;
                  return (
                    <div key={letter} className="space-y-1">
                      <div className="flex items-center justify-between text-xs font-bold">
                        <span className="flex items-center gap-1.5">
                          <span className={`w-6 h-6 rounded-md flex items-center justify-center text-xs font-black ${OPTION_COLORS[letter].badge}`}>
                            {letter}
                          </span>
                          {isRight && (
                            <span className="text-[10px] text-emerald-400 font-bold">✓ Đúng</span>
                          )}
                        </span>
                        <span className="text-slate-200">
                          {count} HS <span className="text-slate-400 font-normal">({pct}%)</span>
                        </span>
                      </div>
                      <div className="h-3 bg-slate-800 rounded-full overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${
                            isRight ? 'bg-emerald-500' : OPTION_COLORS[letter].bar
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Student Roster Chips */}
              <div className="flex-1 min-h-[120px] flex flex-col gap-2">
                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span className="font-bold uppercase">
                    {classSlots.length > 0 ? 'Danh sách thẻ lớp (bấm để đổi tay)' : 'Thẻ đã quét'}
                  </span>
                  {stats.total > 0 && (
                    <button
                      onClick={handleClearCurrent}
                      className="text-rose-400 hover:text-rose-300 font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <RotateCcw size={11} />
                      <span>Xóa về 0</span>
                    </button>
                  )}
                </div>

                {rosterNumbers.length === 0 ? (
                  <div className="text-xs text-slate-500 bg-slate-950/50 border border-dashed border-slate-800 rounded-xl p-4 text-center">
                    Chưa có thẻ nào được quét. Khi thẻ xuất hiện trong camera, kết quả sẽ hiện ngay ở đây.
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-1.5 max-h-[240px] overflow-y-auto pr-1">
                    {rosterNumbers.map(cardNum => {
                      const st = slotByCard.get(cardNum);
                      const ans = scannedMap[cardNum];
                      const isRight = Boolean(revealCorrect && ans && correctLetter === ans);
                      const isWrong = Boolean(revealCorrect && ans && correctLetter && correctLetter !== ans);
                      return (
                        <button
                          key={cardNum}
                          onClick={() => handleManualCycle(cardNum)}
                          className={`px-2 py-1.5 rounded-lg border text-left text-[11px] flex items-center justify-between gap-1 transition cursor-pointer ${
                            isRight
                              ? 'bg-emerald-950/80 border-emerald-500 text-emerald-100'
                              : isWrong
                                ? 'bg-rose-950/60 border-rose-700 text-rose-100'
                                : ans
                                  ? 'bg-slate-800 border-slate-600 text-white'
                                  : 'bg-slate-950/60 border-slate-800 text-slate-500 hover:border-slate-600'
                          }`}
                          title="Bấm để nhập/đổi đáp án thủ công nếu thẻ bị che"
                        >
                          <span className="truncate font-semibold">
                            #{String(cardNum).padStart(2, '0')} {st ? shortName(st.fullName) : ''}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-black shrink-0 ${
                              ans ? OPTION_COLORS[ans].badge : 'bg-slate-800 text-slate-500'
                            }`}
                          >
                            {ans || '—'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Desktop Footer actions */}
              <div className="flex items-center gap-2 pt-2 border-t border-slate-800 shrink-0">
                <button
                  onClick={handlePrimaryStatsAction}
                  className="flex-1 py-2.5 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <BarChart2 size={14} />
                  <span>
                    {isSyncedWithSession
                      ? `Chốt & Hiện thống kê TV (${stats.total})`
                      : `Xem biểu đồ chi tiết (${stats.total})`}
                  </span>
                </button>
                <button
                  onClick={onClose}
                  className="px-4 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-semibold cursor-pointer"
                >
                  Xong
                </button>
              </div>
            </div>

            {/* PHONE: Sticky thumb-friendly bottom bar */}
            <div className="lg:hidden px-3 py-2.5 bg-slate-950 border-t border-slate-800 flex items-center gap-2 shrink-0">
              <button
                onClick={() => photoInputRef.current?.click()}
                disabled={isScanningPhoto}
                className="px-3 py-3 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-xl text-xs font-bold text-slate-100 flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shrink-0"
                title="Chụp ảnh lớp nét xa 12MP"
              >
                {isScanningPhoto ? <Loader2 size={15} className="animate-spin" /> : <Camera size={15} />}
                <span>12MP</span>
              </button>

              <button
                onClick={handlePrimaryStatsAction}
                className="flex-1 py-3 bg-blue-600 hover:bg-blue-500 text-white rounded-xl text-xs sm:text-sm font-black flex items-center justify-center gap-1.5 shadow-lg shadow-blue-600/30 cursor-pointer"
              >
                {isSyncedWithSession ? <Lock size={15} /> : <BarChart2 size={15} />}
                <span>
                  {isSyncedWithSession
                    ? `Chốt & Hiện thống kê TV (${stats.total})`
                    : `Chốt & Xem thống kê (${stats.total})`}
                </span>
              </button>
            </div>
        </div>
      </div>
    </div>
  );
}
