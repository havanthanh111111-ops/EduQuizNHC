import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { ClassRoom, Quiz, User } from '../../types';
import {
  CANONICAL_H,
  CANONICAL_W,
  OMRCorners,
  OMRScanRawResult,
  OMRTemplateType,
  PaperGradeSummary,
  TEMPLATE_ANCHORS,
  buildPaperResultRecord,
  detectLiveOMRPreviewFromCanvas,
  OMRLivePreviewResult,
  gradeOMRAgainstQuiz,
  matchStudentFromOMR,
  scanOMRSheetImage,
} from '../../services/omrEngine';
import { getQuizById, saveResult } from '../../services/storage';
import { isStudentInClass } from './ClassManager';
import AnswerSheetPrintModal from './AnswerSheetPrintModal';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Crosshair,
  FileSpreadsheet,
  ImagePlus,
  Loader2,
  Printer,
  RefreshCw,
  Save,
  ScanLine,
  SlidersHorizontal,
  Trash2,
  UserCheck,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';

interface PaperGraderBoardProps {
  quizzes: Quiz[];
  classes: ClassRoom[];
  students: User[];
  initialQuizId?: string | null;
  onQuizUpdated?: (updated: Quiz) => void;
  onResultSaved?: () => void;
  onStudentsUpdated?: (updatedStudents: User[]) => void;
}

interface ScannedSheetItem {
  id: string;
  fileName: string;
  originalDataUrl: string;
  raw: OMRScanRawResult;
  manualCorners: OMRCorners | null;
  offsetX: number;
  offsetY: number;
  matchedStudentId: string;
  matchConfidence: 'exact' | 'digit_match' | 'manual' | 'none';
  matchNote?: string;
  resolvedExamCode: string;
  part1Answers: (string | null)[];
  part2Answers: (('True' | 'False' | 'MULTI' | null)[])[];
  part3Answers: string[];
  part3Ambiguous: boolean[];
  graded: PaperGradeSummary | null;
  isSaving: boolean;
  isSaved: boolean;
  saveError?: string;
}

const fileToDataUrl = (file: File): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Không đọc được file ảnh'));
    reader.readAsDataURL(file);
  });

const playOmrLockChime = () => {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(784, ctx.currentTime);
    osc.frequency.setValueAtTime(1046, ctx.currentTime + 0.06);
    gain.gain.value = 0.045;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.14);
  } catch {
    // ignore audio block
  }
};

const cornerMaxDrift = (a: OMRCorners, b: OMRCorners): number =>
  Math.max(
    Math.hypot(a.tl.x - b.tl.x, a.tl.y - b.tl.y),
    Math.hypot(a.tr.x - b.tr.x, a.tr.y - b.tr.y),
    Math.hypot(a.bl.x - b.bl.x, a.bl.y - b.bl.y),
    Math.hypot(a.br.x - b.br.x, a.br.y - b.br.y)
  );

const TEMPLATE_SHORT_LABEL: Record<OMRTemplateType, string> = {
  eduquiz_2025: 'Mẫu App (EduQuiz)',
  school_8sbd_2025: 'Mẫu trường 8 SBD',
  school_2025: 'Mẫu Bộ GD&ĐT',
};

export default function PaperGraderBoard({
  quizzes,
  classes,
  students,
  initialQuizId,
  onQuizUpdated,
  onResultSaved,
  onStudentsUpdated,
}: PaperGraderBoardProps) {
  const [selectedQuizId, setSelectedQuizId] = useState<string>(initialQuizId || quizzes[0]?.id || '');
  const [fullQuiz, setFullQuiz] = useState<Quiz | null>(null);
  const [isLoadingQuiz, setIsLoadingQuiz] = useState<boolean>(false);

  const [selectedClassId, setSelectedClassId] = useState<string>('all');
  const [templateMode, setTemplateMode] = useState<OMRTemplateType | 'auto'>('auto');
  const [examCodeOverride, setExamCodeOverride] = useState<string>('AUTO');

  const [items, setItems] = useState<ScannedSheetItem[]>([]);
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [scanProgress, setScanProgress] = useState<{ current: number; total: number } | null>(null);
  const [isBatchSaving, setIsBatchSaving] = useState<boolean>(false);
  const [bannerMessage, setBannerMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Print Modal
  const [isPrintModalOpen, setIsPrintModalOpen] = useState<boolean>(false);

  // Inspector view state
  const [inspectorMode, setInspectorMode] = useState<'warped' | 'corners'>('warped');
  const [draggingCorner, setDraggingCorner] = useState<'tl' | 'tr' | 'bl' | 'br' | null>(null);
  const [isRescanningSelected, setIsRescanningSelected] = useState<boolean>(false);
  const cornerContainerRef = useRef<HTMLDivElement | null>(null);

  // Camera capture modal state
  const [isCameraOpen, setIsCameraOpen] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string>('');
  const [autoLockEnabled, setAutoLockEnabled] = useState<boolean>(true);
  const [cameraSoundEnabled, setCameraSoundEnabled] = useState<boolean>(true);
  const [steadyStreak, setSteadyStreak] = useState<number>(0);
  const [videoDims, setVideoDims] = useState<{ w: number; h: number }>({ w: 720, h: 960 });
  const [liveCapturedItem, setLiveCapturedItem] = useState<ScannedSheetItem | null>(null);
  const [livePreview, setLivePreview] = useState<OMRLivePreviewResult | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const prevLiveCornersRef = useRef<OMRCorners | null>(null);
  const steadyStreakRef = useRef<number>(0);
  const isCapturingRef = useRef<boolean>(false);
  const captureCooldownUntilRef = useRef<number>(0);
  const captureFnRef = useRef<(opts?: { keepOpen?: boolean; fallbackCorners?: OMRCorners }) => Promise<void>>(
    async () => {}
  );

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const captureInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialQuizId) setSelectedQuizId(initialQuizId);
  }, [initialQuizId]);

  useEffect(() => {
    if (!selectedQuizId && quizzes.length > 0) {
      setSelectedQuizId(quizzes[0].id);
    }
  }, [quizzes, selectedQuizId]);

  // Load full quiz questions whenever selectedQuizId changes
  useEffect(() => {
    if (!selectedQuizId) {
      setFullQuiz(null);
      return;
    }
    let cancelled = false;
    setIsLoadingQuiz(true);
    getQuizById(selectedQuizId, true)
      .then(q => {
        if (!cancelled) setFullQuiz(q);
      })
      .catch(() => {
        if (!cancelled) setFullQuiz(null);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingQuiz(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedQuizId]);

  // Re-grade all queued items when fullQuiz changes
  useEffect(() => {
    if (!fullQuiz) return;
    setItems(prev =>
      prev.map(item => ({
        ...item,
        graded: gradeOMRAgainstQuiz(fullQuiz, {
          examCode: item.resolvedExamCode,
          part1Answers: item.part1Answers,
          part2Answers: item.part2Answers,
          part3Answers: item.part3Answers,
          part3Ambiguous: item.part3Ambiguous,
        }),
      }))
    );
  }, [fullQuiz]);

  // Clean up camera stream on close or unmount
  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!isCameraOpen) {
      stopCamera();
      setLivePreview(null);
      setLiveCapturedItem(null);
      setSteadyStreak(0);
      steadyStreakRef.current = 0;
      prevLiveCornersRef.current = null;
      return;
    }
    let cancelled = false;
    setCameraError('');
    setLivePreview(null);
    setLiveCapturedItem(null);
    setSteadyStreak(0);
    steadyStreakRef.current = 0;
    prevLiveCornersRef.current = null;
    captureCooldownUntilRef.current = Date.now() + 500;
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Trình duyệt hiện tại không hỗ trợ truy cập Camera trực tiếp.');
      return;
    }

    const isPortraitViewport =
      typeof window !== 'undefined' ? window.innerHeight >= window.innerWidth : true;
    const videoConstraints: MediaTrackConstraints = {
      facingMode: { ideal: 'environment' },
      width: { ideal: isPortraitViewport ? 1440 : 1920 },
      height: { ideal: isPortraitViewport ? 1920 : 1440 },
    };

    navigator.mediaDevices
      .getUserMedia({ video: videoConstraints, audio: false })
      .then(stream => {
        if (cancelled) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      })
      .catch(err => {
        if (!cancelled) {
          setCameraError('Không mở được Camera: ' + (err?.message || 'Vui lòng cấp quyền Camera'));
        }
      });

    return () => {
      cancelled = true;
      stopCamera();
    };
  }, [isCameraOpen, stopCamera]);

  // Live 4-corner + filled-bubble overlay & steady auto-lock (chống rung tay khi chụp)
  useEffect(() => {
    if (!isCameraOpen || cameraError || scanProgress || liveCapturedItem) return;
    const previewCanvas = document.createElement('canvas');
    const previewCtx = previewCanvas.getContext('2d', { willReadFrequently: true });
    if (!previewCtx) return;

    const timer = window.setInterval(() => {
      if (isCapturingRef.current) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
        return;
      }
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      setVideoDims(prev => (prev.w === vw && prev.h === vh ? prev : { w: vw, h: vh }));

      const maxEdge = 680;
      const scale = Math.min(1, maxEdge / Math.max(vw, vh));
      const pw = Math.max(1, Math.round(vw * scale));
      const ph = Math.max(1, Math.round(vh * scale));
      if (previewCanvas.width !== pw || previewCanvas.height !== ph) {
        previewCanvas.width = pw;
        previewCanvas.height = ph;
      }
      previewCtx.drawImage(video, 0, 0, pw, ph);
      const det = detectLiveOMRPreviewFromCanvas(previewCanvas, templateMode);
      setLivePreview(det);

      if (!det.autoDetected) {
        steadyStreakRef.current = 0;
        prevLiveCornersRef.current = null;
        setSteadyStreak(0);
        return;
      }

      const prevC = prevLiveCornersRef.current;
      prevLiveCornersRef.current = det.corners;
      const drift = prevC ? cornerMaxDrift(prevC, det.corners) : 1;
      const isSharpEnough = det.sharpness >= 5.5;
      const isRealSheet = det.ringScore >= 6;
      const isSteady = drift <= 0.025;

      if (isRealSheet && isSharpEnough && isSteady) {
        steadyStreakRef.current = Math.min(3, steadyStreakRef.current + 1);
      } else if (isRealSheet && drift <= 0.045) {
        steadyStreakRef.current = Math.max(1, steadyStreakRef.current);
      } else {
        steadyStreakRef.current = 0;
      }
      setSteadyStreak(steadyStreakRef.current);

      if (
        autoLockEnabled &&
        steadyStreakRef.current >= 3 &&
        Date.now() >= captureCooldownUntilRef.current &&
        !isCapturingRef.current
      ) {
        if (cameraSoundEnabled) playOmrLockChime();
        steadyStreakRef.current = 0;
        setSteadyStreak(0);
        void captureFnRef.current({ keepOpen: true, fallbackCorners: det.corners });
      }
    }, 260);

    return () => {
      window.clearInterval(timer);
    };
  }, [isCameraOpen, cameraError, scanProgress, templateMode, autoLockEnabled, cameraSoundEnabled, liveCapturedItem]);

  const activeClassObj = useMemo(
    () => classes.find(c => c.id === selectedClassId),
    [classes, selectedClassId]
  );

  const classStudentPool = useMemo(() => {
    const allStudents = students.filter(s => s.role === 'student');
    const base = activeClassObj
      ? allStudents.filter(s => isStudentInClass(s, activeClassObj))
      : allStudents;
    return [...base].sort((a, b) => (a.studentCode || a.fullName).localeCompare(b.studentCode || b.fullName));
  }, [students, activeClassObj]);

  const allStudentsSorted = useMemo(
    () =>
      students
        .filter(s => s.role === 'student')
        .sort((a, b) => (a.studentCode || a.fullName).localeCompare(b.studentCode || b.fullName)),
    [students]
  );

  const selectedItem = useMemo(
    () => items.find(i => i.id === selectedItemId) || null,
    [items, selectedItemId]
  );

  const createScannedItemFromImage = useCallback(
    async (
      fileName: string,
      dataUrl: string,
      overrideCorners?: OMRCorners | null,
      offsetX = 0,
      offsetY = 0
    ): Promise<ScannedSheetItem> => {
      const raw = await scanOMRSheetImage(dataUrl, {
        template: templateMode,
        manualCorners: overrideCorners,
        offsetX,
        offsetY,
      });

      const resolvedExamCode =
        examCodeOverride !== 'AUTO'
          ? examCodeOverride
          : raw.qrExamCode || raw.examCodeDigits.replace(/\?/g, '') || '000';

      const matched = matchStudentFromOMR(raw, students, selectedClassId, activeClassObj?.name);

      const graded = fullQuiz
        ? gradeOMRAgainstQuiz(fullQuiz, {
            examCode: resolvedExamCode,
            part1Answers: raw.part1Answers,
            part2Answers: raw.part2Answers,
            part3Answers: raw.part3Answers,
            part3Ambiguous: raw.part3Ambiguous,
          })
        : null;

      return {
        id: `scan_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        fileName,
        originalDataUrl: dataUrl,
        raw,
        manualCorners: overrideCorners || null,
        offsetX,
        offsetY,
        matchedStudentId: matched.student?.id || '',
        matchConfidence: matched.confidence,
        matchNote: matched.note,
        resolvedExamCode,
        part1Answers: raw.part1Answers,
        part2Answers: raw.part2Answers,
        part3Answers: raw.part3Answers,
        part3Ambiguous: raw.part3Ambiguous,
        graded,
        isSaving: false,
        isSaved: false,
      };
    },
    [templateMode, examCodeOverride, students, selectedClassId, activeClassObj, fullQuiz]
  );

  const handleFilesUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    e.target.value = '';

    setBannerMessage(null);
    setScanProgress({ current: 0, total: files.length });

    const added: ScannedSheetItem[] = [];
    for (let i = 0; i < files.length; i++) {
      setScanProgress({ current: i + 1, total: files.length });
      try {
        const dataUrl = await fileToDataUrl(files[i]);
        const item = await createScannedItemFromImage(files[i].name, dataUrl);
        added.push(item);
      } catch (err: any) {
        setBannerMessage({
          type: 'error',
          text: `Không thể quét file "${files[i].name}": ${err?.message || 'Lỗi ảnh'}`,
        });
      }
    }

    setScanProgress(null);
    if (added.length > 0) {
      setItems(prev => [...added, ...prev]);
      setSelectedItemId(added[0].id);
      setInspectorMode('warped');
    }
  };

  const handleCaptureCameraFrame = useCallback(
    async (opts?: { keepOpen?: boolean; fallbackCorners?: OMRCorners }) => {
      const video = videoRef.current;
      if (!video || video.videoWidth === 0 || isCapturingRef.current) return;
      isCapturingRef.current = true;
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        isCapturingRef.current = false;
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.94);

      setScanProgress({ current: 1, total: 1 });
      try {
        let item = await createScannedItemFromImage(
          `Camera_${new Date().toLocaleTimeString('vi-VN').replace(/:/g, '-')}.jpg`,
          dataUrl
        );
        // Nếu ảnh full-res trượt góc mà frame live vừa chốt được 4 góc chuẩn thì dùng lại 4 góc đó
        if (!item.raw.cornersAutoDetected && opts?.fallbackCorners) {
          item = await createScannedItemFromImage(item.fileName, dataUrl, opts.fallbackCorners);
        }

        setItems(prev => [item, ...prev]);
        setSelectedItemId(item.id);
        setInspectorMode(item.raw.cornersAutoDetected || item.manualCorners ? 'warped' : 'corners');
        if (!item.raw.cornersAutoDetected && !item.manualCorners) {
          setBannerMessage({
            type: 'error',
            text: 'Chưa tự động bắt đủ 4 góc đen của phiếu. Hãy kéo lại 4 góc thủ công ở khung kiểm tra hoặc chụp lại cho rõ nét hơn.',
          });
        } else {
          setBannerMessage(null);
        }

        if (opts?.keepOpen) {
          setLiveCapturedItem(item);
        } else {
          setIsCameraOpen(false);
        }
      } catch (err: any) {
        setCameraError(err?.message || 'Không quét được ảnh vừa chụp.');
      } finally {
        setScanProgress(null);
        isCapturingRef.current = false;
      }
    },
    [createScannedItemFromImage]
  );
  captureFnRef.current = handleCaptureCameraFrame;

  const handleResumeNextSheet = () => {
    setLiveCapturedItem(null);
    setLivePreview(null);
    setSteadyStreak(0);
    steadyStreakRef.current = 0;
    prevLiveCornersRef.current = null;
    captureCooldownUntilRef.current = Date.now() + 1400;
  };

  // Re-run OMR on selected sheet using calibrated corners & X/Y offsets
  const handleRescanSelected = async (
    targetItem: ScannedSheetItem,
    cornersToUse?: OMRCorners | null,
    nextOffsetX?: number,
    nextOffsetY?: number
  ) => {
    setIsRescanningSelected(true);
    try {
      const ox = nextOffsetX ?? targetItem.offsetX;
      const oy = nextOffsetY ?? targetItem.offsetY;
      const c = cornersToUse !== undefined ? cornersToUse : targetItem.manualCorners || targetItem.raw.corners;
      const raw = await scanOMRSheetImage(targetItem.originalDataUrl, {
        template: templateMode,
        manualCorners: c,
        offsetX: ox,
        offsetY: oy,
      });

      const resolvedExamCode =
        examCodeOverride !== 'AUTO'
          ? examCodeOverride
          : raw.qrExamCode || raw.examCodeDigits.replace(/\?/g, '') || targetItem.resolvedExamCode || '000';

      const matched =
        targetItem.matchConfidence === 'manual' && targetItem.matchedStudentId
          ? {
              student: students.find(s => s.id === targetItem.matchedStudentId) || null,
              confidence: 'manual' as const,
              note: targetItem.matchNote,
            }
          : matchStudentFromOMR(raw, students, selectedClassId, activeClassObj?.name);

      const graded = fullQuiz
        ? gradeOMRAgainstQuiz(fullQuiz, {
            examCode: resolvedExamCode,
            part1Answers: raw.part1Answers,
            part2Answers: raw.part2Answers,
            part3Answers: raw.part3Answers,
            part3Ambiguous: raw.part3Ambiguous,
          })
        : null;

      setItems(prev =>
        prev.map(it =>
          it.id !== targetItem.id
            ? it
            : {
                ...it,
                raw,
                manualCorners: c,
                offsetX: ox,
                offsetY: oy,
                matchedStudentId: matched.student?.id || '',
                matchConfidence: matched.confidence,
                matchNote: matched.note,
                resolvedExamCode,
                part1Answers: raw.part1Answers,
                part2Answers: raw.part2Answers,
                part3Answers: raw.part3Answers,
                part3Ambiguous: raw.part3Ambiguous,
                graded,
                isSaved: false,
              }
        )
      );
    } finally {
      setIsRescanningSelected(false);
    }
  };

  // Draggable 4-corner handler
  const handleCornerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingCorner || !selectedItem || !cornerContainerRef.current) return;
    const rect = cornerContainerRef.current.getBoundingClientRect();
    const nx = Math.max(0.005, Math.min(0.995, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0.005, Math.min(0.995, (e.clientY - rect.top) / rect.height));
    const baseCorners = selectedItem.manualCorners || selectedItem.raw.corners;
    const nextCorners: OMRCorners = { ...baseCorners, [draggingCorner]: { x: nx, y: ny } };
    setItems(prev =>
      prev.map(it => (it.id === selectedItem.id ? { ...it, manualCorners: nextCorners } : it))
    );
  };

  // Update answer or student/exam code directly in table/inspector
  const updateItemField = (
    itemId: string,
    updater: (it: ScannedSheetItem) => ScannedSheetItem
  ) => {
    setItems(prev => prev.map(it => (it.id === itemId ? updater(it) : it)));
  };

  const handleSetStudentForRow = (itemId: string, studentId: string) => {
    const st = students.find(s => s.id === studentId);
    updateItemField(itemId, it => ({
      ...it,
      matchedStudentId: studentId,
      matchConfidence: st ? 'manual' : 'none',
      matchNote: st ? 'Chọn thủ công' : 'Chưa khớp học sinh',
      isSaved: false,
    }));
  };

  const handleSetExamCodeForRow = (itemId: string, code: string) => {
    updateItemField(itemId, it => {
      const graded = fullQuiz
        ? gradeOMRAgainstQuiz(fullQuiz, {
            examCode: code,
            part1Answers: it.part1Answers,
            part2Answers: it.part2Answers,
            part3Answers: it.part3Answers,
            part3Ambiguous: it.part3Ambiguous,
          })
        : it.graded;
      return {
        ...it,
        resolvedExamCode: code,
        graded,
        isSaved: false,
      };
    });
  };

  const handleEditPart1 = (itemId: string, qIdx: number, val: string | null) => {
    updateItemField(itemId, it => {
      const nextP1 = [...it.part1Answers];
      nextP1[qIdx] = val;
      const graded = fullQuiz
        ? gradeOMRAgainstQuiz(fullQuiz, {
            examCode: it.resolvedExamCode,
            part1Answers: nextP1,
            part2Answers: it.part2Answers,
            part3Answers: it.part3Answers,
            part3Ambiguous: it.part3Ambiguous,
          })
        : it.graded;
      return { ...it, part1Answers: nextP1, graded, isSaved: false };
    });
  };

  const handleEditPart2 = (
    itemId: string,
    qIdx: number,
    subIdx: number,
    val: 'True' | 'False' | null
  ) => {
    updateItemField(itemId, it => {
      const nextP2 = it.part2Answers.map(arr => [...arr]);
      if (!nextP2[qIdx]) nextP2[qIdx] = [null, null, null, null];
      nextP2[qIdx][subIdx] = val;
      const graded = fullQuiz
        ? gradeOMRAgainstQuiz(fullQuiz, {
            examCode: it.resolvedExamCode,
            part1Answers: it.part1Answers,
            part2Answers: nextP2,
            part3Answers: it.part3Answers,
            part3Ambiguous: it.part3Ambiguous,
          })
        : it.graded;
      return { ...it, part2Answers: nextP2, graded, isSaved: false };
    });
  };

  const handleEditPart3 = (itemId: string, qIdx: number, val: string) => {
    updateItemField(itemId, it => {
      const nextP3 = [...it.part3Answers];
      nextP3[qIdx] = val;
      const nextAmb = [...it.part3Ambiguous];
      nextAmb[qIdx] = false;
      const graded = fullQuiz
        ? gradeOMRAgainstQuiz(fullQuiz, {
            examCode: it.resolvedExamCode,
            part1Answers: it.part1Answers,
            part2Answers: it.part2Answers,
            part3Answers: nextP3,
            part3Ambiguous: nextAmb,
          })
        : it.graded;
      return { ...it, part3Answers: nextP3, part3Ambiguous: nextAmb, graded, isSaved: false };
    });
  };

  const saveSingleItem = async (item: ScannedSheetItem): Promise<boolean> => {
    if (!fullQuiz || !item.graded || !item.matchedStudentId) return false;
    const student = students.find(s => s.id === item.matchedStudentId);
    if (!student) return false;

    updateItemField(item.id, it => ({ ...it, isSaving: true, saveError: undefined }));
    try {
      const record = buildPaperResultRecord(fullQuiz, student, item.graded);
      await saveResult(record);
      updateItemField(item.id, it => ({ ...it, isSaving: false, isSaved: true }));
      onResultSaved?.();
      return true;
    } catch (err: any) {
      updateItemField(item.id, it => ({
        ...it,
        isSaving: false,
        saveError: err?.message || 'Lỗi lưu kết quả',
      }));
      return false;
    }
  };

  const handleBatchSaveAll = async () => {
    if (!fullQuiz) return;
    const ready = items.filter(it => !it.isSaved && it.matchedStudentId && it.graded);
    if (ready.length === 0) {
      setBannerMessage({
        type: 'error',
        text: 'Không có bài mới hợp lệ nào (cần đã chọn học sinh và chưa lưu).',
      });
      return;
    }

    setIsBatchSaving(true);
    setBannerMessage(null);
    let ok = 0;
    for (const item of ready) {
      const success = await saveSingleItem(item);
      if (success) ok++;
    }
    setIsBatchSaving(false);
    setBannerMessage({
      type: ok > 0 ? 'success' : 'error',
      text:
        ok > 0
          ? `Đã lưu thành công ${ok}/${ready.length} bài thi giấy vào Bảng điểm (và tự động cập nhật dữ liệu CTT).`
          : 'Không lưu được bài nào, vui lòng kiểm tra lại kết nối.',
    });
  };

  const handleExportResultsExcel = () => {
    if (items.length === 0) return;
    const rows: any[][] = [
      ['STT', 'Tên file ảnh', 'Mã HS / SBD đọc được', 'Mã HS hệ thống', 'Họ và tên', 'Lớp', 'Mã đề', 'Đúng / Tổng', 'Điểm', 'Trạng thái'],
    ];

    items.forEach((it, idx) => {
      const st = students.find(s => s.id === it.matchedStudentId);
      rows.push([
        idx + 1,
        it.fileName,
        it.raw.qrStudentCode || it.raw.sbdDigits,
        st?.studentCode || '',
        st?.fullName || 'Chưa khớp',
        st?.className || '',
        it.resolvedExamCode,
        it.graded ? `${it.graded.correctCount}/${it.graded.totalQuestions}` : '—',
        it.graded ? it.graded.score : 0,
        it.isSaved ? 'Đã lưu' : 'Chờ lưu',
      ]);
    });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet(rows);
    ws['!cols'] = [
      { wch: 6 },
      { wch: 24 },
      { wch: 18 },
      { wch: 14 },
      { wch: 24 },
      { wch: 10 },
      { wch: 10 },
      { wch: 12 },
      { wch: 10 },
      { wch: 12 },
    ];
    XLSX.utils.book_append_sheet(wb, ws, 'Ket_Qua_Cham_Giay');
    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([wbout], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Cham_Bai_Giay_${(fullQuiz?.title || 'DeThi').replace(/\s+/g, '_')}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Helper counts
  const stats = useMemo(() => {
    const total = items.length;
    const matched = items.filter(i => Boolean(i.matchedStudentId)).length;
    const saved = items.filter(i => i.isSaved).length;
    const withWarnings = items.filter(
      i =>
        !i.matchedStudentId ||
        i.raw.warnings.length > 0 ||
        (i.graded?.details.some(d => d.isAmbiguous) ?? false)
    ).length;
    const avgScore =
      total > 0
        ? (items.reduce((sum, it) => sum + (it.graded?.score || 0), 0) / total).toFixed(2)
        : '0.00';
    return { total, matched, saved, withWarnings, avgScore };
  }, [items]);

  const studentSelectOptions = useMemo(() => {
    return classStudentPool.length > 0 ? classStudentPool : allStudentsSorted;
  }, [classStudentPool, allStudentsSorted]);

  const getRowWarnings = (item: ScannedSheetItem): string[] => {
    const w: string[] = [];
    if (!item.matchedStudentId) w.push('Chưa khớp HS');
    if (item.raw.warnings.length > 0) w.push('Kiểm tra 4 góc');
    if (item.graded?.details.some(d => d.isAmbiguous)) w.push('Có câu tô >= 2 ô');
    return w;
  };

  return (
    <div className="space-y-5">
      {/* Header Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 flex flex-col gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-slate-900 text-white shrink-0">
              <ScanLine size={18} />
            </div>
            <h1 className="text-lg font-bold text-slate-900">
              Chấm Bài Giấy OMR Chuẩn 2025
            </h1>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Quét ảnh bài làm, đọc mã học sinh (QR / SBD số) và chấm điểm trực tiếp trên trình duyệt — hoàn toàn miễn phí, không dùng API Key.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-slate-100">
          <button
            onClick={() => setIsPrintModalOpen(true)}
            disabled={!fullQuiz}
            className="px-3.5 py-2.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <Printer size={14} className="text-blue-600" />
            In Phiếu & Trộn Mã Đề
          </button>

          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={Boolean(scanProgress)}
            className="px-3.5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <ImagePlus size={14} />
            Tải ảnh bài làm
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={handleFilesUpload}
          />
          <input
            ref={captureInputRef}
            type="file"
            accept="image/*"
            capture="environment"
            className="hidden"
            onChange={e => {
              setIsCameraOpen(false);
              handleFilesUpload(e);
            }}
          />

          <button
            onClick={() => captureInputRef.current?.click()}
            disabled={Boolean(scanProgress)}
            className="px-3.5 py-2.5 bg-slate-900 hover:bg-black text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <Camera size={14} />
            Chụp bằng ĐT
          </button>

          <button
            onClick={() => setIsCameraOpen(true)}
            disabled={Boolean(scanProgress)}
            className="px-3.5 py-2.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <Camera size={14} className="text-slate-600" />
            Camera trực tiếp
          </button>

          {items.length > 0 && (
            <>
              <button
                onClick={handleExportResultsExcel}
                className="px-3.5 py-2.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <FileSpreadsheet size={14} className="text-emerald-600" />
                Xuất Excel
              </button>
              <button
                onClick={handleBatchSaveAll}
                disabled={isBatchSaving}
                className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {isBatchSaving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                Lưu tất cả vào Bảng điểm
              </button>
            </>
          )}
        </div>
      </div>

      {/* Config Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            Đề thi áp dụng đáp án
          </label>
          <div className="relative">
            <select
              value={selectedQuizId}
              onChange={e => setSelectedQuizId(e.target.value)}
              className="w-full px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white focus:outline-none focus:border-blue-500"
            >
              {quizzes.map(q => (
                <option key={q.id} value={q.id}>
                  [Khối {q.grade}] {q.title}
                </option>
              ))}
            </select>
            {isLoadingQuiz && (
              <Loader2 size={14} className="animate-spin text-blue-600 absolute right-8 top-2.5" />
            )}
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            Lớp đối soát Mã HS (VD: HS11A08)
          </label>
          <select
            value={selectedClassId}
            onChange={e => setSelectedClassId(e.target.value)}
            className="w-full px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white focus:outline-none focus:border-blue-500"
          >
            <option value="all">Tất cả lớp ({students.length} HS)</option>
            {classes.map(c => {
              const cnt = students.filter(s => s.role === 'student' && isStudentInClass(s, c)).length;
              return (
                <option key={c.id} value={c.id}>
                  Lớp {c.name} ({c.academicYear}) — {cnt} HS
                </option>
              );
            })}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">Mẫu phiếu giấy</label>
          <select
            value={templateMode}
            onChange={e => setTemplateMode(e.target.value as OMRTemplateType | 'auto')}
            className="w-full px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white focus:outline-none focus:border-blue-500"
          >
            <option value="auto">Tự động nhận diện</option>
            <option value="eduquiz_2025">Phiếu in từ EduQuiz 2025</option>
            <option value="school_8sbd_2025">Phiếu A4 8 SBD - 4 Mã đề (001-A4-8SBD-4MD)</option>
            <option value="school_2025">Phiếu giấy trường (Bộ GD 2025)</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
            Mã đề khi chấm
          </label>
          <select
            value={examCodeOverride}
            onChange={e => setExamCodeOverride(e.target.value)}
            className="w-full px-3 py-2 text-xs font-medium border border-slate-200 rounded-xl bg-white focus:outline-none focus:border-blue-500 tabular-nums"
          >
              <option value="AUTO">Tự đọc trên phiếu / QR</option>
            <option value="000">Dùng thứ tự gốc của Đề (000)</option>
            {(fullQuiz?.paperVariants || []).map(v => (
              <option key={v.code} value={v.code}>
                Cố định Mã đề {v.code}
              </option>
            ))}
          </select>
        </div>

        {fullQuiz && (
          <div className="sm:col-span-2 lg:col-span-4 pt-2 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 tabular-nums">
            <span>
              Cấu trúc đề đang chọn:{' '}
              <b className="text-slate-900">
                {(fullQuiz.questions || []).filter(q => q.type === 'mcq').length} câu Phần I (TN)
              </b>
              {' • '}
              <b className="text-slate-900">
                {(fullQuiz.questions || []).filter(q => q.type === 'group-tf').length} câu Phần II (Đúng/Sai)
              </b>
              {' • '}
              <b className="text-slate-900">
                {(fullQuiz.questions || []).filter(q => q.type === 'short').length} câu Phần III (TLN)
              </b>
            </span>
            <span className="text-slate-500">
              Trên iPhone/ĐT nên dùng <b>Chụp bằng ĐT</b> để lấy ảnh gốc đủ nét cả 3 phần.
            </span>
          </div>
        )}
      </div>

      {/* Progress / Feedback */}
      {scanProgress && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl px-4 py-3 flex items-center gap-3 text-xs font-semibold text-blue-800">
          <Loader2 size={16} className="animate-spin shrink-0" />
          <span className="tabular-nums">
            Đang căn phẳng phối cảnh & đọc đáp án tờ {scanProgress.current}/{scanProgress.total}...
          </span>
        </div>
      )}

      {bannerMessage && (
        <div
          className={`px-4 py-3 rounded-xl border text-xs font-medium flex items-center justify-between ${
            bannerMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          <span>{bannerMessage.text}</span>
          <button onClick={() => setBannerMessage(null)} className="ml-3 opacity-70 hover:opacity-100">
            <X size={14} />
          </button>
        </div>
      )}

      {/* KPI Summary Strip */}
      {items.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Tổng bài đã quét</div>
            <div className="text-xl font-bold text-slate-900 mt-0.5 tabular-nums">{stats.total}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Khớp học sinh</div>
            <div className="text-xl font-bold text-emerald-700 mt-0.5 tabular-nums">
              {stats.matched}/{stats.total}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Cần rà soát</div>
            <div className="text-xl font-bold text-amber-600 mt-0.5 tabular-nums">{stats.withWarnings}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Điểm trung bình</div>
            <div className="text-xl font-bold text-blue-700 mt-0.5 tabular-nums">{stats.avgScore}</div>
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-3.5">
            <div className="text-[11px] font-medium text-slate-500">Đã lưu Bảng điểm</div>
            <div className="text-xl font-bold text-slate-900 mt-0.5 tabular-nums">
              {stats.saved}/{stats.total}
            </div>
          </div>
        </div>
      )}

      {/* Empty State */}
      {items.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-700 mx-auto flex items-center justify-center">
            <ScanLine size={24} />
          </div>
          <div className="max-w-lg mx-auto space-y-1.5">
            <h3 className="text-sm font-bold text-slate-900">Chưa có bài thi giấy nào trong hàng chờ</h3>
            <p className="text-xs text-slate-500 leading-relaxed">
              Bước 1: Nhấn <b>In Phiếu & Trộn Mã Đề</b> để in phiếu A4 (có sẵn mã QR từng học sinh) hoặc phát phiếu giấy của trường.
              <br />
              Bước 2: Chụp ảnh bằng điện thoại hoặc máy scan rồi nhấn <b>Tải ảnh bài làm</b> để chấm hàng loạt.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            <button
              onClick={() => setIsPrintModalOpen(true)}
              disabled={!fullQuiz}
              className="px-4 py-2.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-800 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Printer size={14} />
              In Phiếu 2025 & Trộn Mã Đề
            </button>
            <button
              onClick={() => fileInputRef.current?.click()}
              disabled={Boolean(scanProgress)}
              className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <ImagePlus size={14} />
              Tải ảnh bài làm ngay
            </button>
            <button
              onClick={() => captureInputRef.current?.click()}
              disabled={Boolean(scanProgress)}
              className="px-4 py-2.5 bg-slate-900 hover:bg-black text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Camera size={14} />
              Chụp trực tiếp trên ĐT
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Queue Table */}
          <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                Danh sách bài đã quét ({items.length}) — Nhấp vào 1 dòng để đối chiếu ô tô
              </h3>
              <button
                onClick={() => {
                  setItems([]);
                  setSelectedItemId(null);
                }}
                className="text-xs font-medium text-slate-500 hover:text-red-600 cursor-pointer"
              >
                Xóa tất cả hàng chờ
              </button>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] font-semibold uppercase text-slate-500 bg-white">
                    <th className="py-2.5 px-3 w-10">#</th>
                    <th className="py-2.5 px-3 w-14">Ảnh</th>
                    <th className="py-2.5 px-3">QR / SBD đọc được</th>
                    <th className="py-2.5 px-3 min-w-[220px]">Học sinh</th>
                    <th className="py-2.5 px-3 w-28">Mã đề</th>
                    <th className="py-2.5 px-3 text-center">Đúng / Tổng</th>
                    <th className="py-2.5 px-3">Cảnh báo</th>
                    <th className="py-2.5 px-3 text-right">Điểm</th>
                    <th className="py-2.5 px-3 text-right w-36">Lưu điểm</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {items.map((item, idx) => {
                    const rowWarnings = getRowWarnings(item);
                    const isSelected = item.id === selectedItemId;
                    return (
                      <tr
                        key={item.id}
                        onClick={() => setSelectedItemId(item.id)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-2.5 px-3 font-semibold text-slate-500 tabular-nums">{idx + 1}</td>
                        <td className="py-2.5 px-3">
                          <img
                            src={item.raw.warpedImageDataUrl}
                            alt={item.fileName}
                            className="w-9 h-12 object-cover rounded border border-slate-200 bg-slate-100"
                          />
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700 tabular-nums">
                          {item.raw.qrStudentCode ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-blue-50 text-blue-700 border border-blue-200 rounded font-semibold">
                              QR: {item.raw.qrStudentCode}
                            </span>
                          ) : (
                            <span>SBD: {item.raw.sbdDigits}</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3" onClick={e => e.stopPropagation()}>
                          <select
                            value={item.matchedStudentId}
                            onChange={e => handleSetStudentForRow(item.id, e.target.value)}
                            className={`w-full px-2.5 py-1.5 text-xs border rounded-lg bg-white ${
                              item.matchedStudentId
                                ? 'border-slate-200 text-slate-900 font-medium'
                                : 'border-amber-300 text-amber-800 bg-amber-50'
                            }`}
                          >
                            <option value="">-- Chọn học sinh thủ công --</option>
                            {studentSelectOptions.map(st => (
                              <option key={st.id} value={st.id}>
                                {st.sbd ? `[SBD ${st.sbd}] ` : ''}
                                {st.studentCode ? `${st.studentCode} — ` : ''}
                                {st.fullName} {st.className ? `(${st.className})` : ''}
                              </option>
                            ))}
                            {studentSelectOptions.length !== allStudentsSorted.length && (
                              <optgroup label="Học sinh lớp khác">
                                {allStudentsSorted
                                  .filter(s => !studentSelectOptions.some(o => o.id === s.id))
                                  .map(st => (
                                    <option key={st.id} value={st.id}>
                                      {st.sbd ? `[SBD ${st.sbd}] ` : ''}
                                      {st.studentCode ? `${st.studentCode} — ` : ''}
                                      {st.fullName} ({st.className || 'Chưa phân lớp'})
                                    </option>
                                  ))}
                              </optgroup>
                            )}
                          </select>
                        </td>
                        <td className="py-2.5 px-3" onClick={e => e.stopPropagation()}>
                          <select
                            value={item.resolvedExamCode}
                            onChange={e => handleSetExamCodeForRow(item.id, e.target.value)}
                            className="w-full px-2 py-1.5 text-xs font-mono border border-slate-200 rounded-lg bg-white tabular-nums"
                          >
                            <option value="000">Gốc (000)</option>
                            {(fullQuiz?.paperVariants || []).map(v => (
                              <option key={v.code} value={v.code}>
                                Mã {v.code}
                              </option>
                            ))}
                            {item.resolvedExamCode !== '000' &&
                              !(fullQuiz?.paperVariants || []).some(v => v.code === item.resolvedExamCode) && (
                                <option value={item.resolvedExamCode}>Đọc: {item.resolvedExamCode}</option>
                              )}
                          </select>
                        </td>
                        <td className="py-2.5 px-3 text-center tabular-nums text-slate-700 font-medium">
                          {item.graded ? `${item.graded.correctCount}/${item.graded.totalQuestions}` : '—'}
                        </td>
                        <td className="py-2.5 px-3">
                          {rowWarnings.length > 0 ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[11px] font-medium">
                              <AlertTriangle size={12} />
                              {rowWarnings[0]}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-emerald-700 text-[11px] font-medium">
                              <UserCheck size={12} />
                              Hợp lệ
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-right font-bold text-slate-900 text-sm tabular-nums">
                          {item.graded ? item.graded.score.toFixed(2) : '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right" onClick={e => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1.5">
                            {item.isSaved ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-lg text-[11px] font-semibold whitespace-nowrap">
                                <CheckCircle2 size={12} />
                                Đã lưu
                              </span>
                            ) : (
                              <button
                                onClick={() => saveSingleItem(item)}
                                disabled={item.isSaving || !item.matchedStudentId || !item.graded}
                                className="px-2.5 py-1.5 bg-slate-900 hover:bg-black text-white rounded-lg text-[11px] font-semibold whitespace-nowrap cursor-pointer disabled:opacity-40"
                              >
                                {item.isSaving ? <Loader2 size={12} className="animate-spin" /> : 'Lưu điểm'}
                              </button>
                            )}
                            <button
                              onClick={() => {
                                setItems(prev => prev.filter(x => x.id !== item.id));
                                if (selectedItemId === item.id) setSelectedItemId(null);
                              }}
                              className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg cursor-pointer"
                              title="Xóa bài này khỏi hàng chờ"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Interactive Inspector Split Panel */}
          {selectedItem && (
            <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-800 truncate">
                    Soi phiếu & Sửa đáp án: {selectedItem.fileName}
                  </h3>
                  <span className="text-xs text-slate-500 tabular-nums">
                    (
                    {selectedItem.raw.templateUsed === 'eduquiz_2025'
                      ? 'Mẫu EduQuiz 2025'
                      : selectedItem.raw.templateUsed === 'school_8sbd_2025'
                      ? 'Mẫu 8 SBD - 4 Mã đề'
                      : 'Mẫu trường 2025'}
                    )
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setInspectorMode('warped')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      inspectorMode === 'warped'
                        ? 'bg-slate-900 text-white'
                        : 'bg-white border border-slate-200 text-slate-700'
                    }`}
                  >
                    Ảnh phẳng + Ô chấm
                  </button>
                  <button
                    onClick={() => setInspectorMode('corners')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                      inspectorMode === 'corners'
                        ? 'bg-slate-900 text-white'
                        : 'bg-white border border-slate-200 text-slate-700'
                    }`}
                  >
                    <Crosshair size={13} />
                    Chỉnh 4 góc thủ công
                  </button>
                </div>
              </div>

              <div className="p-5 grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Left Image Verification & Calibration */}
                <div className="lg:col-span-6 space-y-3">
                  {inspectorMode === 'warped' ? (
                    <div className="relative border border-slate-300 rounded-xl overflow-hidden bg-slate-100">
                      <img
                        src={selectedItem.raw.warpedImageDataUrl}
                        alt="Warped Sheet"
                        className="w-full h-auto block select-none"
                      />
                      {/* Overlay bubble feedback SVG */}
                      <svg
                        viewBox={`0 0 ${CANONICAL_W} ${CANONICAL_H}`}
                        className="absolute inset-0 w-full h-full pointer-events-none"
                      >
                        {/* 4 điểm định vị góc sau căn phẳng */}
                        {TEMPLATE_ANCHORS[selectedItem.raw.templateUsed].map((pt, idx) => (
                          <g key={`anchor_${idx}`}>
                            <circle
                              cx={pt.x * CANONICAL_W}
                              cy={pt.y * CANONICAL_H}
                              r={16}
                              fill="none"
                              stroke="#2563eb"
                              strokeWidth={2.5}
                              strokeDasharray="4 3"
                            />
                          </g>
                        ))}
                        {selectedItem.graded?.details.map(det => {
                          if (det.paperSection === 'mcq') {
                            const qIdx = det.paperNumber - 1;
                            const row = selectedItem.raw.part1Bubbles[qIdx];
                            if (!row) return null;
                            const stroke = det.isAmbiguous
                              ? '#d97706'
                              : det.isCorrect
                              ? '#16a34a'
                              : '#dc2626';
                            return row.map((b, oi) =>
                              selectedItem.part1Answers[qIdx] === String.fromCharCode(65 + oi) ||
                              (det.isAmbiguous && b.selected) ? (
                                <circle
                                  key={`p1_${qIdx}_${oi}`}
                                  cx={b.x * CANONICAL_W}
                                  cy={b.y * CANONICAL_H}
                                  r={13}
                                  fill={
                                    det.isAmbiguous
                                      ? 'rgba(217,119,6,0.22)'
                                      : det.isCorrect
                                      ? 'rgba(22,163,74,0.22)'
                                      : 'rgba(220,38,38,0.22)'
                                  }
                                  stroke={stroke}
                                  strokeWidth={3}
                                />
                              ) : null
                            );
                          }

                          if (det.paperSection === 'group-tf') {
                            const qIdx = det.paperNumber - 1;
                            const qBubbles = selectedItem.raw.part2Bubbles[qIdx];
                            const qAns = selectedItem.part2Answers[qIdx] || [];
                            if (!qBubbles) return null;
                            return qBubbles.map((pair, sIdx) => {
                              const picked = qAns[sIdx];
                              const stroke =
                                picked === 'MULTI'
                                  ? '#d97706'
                                  : det.isCorrect || det.isPartial
                                  ? '#16a34a'
                                  : '#dc2626';
                              return pair.map((b, tfIdx) => {
                                const isActive =
                                  (picked === 'True' && tfIdx === 0) ||
                                  (picked === 'False' && tfIdx === 1) ||
                                  (picked === 'MULTI' && b.selected);
                                if (!isActive) return null;
                                return (
                                  <circle
                                    key={`p2_${qIdx}_${sIdx}_${tfIdx}`}
                                    cx={b.x * CANONICAL_W}
                                    cy={b.y * CANONICAL_H}
                                    r={12}
                                    fill={
                                      picked === 'MULTI'
                                        ? 'rgba(217,119,6,0.22)'
                                        : 'rgba(37,99,235,0.2)'
                                    }
                                    stroke={stroke}
                                    strokeWidth={2.5}
                                  />
                                );
                              });
                            });
                          }

                          if (det.paperSection === 'short') {
                            const qIdx = det.paperNumber - 1;
                            const qCols = selectedItem.raw.part3Bubbles[qIdx];
                            if (!qCols) return null;
                            const stroke = det.isAmbiguous
                              ? '#d97706'
                              : det.isCorrect
                              ? '#16a34a'
                              : '#dc2626';
                            return qCols.map((col, cIdx) =>
                              col
                                .filter(b => b.selected)
                                .map((b, bi) => (
                                  <circle
                                    key={`p3_${qIdx}_${cIdx}_${bi}`}
                                    cx={b.x * CANONICAL_W}
                                    cy={b.y * CANONICAL_H}
                                    r={11.5}
                                    fill={
                                      det.isCorrect ? 'rgba(22,163,74,0.22)' : 'rgba(220,38,38,0.22)'
                                    }
                                    stroke={stroke}
                                    strokeWidth={2.5}
                                  />
                                ))
                            );
                          }
                          return null;
                        })}

                        {/* Nếu đề hiện tại thiếu Phần II hoặc Phần III, vẫn hiển thị ô đã tô đọc được trên phiếu */}
                        {(!selectedItem.graded || !selectedItem.graded.details.some(d => d.paperSection === 'group-tf')) &&
                          selectedItem.raw.part2Bubbles.map((qBubbles, qIdx) =>
                            qBubbles.map((pair, sIdx) =>
                              pair
                                .filter(b => b.selected)
                                .map((b, tfIdx) => (
                                  <circle
                                    key={`raw_p2_${qIdx}_${sIdx}_${tfIdx}`}
                                    cx={b.x * CANONICAL_W}
                                    cy={b.y * CANONICAL_H}
                                    r={12}
                                    fill="rgba(37,99,235,0.2)"
                                    stroke="#2563eb"
                                    strokeWidth={2.5}
                                  />
                                ))
                            )
                          )}

                        {(!selectedItem.graded || !selectedItem.graded.details.some(d => d.paperSection === 'short')) &&
                          selectedItem.raw.part3Bubbles.map((qCols, qIdx) =>
                            qCols.map((col, cIdx) =>
                              col
                                .filter(b => b.selected)
                                .map((b, bi) => (
                                  <circle
                                    key={`raw_p3_${qIdx}_${cIdx}_${bi}`}
                                    cx={b.x * CANONICAL_W}
                                    cy={b.y * CANONICAL_H}
                                    r={11.5}
                                    fill="rgba(37,99,235,0.2)"
                                    stroke="#2563eb"
                                    strokeWidth={2.5}
                                  />
                                ))
                            )
                          )}
                      </svg>
                    </div>
                  ) : (
                    /* Manual 4-corner Calibration */
                    <div className="space-y-2.5">
                      <p className="text-xs text-slate-600">
                        Kéo 4 điểm tròn vào đúng 4 góc định vị trên tờ phiếu (4 ô vuông đen trên phiếu EduQuiz hoặc góc trên/vạch căn dưới & phải trên phiếu trường), sau đó bấm <b>Quét lại tờ này</b>.
                      </p>
                      <div
                        ref={cornerContainerRef}
                        onPointerMove={handleCornerPointerMove}
                        onPointerUp={() => setDraggingCorner(null)}
                        onPointerLeave={() => setDraggingCorner(null)}
                        className="relative border border-slate-300 rounded-xl overflow-hidden bg-slate-900 touch-none select-none"
                      >
                        <img
                          src={selectedItem.originalDataUrl}
                          alt="Original Sheet"
                          className="w-full h-auto block pointer-events-none"
                        />
                        {(['tl', 'tr', 'bl', 'br'] as const).map(cornerKey => {
                          const corners = selectedItem.manualCorners || selectedItem.raw.corners;
                          const pt = corners[cornerKey];
                          const labels = { tl: 'TL', tr: 'TR', bl: 'BL', br: 'BR' };
                          return (
                            <div
                              key={cornerKey}
                              onPointerDown={e => {
                                e.stopPropagation();
                                setDraggingCorner(cornerKey);
                              }}
                              style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%` }}
                              className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full bg-blue-600/85 border-2 border-white text-white text-[9px] font-bold flex items-center justify-center cursor-move shadow-md"
                            >
                              {labels[cornerKey]}
                            </div>
                          );
                        })}
                      </div>
                      <button
                        onClick={() => handleRescanSelected(selectedItem)}
                        disabled={isRescanningSelected}
                        className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
                      >
                        {isRescanningSelected ? (
                          <Loader2 size={14} className="animate-spin" />
                        ) : (
                          <RefreshCw size={14} />
                        )}
                        Quét lại tờ này theo 4 góc mới
                      </button>
                    </div>
                  )}

                  {/* Micro offset nudge */}
                  <div className="border border-slate-200 rounded-xl p-3 bg-slate-50 space-y-2.5">
                    <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                      <span className="flex items-center gap-1.5">
                        <SlidersHorizontal size={13} />
                        Vi chỉnh độ lệch lưới ngang / dọc (nếu ảnh bị xê dịch nhẹ)
                      </span>
                      <button
                        onClick={() => handleRescanSelected(selectedItem, undefined, 0, 0)}
                        className="text-[11px] text-blue-600 hover:underline cursor-pointer"
                      >
                        Đặt lại 0
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-3 text-[11px] text-slate-600 tabular-nums">
                      <div>
                        <div className="flex justify-between mb-1">
                          <span>Dịch ngang (X):</span>
                          <span className="font-mono">{(selectedItem.offsetX * 100).toFixed(2)}%</span>
                        </div>
                        <input
                          type="range"
                          min={-0.025}
                          max={0.025}
                          step={0.001}
                          value={selectedItem.offsetX}
                          onChange={e =>
                            updateItemField(selectedItem.id, it => ({
                              ...it,
                              offsetX: Number(e.target.value),
                            }))
                          }
                          className="w-full"
                        />
                      </div>
                      <div>
                        <div className="flex justify-between mb-1">
                          <span>Dịch dọc (Y):</span>
                          <span className="font-mono">{(selectedItem.offsetY * 100).toFixed(2)}%</span>
                        </div>
                        <input
                          type="range"
                          min={-0.025}
                          max={0.025}
                          step={0.001}
                          value={selectedItem.offsetY}
                          onChange={e =>
                            updateItemField(selectedItem.id, it => ({
                              ...it,
                              offsetY: Number(e.target.value),
                            }))
                          }
                          className="w-full"
                        />
                      </div>
                    </div>
                    <button
                      onClick={() => handleRescanSelected(selectedItem)}
                      disabled={isRescanningSelected}
                      className="w-full py-1.5 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      {isRescanningSelected ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                      Áp dụng vi chỉnh & Quét lại
                    </button>
                  </div>
                </div>

                {/* Right Question-by-Question Answer Editor */}
                <div className="lg:col-span-6 space-y-4">
                  <div className="border border-slate-200 rounded-xl p-3.5 bg-slate-50 space-y-2">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-xs font-bold text-slate-900">
                          {students.find(s => s.id === selectedItem.matchedStudentId)?.fullName ||
                            'Chưa xác định học sinh'}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                          Mã đề: <b>{selectedItem.resolvedExamCode}</b> • SBD đọc: {selectedItem.raw.sbdDigits}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[11px] font-medium text-slate-500">Tổng điểm</div>
                        <div className="text-xl font-bold text-blue-700 tabular-nums">
                          {selectedItem.graded
                            ? `${selectedItem.graded.score.toFixed(2)} / ${selectedItem.graded.maxScore}`
                            : '—'}
                        </div>
                      </div>
                    </div>
                    <div className="pt-2 border-t border-slate-200/80 flex flex-wrap items-center justify-between gap-2 text-[11px] tabular-nums">
                      <span
                        className={
                          selectedItem.raw.cornersAutoDetected
                            ? 'text-emerald-700 font-semibold'
                            : 'text-amber-700 font-semibold'
                        }
                      >
                        {selectedItem.raw.cornersAutoDetected
                          ? 'Đã khớp 4 góc định vị'
                          : 'Chưa khớp 4 góc — hãy Chỉnh 4 góc thủ công'}
                      </span>
                      <span className="text-slate-600">
                        Đọc được trên phiếu: P1{' '}
                        <b>{selectedItem.part1Answers.filter(Boolean).length}/40</b> • P2{' '}
                        <b>{selectedItem.part2Answers.filter(q => q.some(Boolean)).length}/8</b> • P3{' '}
                        <b>{selectedItem.part3Answers.filter(Boolean).length}/6</b>
                      </span>
                    </div>
                  </div>

                  <div className="max-h-[700px] overflow-y-auto space-y-4 pr-1">
                    {/* PHẦN I */}
                    {selectedItem.graded &&
                      selectedItem.graded.details.some(d => d.paperSection === 'mcq') && (
                        <div className="border border-slate-200 rounded-xl overflow-hidden">
                          <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-700">
                            PHẦN I — Trắc nghiệm nhiều phương án
                          </div>
                          <div className="divide-y divide-slate-100">
                            {selectedItem.graded.details
                              .filter(d => d.paperSection === 'mcq')
                              .map(det => {
                                const qIdx = det.paperNumber - 1;
                                const picked = selectedItem.part1Answers[qIdx];
                                return (
                                  <div
                                    key={det.questionId}
                                    className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs"
                                  >
                                    <div className="flex items-center gap-2 min-w-0">
                                      <span className="font-bold text-slate-700 w-12 tabular-nums">
                                        Câu {det.paperNumber}
                                      </span>
                                      {det.isAmbiguous && (
                                        <span className="text-[10px] px-1.5 py-0.5 bg-amber-50 border border-amber-200 text-amber-700 rounded">
                                          Tô &ge; 2 ô
                                        </span>
                                      )}
                                    </div>

                                    <div className="flex items-center gap-1">
                                      {['A', 'B', 'C', 'D'].map(letter => {
                                        const active = picked === letter;
                                        return (
                                          <button
                                            key={letter}
                                            onClick={() =>
                                              handleEditPart1(
                                                selectedItem.id,
                                                qIdx,
                                                active ? null : letter
                                              )
                                            }
                                            className={`w-7 h-7 rounded-lg text-xs font-bold border cursor-pointer ${
                                              active
                                                ? det.isCorrect
                                                  ? 'bg-emerald-600 border-emerald-600 text-white'
                                                  : 'bg-red-600 border-red-600 text-white'
                                                : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                                            }`}
                                          >
                                            {letter}
                                          </button>
                                        );
                                      })}
                                    </div>

                                    <div className="w-24 text-right text-[11px] tabular-nums">
                                      <span className="text-slate-400">ĐA: </span>
                                      <span className="font-bold text-slate-800">{det.correctDisplayAnswer}</span>
                                    </div>
                                  </div>
                                );
                              })}
                          </div>
                        </div>
                      )}

                    {/* PHẦN II */}
                    {selectedItem.graded &&
                      selectedItem.graded.details.some(d => d.paperSection === 'group-tf') && (
                        <div className="border border-slate-200 rounded-xl overflow-hidden">
                          <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-700">
                            PHẦN II — Trắc nghiệm Đúng / Sai
                          </div>
                          <div className="divide-y divide-slate-100">
                            {selectedItem.graded.details
                              .filter(d => d.paperSection === 'group-tf')
                              .map(det => {
                                const qIdx = det.paperNumber - 1;
                                const subAns = selectedItem.part2Answers[qIdx] || [null, null, null, null];
                                return (
                                  <div key={det.questionId} className="p-3 space-y-2 text-xs">
                                    <div className="flex items-center justify-between">
                                      <span className="font-bold text-slate-800 tabular-nums">
                                        Câu {det.paperNumber} ({det.pointsEarned}/{det.maxPoints} đ)
                                      </span>
                                      <span className="text-[11px] text-slate-500 tabular-nums">
                                        ĐA đúng: <b>{det.correctDisplayAnswer}</b>
                                      </span>
                                    </div>
                                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                                      {['a', 'b', 'c', 'd'].map((lbl, sIdx) => {
                                        const val = subAns[sIdx];
                                        return (
                                          <div
                                            key={lbl}
                                            className="flex items-center justify-between border border-slate-200 rounded-lg px-2 py-1.5 bg-white"
                                          >
                                            <span className="font-bold text-slate-600">{lbl})</span>
                                            <div className="flex gap-1">
                                              <button
                                                onClick={() =>
                                                  handleEditPart2(
                                                    selectedItem.id,
                                                    qIdx,
                                                    sIdx,
                                                    val === 'True' ? null : 'True'
                                                  )
                                                }
                                                className={`px-2 py-0.5 rounded text-[11px] font-bold cursor-pointer ${
                                                  val === 'True'
                                                    ? 'bg-blue-600 text-white'
                                                    : 'bg-slate-100 text-slate-600'
                                                }`}
                                              >
                                                Đ
                                              </button>
                                              <button
                                                onClick={() =>
                                                  handleEditPart2(
                                                    selectedItem.id,
                                                    qIdx,
                                                    sIdx,
                                                    val === 'False' ? null : 'False'
                                                  )
                                                }
                                                className={`px-2 py-0.5 rounded text-[11px] font-bold cursor-pointer ${
                                                  val === 'False'
                                                    ? 'bg-blue-600 text-white'
                                                    : 'bg-slate-100 text-slate-600'
                                                }`}
                                              >
                                                S
                                              </button>
                                            </div>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  </div>
                                );
                              })}
                          </div>
                        </div>
                      )}

                    {/* PHẦN III */}
                    {selectedItem.graded &&
                      selectedItem.graded.details.some(d => d.paperSection === 'short') && (
                        <div className="border border-slate-200 rounded-xl overflow-hidden">
                          <div className="px-3.5 py-2 bg-slate-50 border-b border-slate-200 text-xs font-bold text-slate-700">
                            PHẦN III — Trả lời ngắn
                          </div>
                          <div className="divide-y divide-slate-100">
                            {selectedItem.graded.details
                              .filter(d => d.paperSection === 'short')
                              .map(det => {
                                const qIdx = det.paperNumber - 1;
                                const val = selectedItem.part3Answers[qIdx] || '';
                                return (
                                  <div
                                    key={det.questionId}
                                    className="px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                                  >
                                    <span className="font-bold text-slate-700 w-14 tabular-nums">
                                      Câu {det.paperNumber}
                                    </span>
                                    <input
                                      type="text"
                                      value={val}
                                      onChange={e => handleEditPart3(selectedItem.id, qIdx, e.target.value)}
                                      placeholder="Trống"
                                      className={`w-28 px-2.5 py-1.5 border rounded-lg font-mono text-xs tabular-nums ${
                                        det.isCorrect
                                          ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                                          : 'border-slate-200 bg-white text-slate-900'
                                      }`}
                                    />
                                    <div className="flex-1 text-right text-[11px] tabular-nums">
                                      <span className="text-slate-400">ĐA: </span>
                                      <span className="font-bold text-slate-800">{det.correctDisplayAnswer}</span>
                                      <span className="ml-2 font-semibold text-slate-600">
                                        ({det.pointsEarned}/{det.maxPoints} đ)
                                      </span>
                                    </div>
                                  </div>
                                );
                              })}
                          </div>
                        </div>
                      )}
                    {/* Hiển thị phần đọc thô Phần II & Phần III nếu đề đang chọn chưa có câu hỏi phần này */}
                    {(!selectedItem.graded ||
                      !selectedItem.graded.details.some(d => d.paperSection === 'group-tf') ||
                      !selectedItem.graded.details.some(d => d.paperSection === 'short')) &&
                      (selectedItem.part2Answers.some(q => q.some(Boolean)) ||
                        selectedItem.part3Answers.some(Boolean)) && (
                        <div className="border border-blue-200 bg-blue-50/50 rounded-xl p-3 space-y-2 text-xs">
                          <div className="font-bold text-blue-900">
                            Dữ liệu đọc thô trên phiếu (Đề đang chọn chỉ có{' '}
                            {(fullQuiz?.questions || []).filter(q => q.type === 'mcq').length} câu TN)
                          </div>
                          {(!selectedItem.graded ||
                            !selectedItem.graded.details.some(d => d.paperSection === 'group-tf')) &&
                            selectedItem.part2Answers.some(q => q.some(Boolean)) && (
                              <div className="text-[11px] text-slate-700 tabular-nums">
                                <span className="font-semibold">Phần II (Đúng/Sai): </span>
                                {selectedItem.part2Answers
                                  .map((row, idx) =>
                                    row.some(Boolean)
                                      ? `C${idx + 1}: ${row
                                          .map(v => (v === 'True' ? 'Đ' : v === 'False' ? 'S' : v === 'MULTI' ? '?' : '-'))
                                          .join('')}`
                                      : null
                                  )
                                  .filter(Boolean)
                                  .join(' • ')}
                              </div>
                            )}
                          {(!selectedItem.graded ||
                            !selectedItem.graded.details.some(d => d.paperSection === 'short')) &&
                            selectedItem.part3Answers.some(Boolean) && (
                              <div className="text-[11px] text-slate-700 tabular-nums">
                                <span className="font-semibold">Phần III (Trả lời ngắn): </span>
                                {selectedItem.part3Answers
                                  .map((v, idx) => (v ? `C${idx + 1}: ${v}` : null))
                                  .filter(Boolean)
                                  .join(' • ')}
                              </div>
                            )}
                        </div>
                      )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Print & Exam Mixer Modal */}
      {fullQuiz && (
        <AnswerSheetPrintModal
          isOpen={isPrintModalOpen}
          onClose={() => setIsPrintModalOpen(false)}
          quiz={fullQuiz}
          classes={classes}
          students={students}
          initialClassId={selectedClassId !== 'all' ? selectedClassId : undefined}
          onQuizUpdated={updated => {
            setFullQuiz(updated);
            onQuizUpdated?.(updated);
          }}
          onStudentsUpdated={onStudentsUpdated}
        />
      )}

      {/* Live Camera Capture Modal */}
      {isCameraOpen && (
        <div className="fixed inset-0 z-[2150] bg-slate-900/75 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-2xl overflow-hidden shadow-xl">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Camera size={16} />
                Chụp phiếu trả lời trực tiếp
              </h3>
              <button
                onClick={() => setIsCameraOpen(false)}
                className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-3 sm:p-4 bg-slate-950 flex flex-col items-center gap-2">
              {/* Quick controls bar: auto-lock + sound + native camera fallback */}
              <div className="w-full flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl bg-slate-900 border border-slate-800 text-[11px] text-slate-200">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={() => setAutoLockEnabled(v => !v)}
                    className={`px-2.5 py-1 rounded-lg font-bold border transition cursor-pointer flex items-center gap-1.5 ${
                      autoLockEnabled
                        ? 'bg-emerald-600/90 border-emerald-500 text-white'
                        : 'bg-slate-800 border-slate-700 text-slate-300'
                    }`}
                    title="Tự động chốt & chấm ngay khi khung hình nét và đứng yên (chống rung tay)"
                  >
                    <Crosshair size={12} />
                    <span>{autoLockEnabled ? 'Tự chốt khi rõ: BẬT' : 'Tự chốt khi rõ: TẮT'}</span>
                  </button>
                  <button
                    onClick={() => setCameraSoundEnabled(v => !v)}
                    className="p-1.5 rounded-lg bg-slate-800 border border-slate-700 hover:bg-slate-700 cursor-pointer"
                    title={cameraSoundEnabled ? 'Tắt tiếng báo khi chốt phiếu' : 'Bật tiếng báo khi chốt phiếu'}
                  >
                    {cameraSoundEnabled ? (
                      <Volume2 size={13} className="text-emerald-400" />
                    ) : (
                      <VolumeX size={13} className="text-slate-400" />
                    )}
                  </button>
                </div>
                <button
                  onClick={() => captureInputRef.current?.click()}
                  className="px-2.5 py-1 bg-blue-600 hover:bg-blue-500 text-white rounded-lg font-semibold whitespace-nowrap cursor-pointer"
                >
                  Camera gốc ĐT (12MP)
                </button>
              </div>

              {cameraError ? (
                <div className="py-12 text-center text-xs text-red-300">{cameraError}</div>
              ) : (
                <div className="w-full flex flex-col items-center gap-2">
                  {/* Live status pill */}
                  {!liveCapturedItem && (
                    <div
                      className={`px-3 py-1.5 rounded-lg text-[11px] font-bold flex items-center gap-2 flex-wrap justify-center transition-colors ${
                        livePreview?.autoDetected && steadyStreak >= 2
                          ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/30'
                          : livePreview?.autoDetected
                            ? 'bg-amber-500/90 text-slate-950'
                            : 'bg-slate-800 text-slate-200 border border-slate-700'
                      }`}
                    >
                      {livePreview?.autoDetected ? (
                        <>
                          <CheckCircle2 size={14} />
                          <span>
                            {TEMPLATE_SHORT_LABEL[livePreview.templateUsed]}
                            {livePreview.sbdPreview && !/^\?+$/.test(livePreview.sbdPreview)
                              ? ` • SBD ${livePreview.sbdPreview}`
                              : ''}
                            {livePreview.examCodePreview && !/^\?+$/.test(livePreview.examCodePreview)
                              ? ` • Mã ${livePreview.examCodePreview}`
                              : ''}
                            {` • ${livePreview.filledCount} ô`}
                            {autoLockEnabled && steadyStreak > 0 ? ` • Giữ yên ${steadyStreak}/3` : ''}
                          </span>
                        </>
                      ) : (
                        <>
                          <Crosshair size={14} className="text-amber-400" />
                          <span>Đưa đủ 4 ô vuông đen 4 góc vào khung — máy sẽ tự khoanh các ô tô</span>
                        </>
                      )}
                    </div>
                  )}

                  {/* Camera Arena with live corner quad + crisp circular bubble overlays */}
                  <div className="relative inline-block max-w-full max-h-[60vh] overflow-hidden rounded-xl bg-black border border-slate-800">
                    <video
                      ref={videoRef}
                      playsInline
                      autoPlay
                      muted
                      className="block max-h-[60vh] max-w-full w-auto h-auto rounded-xl"
                    />

                    {/* Real-time 4-corner polygon + detected bubble circles */}
                    {!liveCapturedItem && livePreview?.autoDetected && (
                      <>
                        <svg
                          className="absolute inset-0 w-full h-full pointer-events-none"
                          viewBox={`0 0 ${videoDims.w} ${videoDims.h}`}
                          preserveAspectRatio="none"
                        >
                          <polygon
                            points={`${livePreview.corners.tl.x * videoDims.w},${livePreview.corners.tl.y * videoDims.h} ${livePreview.corners.tr.x * videoDims.w},${livePreview.corners.tr.y * videoDims.h} ${livePreview.corners.br.x * videoDims.w},${livePreview.corners.br.y * videoDims.h} ${livePreview.corners.bl.x * videoDims.w},${livePreview.corners.bl.y * videoDims.h}`}
                            fill={steadyStreak >= 2 ? 'rgba(16, 185, 129, 0.09)' : 'rgba(245, 158, 11, 0.06)'}
                            stroke={steadyStreak >= 2 ? '#10b981' : '#f59e0b'}
                            strokeWidth="3"
                            vectorEffect="non-scaling-stroke"
                          />
                          {livePreview.filledBubbles.map((b, idx) => {
                            const stroke = b.ambiguous
                              ? '#f59e0b'
                              : b.kind === 'id'
                                ? '#38bdf8'
                                : '#10b981';
                            const fill = b.ambiguous
                              ? 'rgba(245, 158, 11, 0.32)'
                              : b.kind === 'id'
                                ? 'rgba(56, 189, 248, 0.28)'
                                : 'rgba(16, 185, 129, 0.30)';
                            const rad = Math.max(4, b.r * videoDims.w * 1.15);
                            return (
                              <circle
                                key={idx}
                                cx={b.x * videoDims.w}
                                cy={b.y * videoDims.h}
                                r={rad}
                                fill={fill}
                                stroke={stroke}
                                strokeWidth="2"
                                vectorEffect="non-scaling-stroke"
                              />
                            );
                          })}
                        </svg>
                        {([livePreview.corners.tl, livePreview.corners.tr, livePreview.corners.br, livePreview.corners.bl]).map(
                          (pt, idx) => (
                            <span
                              key={idx}
                              className={`absolute w-3.5 h-3.5 -ml-[7px] -mt-[7px] rounded-full border-2 border-white shadow pointer-events-none ${
                                steadyStreak >= 2 ? 'bg-emerald-500' : 'bg-amber-400'
                              }`}
                              style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%` }}
                            />
                          )
                        )}
                      </>
                    )}

                    {!liveCapturedItem && !livePreview?.autoDetected && (
                      <div className="absolute inset-0 pointer-events-none flex items-center justify-center p-4">
                        <div className="h-full max-h-[52vh] max-w-[92%] aspect-[1400/1980] border-2 border-dashed border-white/55 rounded-lg bg-black/5" />
                      </div>
                    )}

                    {/* Auto-lock captured result card (like Plickers — instant student & score preview!) */}
                    {liveCapturedItem && (() => {
                      const matchedStudent = students.find(s => s.id === liveCapturedItem.matchedStudentId);
                      return (
                        <div className="absolute inset-0 bg-slate-950/88 backdrop-blur-xs flex flex-col items-center justify-center p-4 text-center text-white">
                          <div className="w-12 h-12 rounded-full bg-emerald-500/20 border-2 border-emerald-400 flex items-center justify-center mb-2">
                            <CheckCircle2 size={26} className="text-emerald-400" />
                          </div>
                          <div className="text-[11px] uppercase font-bold tracking-wider text-emerald-300">
                            Đã chốt khóa &amp; chấm xong
                          </div>
                          <div className="mt-1 text-lg font-black text-white">
                            {matchedStudent ? matchedStudent.fullName : `SBD: ${liveCapturedItem.raw.sbdDigits || '???'}`}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-300">
                            <span className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 font-semibold">
                              Mã đề: {liveCapturedItem.resolvedExamCode}
                            </span>
                            <span className="px-2 py-0.5 rounded-md bg-slate-800 border border-slate-700 font-semibold">
                              {TEMPLATE_SHORT_LABEL[liveCapturedItem.raw.templateUsed]}
                            </span>
                          </div>
                          {liveCapturedItem.graded && (
                            <div className="mt-3 px-4 py-1.5 rounded-xl bg-emerald-600/25 border border-emerald-400/70 text-2xl font-black text-emerald-300">
                              {liveCapturedItem.graded.score.toFixed(2)} / {liveCapturedItem.graded.maxScore} điểm
                            </div>
                          )}
                          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                            <button
                              onClick={handleResumeNextSheet}
                              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                            >
                              <ScanLine size={14} />
                              <span>Quét tờ tiếp theo</span>
                            </button>
                            <button
                              onClick={() => setIsCameraOpen(false)}
                              className="px-4 py-2 bg-slate-800 hover:bg-slate-700 border border-slate-600 text-slate-100 rounded-xl text-xs font-semibold cursor-pointer"
                            >
                              Xem chi tiết phiếu
                            </button>
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {/* Color legend */}
                  {!liveCapturedItem && livePreview?.autoDetected && (
                    <div className="flex flex-wrap items-center justify-center gap-3 text-[10px] text-slate-400">
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 inline-block" />
                        Ô đáp án đã tô
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded-full bg-sky-400 inline-block" />
                        SBD / Mã đề
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <span className="w-2.5 h-2.5 rounded-full bg-amber-400 inline-block" />
                        Tô trùng / Đang lấy nét
                      </span>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-3.5 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2.5">
              <button
                onClick={() => captureInputRef.current?.click()}
                className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Camera size={14} />
                Mở Camera gốc ĐT / Chọn ảnh
              </button>
              <div className="flex items-center gap-2.5">
                <button
                  onClick={() => setIsCameraOpen(false)}
                  className="px-4 py-2 border border-slate-200 rounded-xl text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                >
                  Đóng
                </button>
                {!liveCapturedItem && (
                  <button
                    onClick={() => void handleCaptureCameraFrame({ keepOpen: true, fallbackCorners: livePreview?.corners })}
                    disabled={Boolean(cameraError) || Boolean(scanProgress)}
                    className={`px-5 py-2 text-white rounded-xl text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-50 transition-colors ${
                      livePreview?.autoDetected
                        ? 'bg-emerald-600 hover:bg-emerald-700'
                        : 'bg-blue-600 hover:bg-blue-700'
                    }`}
                  >
                    {scanProgress ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />}
                    {scanProgress ? 'Đang chấm...' : 'Chụp & Chấm ngay'}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
