
import { 
  getQuizzesMetadata, getQuizzes, getQuizById, deleteQuiz, saveQuiz, updateQuiz, uploadQuizImage, uploadQuizImageWithResult,
  getUsers, saveUser, deleteUser, changePassword, getUsersPage, saveUsersBatch, assignRandomSbdForStudents,
  getResultsMetadata, getResultById, deleteResult, getResultsMetadataPage,
  getChapters, saveChapter, deleteChapter,
  getLessons, saveLesson, deleteLesson, saveLessonsBatch,
  getQuizFolders, saveQuizFolder, deleteQuizFolder, batchMoveQuizzesToFolder,
  getBankQuestions, getBankQuestionsPage, saveBankQuestion, deleteBankQuestion,
  getClasses, saveClass, deleteClass, saveClassesBatch, assignStudentsToClass,
  clearLocalCache, clearAllLocalCaches,
  isDatabaseConnected,
  syncAllQuizzesMetadata,
  syncQuizzesToBank,
  updateQuizTarget,
  batchUpdateQuizTarget,
  updateQuizAllowReview,
  getCurrentAcademicYear,
  updateQuizAcademicYear,
  batchUpdateQuizAcademicYear
} from '../../services/storage';
import { generateQuizFromPrompt, parseQuestionsFromPDF, parseQuestionsFromText, stripUnresolvedDocxTokens } from '../../services/gemini';
import { DocxExtractResult, attachDocxImagesToQuestions } from '../../services/docxExtractor';
import { normalizeFullText } from '../../services/vietnameseFixer';
import { Quiz, User, Result, Chapter, Question, QuestionType, QuestionLevel, Grade, QuizType, Role, ClassRoom, QuizFolder, Lesson } from '../../types';
import { v4 as uuidv4 } from 'uuid';
import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Papa from 'papaparse';
import { 
  LayoutDashboard, Users, BarChart3, ShieldAlert, Sparkles, FolderTree, 
  Plus, Database, Loader2, X, RefreshCw, AlertTriangle, FileUp, DatabaseZap, GraduationCap,
  BookOpen
} from 'lucide-react';

import QuizList, { QuizStatusFilter } from './QuizList';
import QuizEditor from './QuizEditor';
import StudentManager from './StudentManager';
import ResultsBoard from './ResultsBoard';
import ExamMonitor from './ExamMonitor';
import ChapterManager from './ChapterManager';
import LessonManager from './LessonManager';
import QuestionBank from './QuestionBank';
import AIRenderer from './AIRenderer';
import ClassManager from './ClassManager';
import QuestionReviewBoard from './QuestionReviewBoard';
import CTTAnalysisBoard from './CTTAnalysisBoard';
import PaperGraderBoard from './PaperGraderBoard';
import BankQuestionModal from './BankQuestionModal';
import StudentModal from './StudentModal';
import StudentDetailModal from './StudentDetailModal';
import ResultHistoryModal from './ResultHistoryModal';
import ResultDetailModal from './ResultDetailModal';
import QuizPreviewModal from './QuizPreviewModal';
import SyncBankModal from './SyncBankModal';
import { Presentation, Tv, Pencil, Activity, ScanLine } from 'lucide-react';

type AdminTab = 'quizzes' | 'classes' | 'students' | 'results' | 'ctt' | 'paper_grader' | 'monitor' | 'chapters' | 'lessons' | 'bank' | 'ai' | 'review';

const SESSION_KEY_QUIZ_FILTERS = 'eduquiz_admin_quiz_filters_v6';

const getInitialQuizFilters = () => {
  const currentYear = getCurrentAcademicYear();
  try {
    const raw = (typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(SESSION_KEY_QUIZ_FILTERS) : null) || 
                (typeof localStorage !== 'undefined' ? localStorage.getItem(SESSION_KEY_QUIZ_FILTERS) : null);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        academicYear: parsed.academicYear || currentYear,
        grade: (parsed.grade as Grade | 'all') || '10',
        chapter: parsed.chapter || 'all',
        search: parsed.search || '',
        status: (parsed.status as QuizStatusFilter) || 'all',
        viewMode: (parsed.viewMode as 'folders' | 'flat') || 'folders',
        activeFolderId: null
      };
    }
  } catch (e) {}
  return {
    academicYear: currentYear,
    grade: '10' as Grade | 'all',
    chapter: 'all',
    search: '',
    status: 'all' as QuizStatusFilter,
    viewMode: 'folders' as const,
    activeFolderId: null
  };
};

export default function AdminDashboard() {
  const clearRemotePlickersParams = useCallback(() => {
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('plickers_session') || url.searchParams.has('class')) {
        url.searchParams.delete('plickers_session');
        url.searchParams.delete('class');
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
      }
    } catch {}
  }, []);

  const [remotePlickers, setRemotePlickers] = useState<{
    sessionId: string | null;
    classId: string | null;
  }>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return {
        sessionId: params.get('plickers_session') || null,
        classId: params.get('class') || null,
      };
    } catch {
      return { sessionId: null, classId: null };
    }
  });
  const [activeTab, setActiveTab] = useState<AdminTab>(
    remotePlickers.sessionId ? 'review' : 'quizzes'
  );
  const [activeReviewQuizId, setActiveReviewQuizId] = useState<string | null>(null);
  const [activeCttQuizId, setActiveCttQuizId] = useState<string | null>(null);
  const [activePaperQuizId, setActivePaperQuizId] = useState<string | null>(null);
  const [isDataLoading, setIsDataLoading] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isSyncBankModalOpen, setIsSyncBankModalOpen] = useState(false);
  const [isSavingInProgress, setIsSavingInProgress] = useState(false);

  // Filters state with session memory
  const initialQuizFilters = useMemo(() => getInitialQuizFilters(), []);
  const [qSearch, setQSearch] = useState(initialQuizFilters.search);
  const [qAcademicYearFilter, setQAcademicYearFilter] = useState(initialQuizFilters.academicYear);
  const [qGradeFilter, setQGradeFilter] = useState<Grade | 'all'>(initialQuizFilters.grade);
  const [qChapterFilter, setQChapterFilter] = useState(initialQuizFilters.chapter);
  const [qStatusFilter, setQStatusFilter] = useState<QuizStatusFilter>(initialQuizFilters.status);
  const [qViewMode, setQViewMode] = useState<'folders' | 'flat'>(initialQuizFilters.viewMode);
  const [qActiveFolderId, setQActiveFolderId] = useState<string | null>(initialQuizFilters.activeFolderId);

  const qGradeFilterRef = useRef(qGradeFilter);
  qGradeFilterRef.current = qGradeFilter;

  // Persist quiz filters to session and local storage
  useEffect(() => {
    try {
      const payload = {
        academicYear: qAcademicYearFilter,
        grade: qGradeFilter,
        chapter: qChapterFilter,
        search: qSearch,
        status: qStatusFilter,
        viewMode: qViewMode,
        activeFolderId: qActiveFolderId
      };
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.setItem(SESSION_KEY_QUIZ_FILTERS, JSON.stringify(payload));
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(SESSION_KEY_QUIZ_FILTERS, JSON.stringify(payload));
      }
    } catch (e) {}
  }, [qAcademicYearFilter, qGradeFilter, qChapterFilter, qSearch, qStatusFilter, qViewMode, qActiveFolderId]);

  // Tự động quét và dọn sạch các cache rỗng cũ trong sessionStorage khi mở trang
  useEffect(() => {
    try {
      if (typeof sessionStorage !== 'undefined') {
        const keysToRemove: string[] = [];
        for (let i = 0; i < sessionStorage.length; i++) {
          const k = sessionStorage.key(i);
          if (k && k.startsWith('quiz_detail_')) {
            try {
              const val = JSON.parse(sessionStorage.getItem(k) || '{}');
              if (!val.questions || !Array.isArray(val.questions) || val.questions.length === 0) {
                keysToRemove.push(k);
              }
            } catch {
              keysToRemove.push(k);
            }
          }
        }
        keysToRemove.forEach(k => sessionStorage.removeItem(k));
      }
    } catch (e) {}
  }, []);

  // Data states với preload từ cache local để hiển thị ngay lập tức (0ms)
  const [quizzes, setQuizzes] = useState<Quiz[]>(() => {
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem('quizzes_meta_all') || localStorage.getItem('quizzes_full_all');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed?.data)) return parsed.data;
        }
      }
    } catch {}
    return [];
  });
  const [classes, setClasses] = useState<ClassRoom[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [studentsTotal, setStudentsTotal] = useState(0);
  const [studentsPage, setStudentsPage] = useState(1);
  const [results, setResults] = useState<Result[]>([]);
  const [resultsTotal, setResultsTotal] = useState(0);
  const [resultsPage, setResultsPage] = useState(1);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [folders, setFolders] = useState<QuizFolder[]>([]);
  const [bankQuestions, setBankQuestions] = useState<Question[]>([]);
  const [bankTotal, setBankTotal] = useState(0);
  const [isBankQuestionModalOpen, setIsBankQuestionModalOpen] = useState(false);
  const [selectedBankQuestion, setSelectedBankQuestion] = useState<Question | null>(null);

  // Synchronize state references for immediate check without closure stale issues
  const quizzesRef = useRef<Quiz[]>(quizzes);
  quizzesRef.current = quizzes;
  const classesRef = useRef<ClassRoom[]>(classes);
  classesRef.current = classes;
  const studentsRef = useRef<User[]>(students);
  studentsRef.current = students;
  const resultsRef = useRef<Result[]>(results);
  resultsRef.current = results;
  const chaptersRef = useRef<Chapter[]>(chapters);
  chaptersRef.current = chapters;
  const foldersRef = useRef<QuizFolder[]>(folders);
  foldersRef.current = folders;
  const lessonsRef = useRef<Lesson[]>(lessons);
  lessonsRef.current = lessons;
  const allQuizzesLoadedRef = useRef<boolean>(false);

  // Lazy loading data with memory cache & forceRefresh
  // Nguyên tắc: Tab nào người dùng click trước thì nạp dữ liệu chung của tab đó trước.
  // Các tab sau nếu đã có sẵn dữ liệu chung trong bộ nhớ thì tái sử dụng ngay lập tức (0ms, 0 byte băng thông).
  const loadTabData = useCallback(async (tab: AdminTab, forceRefresh: boolean = false) => {
    if (!isDatabaseConnected()) return;
    setIsDataLoading(true);
    try {
      if (tab === 'quizzes') {
        const hasQuizzes = quizzesRef.current.length > 0;
        const hasChapters = chaptersRef.current.length > 0;
        const hasClasses = classesRef.current.length > 0;
        const hasFolders = foldersRef.current.length > 0;
        const hasLessons = lessonsRef.current.length > 0;

        if (!forceRefresh && hasQuizzes && hasChapters && hasClasses && hasFolders && hasLessons) {
          setIsDataLoading(false);
          return;
        }

        const initialGrade = qGradeFilterRef.current !== 'all' ? qGradeFilterRef.current : undefined;
        const [q, c, cls, fld, l] = await Promise.all([
          (forceRefresh || !hasQuizzes) ? getQuizzesMetadata(initialGrade, forceRefresh) : Promise.resolve(null), 
          (forceRefresh || !hasChapters) ? getChapters(forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasClasses) ? getClasses(forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasFolders) ? getQuizFolders('all', forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasLessons) ? getLessons(forceRefresh) : Promise.resolve(null)
        ]);

        if (q) {
          if (q.length > 0) {
            setQuizzes(q);
            if (!initialGrade) allQuizzesLoadedRef.current = true;
          } else {
            const full = await getQuizzes(initialGrade, forceRefresh);
            if (full && full.length > 0) setQuizzes(full);
          }
        }
        if (c) setChapters(c);
        if (cls) setClasses(cls);
        if (fld) setFolders(fld);
        if (l) setLessons(l);

        // Tự động gán chương thuộc khối mặc định nếu chưa chọn chương cụ thể
        const currentChapters = c || chaptersRef.current;
        if (currentChapters && currentChapters.length > 0 && qGradeFilterRef.current !== 'all') {
          const matchedChapter = currentChapters.find((ch: Chapter) => String(ch.grade) === String(qGradeFilterRef.current));
          if (matchedChapter?.name) {
            setQChapterFilter((prev: string) => {
              const prevBelongs = currentChapters.some((ch: Chapter) => String(ch.grade) === String(qGradeFilterRef.current) && ch.name === prev);
              return prevBelongs ? prev : matchedChapter.name;
            });
          }
        }
      } else if (tab === 'classes') {
        const hasClasses = classesRef.current.length > 0;
        const hasStudents = studentsRef.current.length > 0;
        const hasQuizzes = quizzesRef.current.length > 0;
        const hasChapters = chaptersRef.current.length > 0;

        // Nếu tất cả thông tin lớp học, học sinh, đề thi đã nạp sẵn -> tái sử dụng ngay lập tức
        if (!forceRefresh && hasClasses && hasStudents && hasQuizzes && hasChapters) {
          setIsDataLoading(false);
          return;
        }

        const [cls, allUsers, q, c] = await Promise.all([
          (forceRefresh || !hasClasses) ? getClasses(forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasStudents) ? getUsers(forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasQuizzes) ? getQuizzesMetadata('all', forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasChapters) ? getChapters(forceRefresh) : Promise.resolve(null)
        ]);

        if (cls) setClasses(cls);
        if (allUsers) {
          const sList = (allUsers || []).filter(user => user.role === 'student');
          setStudents(sList);
          setStudentsTotal(sList.length);
        }
        if (q) setQuizzes(q);
        if (c) setChapters(c);
      } else if (tab === 'students') {
        const hasStudents = studentsRef.current.length > 0;
        const hasClasses = classesRef.current.length > 0;
        const hasResults = resultsRef.current.length > 0;

        // Nếu đã có sẵn danh sách học sinh, lớp và kết quả làm bài -> không gọi mạng lại, hiển thị tức thì
        if (!forceRefresh && hasStudents && hasClasses && hasResults) {
          setIsDataLoading(false);
          return;
        }

        const [allUsers, cls, res] = await Promise.all([
          (forceRefresh || !hasStudents) ? getUsers(forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasClasses) ? getClasses(forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasResults) ? getResultsMetadata('all', 2000, forceRefresh) : Promise.resolve(null)
        ]);
        
        if (allUsers) {
          const studentList = allUsers.filter(user => user.role === 'student');
          setStudents(studentList);
          setStudentsTotal(studentList.length);
          setStudentsPage(1);
        }
        if (cls) setClasses(cls);
        if (res) {
          setResults(res);
          setResultsTotal(res.length);
        }
      } else if (tab === 'results') {
        const hasResults = resultsRef.current.length > 0;
        const hasQuizzes = quizzesRef.current.length > 0;
        const hasClasses = classesRef.current.length > 0;
        const hasStudents = studentsRef.current.length > 0;
        const hasChapters = chaptersRef.current.length > 0;

        // Nếu đã có kết quả và thông tin chung -> tái sử dụng ngay lập tức
        if (!forceRefresh && hasResults && hasQuizzes && hasClasses && hasStudents && hasChapters) {
          setIsDataLoading(false);
          return;
        }

        const [res, q, cls, allUsers, c] = await Promise.all([
          (forceRefresh || !hasResults) ? getResultsMetadata('all', 2000, forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasQuizzes) ? getQuizzesMetadata('all', forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasClasses) ? getClasses(forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasStudents) ? getUsers(forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasChapters) ? getChapters(forceRefresh) : Promise.resolve(null)
        ]);

        if (res) {
          setResults(res);
          setResultsTotal(res.length);
          setResultsPage(1);
        }
        if (q) setQuizzes(q);
        if (cls) setClasses(cls);
        if (allUsers) {
          const studentList = allUsers.filter(user => user.role === 'student');
          setStudents(studentList);
          setStudentsTotal(studentList.length);
        }
        if (c) setChapters(c);
      } else if (tab === 'bank') {
        const c = chaptersRef.current.length > 0 ? chaptersRef.current : await getChapters(forceRefresh);
        if (c && c.length > 0) setChapters(c);

        // Thống nhất bộ lọc chuẩn mặc định: Khối 12, Chương 1: vật lý nhiệt, Trắc nghiệm MCQ, Mức độ Biết [B]
        const targetGrade = '12';
        setBGradeFilter('12');

        const g12Ch1 = c?.find((ch: Chapter) => String(ch.grade) === '12' && (/nhiệt/i.test(ch.name || '') || ch.name?.includes('1')));
        const targetChapter = g12Ch1?.name || 'Chương 1: vật lý nhiệt';
        setBChapterFilter(targetChapter);
        setBTypeFilter('mcq');
        setBLevelFilter('B');
        setBSearch('');
        setBPage(1);
        lastBankQueryRef.current = `12_${targetChapter}_mcq_B__1`;

        // Chỉ nạp đúng 1 trang 40 câu cho bộ lọc mặc định này (chỉ ~20 KB thay vì nạp cả ngàn câu)
        const paged = await getBankQuestionsPage(1, 40, '12', targetChapter, 'mcq', 'B', '');
        setBankQuestions(paged.data);
        setBankTotal(paged.total);
      } else if (tab === 'ai') {
        // Soạn đề AI: HOÀN TOÀN KHÔNG NẠP DỮ LIỆU NGÂN HÀNG KHI MỞ MENU ĐỂ TIẾT KIỆM 100% BĂNG THÔNG!
        const c = await getChapters(forceRefresh);
        setChapters(c || []);
      } else if (tab === 'chapters') {
        const hasChapters = chaptersRef.current.length > 0;
        const hasLessons = lessonsRef.current.length > 0;
        if (!forceRefresh && hasChapters && hasLessons) {
          setIsDataLoading(false);
          return;
        }
        const [c, l] = await Promise.all([
          (forceRefresh || !hasChapters) ? getChapters(forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasLessons) ? getLessons(forceRefresh) : Promise.resolve(null)
        ]);
        if (c) setChapters(c);
        if (l) setLessons(l);
      } else if (tab === 'lessons') {
        const hasLessons = lessonsRef.current.length > 0;
        const hasChapters = chaptersRef.current.length > 0;
        if (!forceRefresh && hasLessons && hasChapters) {
          setIsDataLoading(false);
          return;
        }
        const [l, c] = await Promise.all([
          (forceRefresh || !hasLessons) ? getLessons(forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasChapters) ? getChapters(forceRefresh) : Promise.resolve(null)
        ]);
        if (l) setLessons(l);
        if (c) setChapters(c);
      } else if (tab === 'ctt') {
        const hasQuizzes = allQuizzesLoadedRef.current && quizzesRef.current.length > 0;
        const hasClasses = classesRef.current.length > 0;
        if (!forceRefresh && hasQuizzes && hasClasses) {
          setIsDataLoading(false);
          return;
        }
        const [q, cls] = await Promise.all([
          (forceRefresh || !hasQuizzes) ? getQuizzesMetadata('all', forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasClasses) ? getClasses(forceRefresh) : Promise.resolve(null)
        ]);
        if (q) {
          setQuizzes(q);
          allQuizzesLoadedRef.current = true;
        }
        if (cls) setClasses(cls);
      } else if (tab === 'paper_grader' || tab === 'review') {
        const hasQuizzes = allQuizzesLoadedRef.current && quizzesRef.current.length > 0;
        const hasClasses = classesRef.current.length > 0;
        const hasAllStudents = studentsRef.current.length > 0 && (!sSearch || studentsRef.current.length >= studentsTotal);
        if (!forceRefresh && hasQuizzes && hasClasses && hasAllStudents) {
          setIsDataLoading(false);
          return;
        }
        const [q, cls, allUsers] = await Promise.all([
          (forceRefresh || !hasQuizzes) ? getQuizzesMetadata('all', forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasClasses) ? getClasses(forceRefresh) : Promise.resolve(null),
          (forceRefresh || !hasAllStudents) ? getUsers(forceRefresh) : Promise.resolve(null)
        ]);
        if (q) {
          setQuizzes(q);
          allQuizzesLoadedRef.current = true;
        }
        if (cls) setClasses(cls);
        if (allUsers) {
          const sList = (allUsers || []).filter(u => u.role === 'student');
          setStudents(sList);
          setStudentsTotal(sList.length);
        }
      }
    } catch (e) {
      console.error("Lỗi tải dữ liệu tab:", tab, e);
    } finally {
      setIsDataLoading(false);
    }
  }, []);

  const handleSaveLesson = async (l: Lesson) => {
    try {
      await saveLesson(l);
      setLessons(prev => {
        const idx = prev.findIndex(item => item.id === l.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = l;
          return next;
        }
        return [l, ...prev];
      });
      alert(`Đã lưu bài học "${l.title}" thành công!`);
    } catch (err: any) {
      alert("Lỗi khi lưu bài học: " + (err?.message || "Không xác định"));
    }
  };

  const handleSaveBatchLessons = async (list: Lesson[]) => {
    try {
      await saveLessonsBatch(list);
      const updated = await getLessons(true);
      setLessons(updated);
      alert(`Đã lưu thành công ${list.length} bài học!`);
    } catch (err: any) {
      alert("Lỗi khi nạp danh sách bài học: " + (err?.message || "Không xác định"));
    }
  };

  const handleDeleteLesson = async (id: string) => {
    try {
      await deleteLesson(id);
      setLessons(prev => prev.filter(item => item.id !== id));
      alert("Đã xóa bài học thành công!");
    } catch (err: any) {
      alert("Lỗi khi xóa bài học: " + (err?.message || "Không xác định"));
    }
  };

  useEffect(() => {
    loadTabData(activeTab);
  }, [activeTab]);

  // Khi chuyển Khối trong Quản lý đề thi, tự động tải dữ liệu khối đó (có cache) giúp tiết kiệm băng thông tối đa
  useEffect(() => {
    if (activeTab === 'quizzes') {
      const targetGrade = qGradeFilter !== 'all' ? qGradeFilter : undefined;
      getQuizzesMetadata(targetGrade).then(loaded => {
        if (loaded && loaded.length > 0) {
          setQuizzes(prev => {
            const map = new Map<string, Quiz>();
            prev.forEach(item => map.set(item.id, item));
            loaded.forEach(item => map.set(item.id, item));
            return Array.from(map.values());
          });
        }
      }).catch(err => console.warn("Lỗi tải đề theo khối:", err));
    }
  }, [qGradeFilter, activeTab]);

  const mainScrollRef = useRef<HTMLElement | null>(null);

  // Hỗ trợ cuộn phím Mũi tên lên/xuống, PageUp, PageDown, Space, Home, End khi click vào bất kỳ khoảng trống nào
  useEffect(() => {
    const doScroll = (deltaY: number, scrollToTopOrBottom?: 'top' | 'bottom') => {
      const scrollContainer = mainScrollRef.current;
      const isContainerScrollable = scrollContainer && scrollContainer.scrollHeight > scrollContainer.clientHeight + 10;

      if (scrollToTopOrBottom === 'top') {
        if (isContainerScrollable) scrollContainer.scrollTo({ top: 0, behavior: 'smooth' });
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (scrollToTopOrBottom === 'bottom') {
        if (isContainerScrollable) scrollContainer.scrollTo({ top: scrollContainer.scrollHeight, behavior: 'smooth' });
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
      } else {
        if (isContainerScrollable) {
          scrollContainer.scrollBy({ top: deltaY, behavior: 'smooth' });
        }
        window.scrollBy({ top: deltaY, behavior: 'smooth' });
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement;
      const isInput = active && (
        active.tagName === 'INPUT' ||
        active.tagName === 'TEXTAREA' ||
        active.tagName === 'SELECT' ||
        (active as HTMLElement).isContentEditable
      );

      // Nếu người dùng đang gõ trong ô nhập liệu (input, textarea), để phím điều hướng con trỏ bình thường
      if (isInput) return;

      const viewportHeight = window.innerHeight || document.documentElement.clientHeight || 800;
      const SCROLL_STEP = 120; // Khoảng cách cuộn mượt mỗi lần bấm phím mũi tên
      const PAGE_STEP = viewportHeight * 0.8;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        doScroll(SCROLL_STEP);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        doScroll(-SCROLL_STEP);
      } else if (e.key === 'PageDown' || (e.key === ' ' && !e.shiftKey)) {
        e.preventDefault();
        doScroll(PAGE_STEP);
      } else if (e.key === 'PageUp' || (e.key === ' ' && e.shiftKey)) {
        e.preventDefault();
        doScroll(-PAGE_STEP);
      } else if (e.key === 'Home') {
        e.preventDefault();
        doScroll(0, 'top');
      } else if (e.key === 'End') {
        e.preventDefault();
        doScroll(0, 'bottom');
      }
    };

    window.addEventListener('keydown', handleKeyDown, { passive: false });
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleMainClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    const isInteractive = target.closest('input, textarea, select, [contenteditable="true"]');
    if (!isInteractive) {
      if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        document.activeElement.blur();
      }
    }
  };

  // Quiz Editing
  const [isEditingQuiz, setIsEditingQuiz] = useState(false);
  const [editingQuizId, setEditingQuizId] = useState<string | null>(null);
  const [quizTitle, setQuizTitle] = useState('');
  const [quizAcademicYear, setQuizAcademicYear] = useState(() => getCurrentAcademicYear());
  const [quizGrade, setQuizGrade] = useState<Grade>('12');
  const [quizType, setQuizType] = useState<QuizType>('test');
  const [isPublished, setIsPublished] = useState(false);
  const [isMonitored, setIsMonitored] = useState(false);
  const [isUnlisted, setIsUnlisted] = useState(false);
  const [targetType, setTargetType] = useState<'all' | 'classes'>('all');
  const [assignedClassIds, setAssignedClassIds] = useState<string[]>([]);
  const [maxAttempts, setMaxAttempts] = useState<number>(2);
  const [allowReview, setAllowReview] = useState<boolean>(false);
  const [duration, setDuration] = useState(45);
  const [orderIndex, setOrderIndex] = useState(1);
  const [category, setCategory] = useState('');
  const [quizFolderId, setQuizFolderId] = useState<string>('');
  const [quizFolderName, setQuizFolderName] = useState<string>('');
  const [startTime, setStartTime] = useState('');
  const [endTime, setEndTime] = useState('');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [isAiLoading, setIsAiLoading] = useState(false);

  // Filters (other tabs)
  const [sSearch, setSSearch] = useState('');
  const [rSearch, setRSearch] = useState('');
  const [sGradeFilter, setSGradeFilter] = useState<Grade | 'all'>('all');
  const [rGradeFilter, setRGradeFilter] = useState<Grade | 'all'>('all');
  const [rChapterFilter, setRChapterFilter] = useState('all');
  const [rQuizFilter, setRQuizFilter] = useState('all');

  // Server-side filtering for results
  useEffect(() => {
    const timer = setTimeout(async () => {
      if (activeTab === 'results' && isDatabaseConnected()) {
        setIsDataLoading(true);
        try {
          const paged = await getResultsMetadataPage(1, 50, rQuizFilter, rSearch);
          setResults(paged.data);
          setResultsTotal(paged.total);
          setResultsPage(1);
        } catch (e) {
          console.error("Lỗi lọc kết quả:", e);
        } finally {
          setIsDataLoading(false);
        }
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [rQuizFilter, rSearch, activeTab]);

  // Server-side filtering for students
  useEffect(() => {
    const timer = setTimeout(async () => {
      if (activeTab === 'students' && isDatabaseConnected()) {
        setIsDataLoading(true);
        try {
          const paged = await getUsersPage(1, 50, sSearch);
          setStudents(paged.data.filter(u => u.role === 'student'));
          setStudentsTotal(paged.total);
          setStudentsPage(1);
        } catch (e) {
          console.error("Lỗi lọc học sinh:", e);
        } finally {
          setIsDataLoading(false);
        }
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [sSearch, activeTab]);

  const [bGradeFilter, setBGradeFilter] = useState<Grade | 'all'>('12');
  const [bChapterFilter, setBChapterFilter] = useState('Chương 1: vật lý nhiệt');
  const [bTypeFilter, setBTypeFilter] = useState<QuestionType | 'all'>('mcq');
  const [bLevelFilter, setBLevelFilter] = useState<QuestionLevel | 'all'>('B');
  const [bSearch, setBSearch] = useState('');
  const [bPage, setBPage] = useState(1);
  const lastBankQueryRef = useRef<string>('');

  // Alert and Confirmation Modal State
  const [alertModal, setAlertModal] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    type: 'success' | 'warning' | 'error' | 'info';
    confirmText?: string;
    cancelText?: string;
    onConfirm?: () => void;
    onCancel?: () => void;
  } | null>(null);

  const showAlert = useCallback((title: string, message: string, type: 'success' | 'warning' | 'error' | 'info' = 'info', onConfirm?: () => void) => {
    setAlertModal({
      isOpen: true,
      title,
      message,
      type,
      confirmText: 'Đóng',
      onConfirm: () => {
        setAlertModal(null);
        if (onConfirm) onConfirm();
      }
    });
  }, []);

  const showConfirm = useCallback((
    title: string, 
    message: string, 
    onConfirm: () => void, 
    onCancel?: () => void,
    confirmText: string = 'Xác nhận',
    cancelText: string = 'Hủy'
  ) => {
    setAlertModal({
      isOpen: true,
      title,
      message,
      type: 'warning',
      confirmText,
      cancelText,
      onConfirm: () => {
        setAlertModal(null);
        onConfirm();
      },
      onCancel: () => {
        setAlertModal(null);
        if (onCancel) onCancel();
      }
    });
  }, []);

  // Modals
  const [isStudentModalOpen, setIsStudentModalOpen] = useState(false);
  const [selectedStudent, setSelectedStudent] = useState<User | null>(null);
  const [studentForm, setStudentForm] = useState<{
    fullName: string;
    studentCode: string;
    sbd?: string;
    grade: Grade;
    password: string;
    classId?: string;
    className?: string;
    academicYear?: string;
  }>({ fullName: '', studentCode: '', sbd: '', grade: '12' as Grade, password: '123' });
  const [isSavingStudent, setIsSavingStudent] = useState(false);
  const [viewingStudent, setViewingStudent] = useState<User | null>(null);
  const [historyData, setHistoryData] = useState<{ studentName: string, studentCode: string, quizTitle: string, history: Result[] } | null>(null);
  const [selectedResultDetail, setSelectedResultDetail] = useState<{ result: Result, quiz: Quiz } | null>(null);
  const [previewQuiz, setPreviewQuiz] = useState<Quiz | null>(null);
  const [isBankOpen, setIsBankOpen] = useState(false);
  const [isBankLoading, setIsBankLoading] = useState(false);

  const loadBankDataIfNeeded = useCallback(async (grade?: Grade | 'all', forceRefresh: boolean = false) => {
    if (!isDatabaseConnected()) return;
    const targetGrade = grade || quizGrade || (bGradeFilter !== 'all' ? bGradeFilter : '12');
    setIsBankLoading(true);
    try {
      const [paged, c] = await Promise.all([
        getBankQuestionsPage(1, 40, targetGrade, bChapterFilter, bTypeFilter, bLevelFilter, bSearch),
        chaptersRef.current.length > 0 ? Promise.resolve(chaptersRef.current) : getChapters(forceRefresh)
      ]);
      setBankQuestions(paged.data);
      setBankTotal(paged.total);
      if (c && c.length > 0) setChapters(c);
    } catch (e) {
      console.error("Lỗi tải ngân hàng câu hỏi:", e);
    } finally {
      setIsBankLoading(false);
    }
  }, [bGradeFilter, bChapterFilter, bTypeFilter, bLevelFilter, bSearch, quizGrade]);

  const allAvailableQuestions = useMemo(() => {
    return bankQuestions;
  }, [bankQuestions]);

  const ensureQuizzesLoaded = useCallback(async () => {
    if (!isDatabaseConnected() || quizzesRef.current.length > 0) return;
    try {
      const loaded = await getQuizzesMetadata('all');
      if (loaded && loaded.length > 0) {
        setQuizzes(loaded);
      }
    } catch (e) {
      console.warn("Lỗi nạp danh sách đề thi cho Ngân hàng:", e);
    }
  }, []);

  // Lazy-loading: Tự động nạp đúng 40 câu theo bộ lọc khi người dùng đổi Khối, Chương, Dạng, Mức độ hoặc Số trang
  useEffect(() => {
    if (activeTab !== 'bank' && !isBankOpen) return;
    if (!isDatabaseConnected()) return;

    const currentKey = `${bGradeFilter}_${bChapterFilter}_${bTypeFilter}_${bLevelFilter}_${bSearch}_${bPage}`;
    if (lastBankQueryRef.current === currentKey) return;

    const timer = setTimeout(async () => {
      lastBankQueryRef.current = currentKey;
      setIsDataLoading(true);
      try {
        const paged = await getBankQuestionsPage(
          bPage,
          40,
          bGradeFilter,
          bChapterFilter,
          bTypeFilter,
          bLevelFilter,
          bSearch
        );
        setBankQuestions(paged.data);
        setBankTotal(paged.total);
      } catch (e) {
        console.error("Lỗi lazy load ngân hàng câu hỏi:", e);
      } finally {
        setIsDataLoading(false);
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [activeTab, isBankOpen, bGradeFilter, bChapterFilter, bTypeFilter, bLevelFilter, bSearch, bPage]);

  // Quiz Handlers
  const handleCreateQuiz = () => {
    const currentYear = getCurrentAcademicYear();
    const activeChapter = qChapterFilter !== 'all' ? qChapterFilter : '';
    const activeFolder = qActiveFolderId ? folders.find(f => f.id === qActiveFolderId) : null;

    setEditingQuizId(null); 
    setQuizTitle(''); 
    setQuizGrade(qGradeFilter !== 'all' ? qGradeFilter : (activeFolder?.grade || '10')); 
    setQuizType('test'); 
    setQuizAcademicYear(qAcademicYearFilter !== 'all' && qAcademicYearFilter !== 'none' ? qAcademicYearFilter : currentYear);
    setIsPublished(false); 
    setIsMonitored(false); 
    setIsUnlisted(false);
    setTargetType('all'); 
    setAssignedClassIds([]); 
    setMaxAttempts(2); 
    setAllowReview(false);
    setDuration(45); 
    setOrderIndex(1); 
    setCategory(activeFolder ? activeFolder.chapterName : activeChapter);
    setQuizFolderId(activeFolder ? activeFolder.id : '');
    setQuizFolderName(activeFolder ? activeFolder.name : '');
    setStartTime(''); 
    setEndTime(''); 
    setQuestions([]); 
    setIsEditingQuiz(true);
    setActiveTab('quizzes');
  };

  const handleEditQuiz = async (quiz: Quiz) => {
    setIsDataLoading(true);
    try {
        const fullQuiz = await getQuizById(quiz.id, true);
        if (fullQuiz) {
            setEditingQuizId(fullQuiz.id); 
            setQuizTitle(fullQuiz.title); 
            setQuizGrade(fullQuiz.grade);
            setQuizAcademicYear(fullQuiz.academicYear || getCurrentAcademicYear());
            setQuizType(fullQuiz.type); 
            setIsPublished(fullQuiz.isPublished); 
            setIsMonitored(fullQuiz.isMonitored || false);
            setIsUnlisted(fullQuiz.isUnlisted || false);
            setTargetType(fullQuiz.targetType || 'all');
            setAssignedClassIds(fullQuiz.assignedClassIds || []);
            setMaxAttempts(fullQuiz.maxAttempts ?? 2);
            setAllowReview(fullQuiz.allowReview ?? (fullQuiz.type === 'practice'));
            setDuration(fullQuiz.durationMinutes); 
            setOrderIndex(fullQuiz.orderIndex || 1); 
            setCategory(fullQuiz.category || ''); 
            setQuizFolderId(fullQuiz.folderId || '');
            setQuizFolderName(fullQuiz.folderName || '');
            setStartTime(fullQuiz.startTime || '');
            setEndTime(fullQuiz.endTime || ''); 
            setQuestions(fullQuiz.questions); 
            setIsEditingQuiz(true);
            setActiveTab('quizzes');
        }
    } finally {
        setIsDataLoading(false);
    }
  };

  const handlePreviewQuiz = async (quiz: Quiz) => {
    setIsDataLoading(true);
    try {
        const fullQuiz = await getQuizById(quiz.id, true);
        if (fullQuiz) setPreviewQuiz(fullQuiz);
    } finally {
        setIsDataLoading(false);
    }
  };

  const handleViewResultDetail = async (res: Result) => {
    setIsDataLoading(true);
    try {
        const [fullResult, fullQuiz] = await Promise.all([
            getResultById(res.id),
            getQuizById(res.quizId, true)
        ]);
        if (fullResult && fullQuiz) {
            setSelectedResultDetail({ result: fullResult, quiz: fullQuiz });
        } else {
            alert("Không tìm thấy dữ liệu chi tiết cho kết quả này.");
        }
    } catch (e) {
        console.error("Error loading result detail:", e);
        alert("Lỗi khi tải chi tiết bài làm.");
    } finally {
        setIsDataLoading(false);
    }
  };

  const handleSyncAllQuizzes = async () => {
    setIsSyncing(true);
    try {
      clearAllLocalCaches();
      const count = await syncAllQuizzesMetadata();
      await loadTabData('quizzes', true);
      showAlert("Đã khôi phục thành công", `Toàn bộ ${count} đề thi đã được quét và tải lại trọn vẹn từ Cloud CSDL. Các câu hỏi đều hiển thị bình thường!`, "success");
    } catch (e: any) {
      showAlert("Thông báo", "Lỗi khi đồng bộ: " + (e.message || "Không xác định"), "error");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleSyncBank = async (forceAll: boolean = false) => {
    setIsSyncing(true);
    try {
      const stats = await syncQuizzesToBank(forceAll);
      setIsSyncBankModalOpen(false);
      
      if (stats.syncedQuizzesCount === 0 && !forceAll) {
        showAlert(
          "Dữ liệu đã cập nhật",
          `Tất cả đề thi (${stats.totalQuizzes} đề) đều đã được đồng bộ vào Ngân hàng từ trước. Không có đề thi mới/sửa đổi nào cần quét. Nếu muốn quét lại từ đầu, bạn có thể chọn "Lựa chọn 2: Quét toàn bộ tất cả đề".`,
          "info"
        );
      } else {
        const modeTitle = forceAll ? "Đồng bộ Toàn bộ Đề thi" : "Đồng bộ Đề thi Mới & Đã Sửa";
        showAlert(
          `${modeTitle} thành công`,
          `Kết quả quét ${stats.syncedQuizzesCount} đề thi (${stats.total} câu hỏi):\n• Thêm mới vào Ngân hàng: ${stats.added} câu\n• Cập nhật thông tin (mức độ/lời giải): ${stats.updated} câu\n• Bỏ qua câu đã có (khử trùng lặp): ${stats.skipped} câu\n• Đã gắn cờ đồng bộ cho ${stats.syncedQuizzesCount} đề thi.`,
          "success"
        );
      }
      loadTabData('bank');
      loadTabData('quizzes');
    } catch (e) {
      showAlert("Lỗi đồng bộ", "Có lỗi xảy ra khi đồng bộ ngân hàng câu hỏi.", "error");
    } finally {
      setIsSyncing(false);
    }
  };

  const handleAiGenerate = async (config: {
    topic: string;
    p1: number;
    p2: number;
    p3: number;
    target: 'editor' | 'bank';
    editorAction?: 'replace' | 'append';
    matrix?: { easy: number; medium: number; hard: number; vhard: number };
    pdfBase64?: string;
    onProgress?: (status: string, percent?: number) => void;
  }) => {
    setIsAiLoading(true);
    try {
      const newQs = await generateQuizFromPrompt({
        topic: config.topic,
        grade: quizGrade,
        part1Count: config.p1,
        part2Count: config.p2,
        part3Count: config.p3,
        matrix: config.matrix,
        pdfBase64: config.pdfBase64
      }, config.onProgress);
      
      if (config.target === 'editor') {
        const isAppend = config.editorAction === 'append';
        if (isAppend) {
          setQuestions(prev => [...prev, ...newQs]);
        } else {
          // Mặc định: Tạo đề mới hoàn toàn (set trống đề cũ)
          setEditingQuizId(null);
          setQuestions(newQs);
          setQuizTitle(config.topic ? config.topic.slice(0, 60).toUpperCase() : 'ĐỀ THI MỚI (AI)');
        }
        setActiveTab('quizzes');
        setIsEditingQuiz(true);
      } else {
        for (const q of newQs) {
          await saveBankQuestion(q);
        }
        showAlert("Thành công", `Đã lưu ${newQs.length} câu hỏi mới vào Ngân hàng!`, "success");
        loadTabData('bank');
      }
    } catch (error: any) {
      showAlert("Lỗi tạo đề AI", error.message || "Không thể tạo đề bằng AI.", "error");
      throw error;
    } finally {
      setIsAiLoading(false);
    }
  };

  const handleGenerateFromMatrix = async (
    createdQuestions: Question[],
    newQuizTitle: string,
    target: 'editor' | 'bank',
    durationMinutes: number,
    editorAction: 'replace' | 'append' = 'replace'
  ) => {
    if (target === 'editor') {
      if (editorAction === 'append') {
        setQuestions(prev => [...prev, ...createdQuestions]);
      } else {
        // Mặc định: Tạo đề mới hoàn toàn (set trống đề cũ)
        setEditingQuizId(null);
        setQuestions(createdQuestions);
        setQuizTitle(newQuizTitle);
        setDuration(durationMinutes);
      }
      setActiveTab('quizzes');
      setIsEditingQuiz(true);
    } else {
      setIsSavingInProgress(true);
      try {
        for (const q of createdQuestions) {
          await saveBankQuestion(q);
        }
        alert(`Đã lưu ${createdQuestions.length} câu hỏi mới vào Ngân hàng!`);
        loadTabData('bank');
      } catch (e: any) {
        alert("Lỗi lưu vào ngân hàng: " + e.message);
      } finally {
        setIsSavingInProgress(false);
      }
    }
  };

  const handleSaveQuiz = async () => {
    if (!quizTitle) return alert("Vui lòng nhập tiêu đề đề thi!");
    if (questions.length === 0) return alert("Đề thi chưa có câu hỏi nào!");
    
    setIsSavingInProgress(true);
    const quiz: Quiz = {
      id: editingQuizId || uuidv4(), title: quizTitle, grade: quizGrade, type: quizType,
      academicYear: quizAcademicYear || '2025-2026',
      isPublished, isMonitored, isUnlisted, durationMinutes: duration, orderIndex, category,
      folderId: quizFolderId || undefined,
      folderName: quizFolderName || undefined,
      startTime, endTime,
      targetType, assignedClassIds, maxAttempts: maxAttempts || 2,
      allowReview: quizType === 'practice' ? true : allowReview,
      questions, createdAt: new Date().toISOString(), description: '',
      questionCount: questions.length
    };
    
    try {
      const metaQuiz: Quiz = { ...quiz, questions: [] };
      if (editingQuizId) {
          await updateQuiz(quiz);
          // Cập nhật trực tiếp vào State React đảm bảo không trùng lặp ID
          setQuizzes(prev => {
            const exists = prev.some(q => q.id === quiz.id);
            if (exists) {
              return prev.map(q => q.id === quiz.id ? metaQuiz : q);
            }
            return [metaQuiz, ...prev];
          });
      } else {
          await saveQuiz(quiz);
          // Thêm trực tiếp đề mới vào State React (lọc bỏ nếu trùng id do cache/sync)
          setQuizzes(prev => [metaQuiz, ...prev.filter(q => q.id !== quiz.id)]);
      }
      // Sau khi lưu thành công, thoát trình soạn thảo và làm trống state để sẵn sàng tạo đề mới tiếp theo
      setIsEditingQuiz(false);
      setEditingQuizId(null);
      setQuestions([]);
      setQuizTitle('');
      setQuizFolderId('');
      setQuizFolderName('');
      alert("Đã lưu đề thi thành công vào Database Cloud!");
    } catch (e: any) { 
      alert("Lỗi khi lưu đề thi: " + (e.message || "Không xác định"));
    } finally {
      setIsSavingInProgress(false);
    }
  };

  const handleToggleAllowReview = async (quizId: string, currentAllowReview: boolean) => {
    const newStatus = !currentAllowReview;
    try {
      await updateQuizAllowReview(quizId, newStatus);
      setQuizzes(prev => prev.map(q => q.id === quizId ? { ...q, allowReview: newStatus } : q));
      showAlert(
        newStatus ? "Đã mở đáp án" : "Đã khóa đáp án",
        newStatus 
          ? "Học sinh hiện đã có thể xem lại chi tiết đáp án & lời giải của đề thi này." 
          : "Đã ẩn toàn bộ đáp án và lời giải chi tiết. Học sinh chỉ thấy điểm tổng kết (chống lộ đề).",
        "success"
      );
    } catch (e: any) {
      showAlert("Lỗi", "Không thể cập nhật quyền xem đáp án: " + (e.message || "Không xác định"), "error");
    }
  };

  const handleDeleteQuiz = async (id: string) => {
    if (confirm("Bạn có chắc chắn muốn xóa vĩnh viễn đề thi này không?")) { 
        setIsDataLoading(true);
        try {
            await deleteQuiz(id); 
            // Xóa trực tiếp khỏi State React mà không cần re-fetch toàn bộ danh sách
            setQuizzes(prev => prev.filter(q => q.id !== id));
            alert("Đã xóa đề thi thành công.");
        } catch (e: any) {
            alert("Lỗi khi xóa đề thi: " + (e.message || "Không xác định"));
        } finally {
            setIsDataLoading(false);
        }
    }
  };

  const handleUpdateQuiz = async (updatedQuiz: Quiz) => {
    try {
      setQuizzes(prev => prev.map(q => q.id === updatedQuiz.id ? { 
        ...q, 
        title: updatedQuiz.title,
        questionCount: updatedQuiz.questionCount || (updatedQuiz.questions ? updatedQuiz.questions.length : q.questionCount)
      } : q));
      showAlert("Thành công", "Đã đổi tên đề thi thành công!", "success");
    } catch (e: any) {
      showAlert("Lỗi", "Không thể đổi tên đề thi: " + (e.message || "Không xác định"), "error");
    }
  };

  const handleQuickAssignTarget = async (quizIds: string[], targetType: 'all' | 'classes', assignedClassIds: string[]) => {
    try {
      if (quizIds.length === 1) {
        await updateQuizTarget(quizIds[0], targetType, assignedClassIds);
      } else {
        await batchUpdateQuizTarget(quizIds, targetType, assignedClassIds);
      }
      // Cập nhật ngay trên state local để phản hồi tức thì
      setQuizzes(prev => prev.map(q => {
        if (quizIds.includes(q.id)) {
          return {
            ...q,
            targetType,
            assignedClassIds: targetType === 'classes' ? assignedClassIds : []
          };
        }
        return q;
      }));
      alert(`Đã cập nhật phân quyền phòng/lớp cho ${quizIds.length} đề thi thành công!`);
    } catch (error: any) {
      alert("Lỗi khi cập nhật phân quyền: " + (error.message || "Không xác định"));
    }
  };

  const handleQuickUpdateAcademicYear = async (quizIds: string[], newYear: string) => {
    try {
      if (quizIds.length === 1) {
        await updateQuizAcademicYear(quizIds[0], newYear);
      } else {
        await batchUpdateQuizAcademicYear(quizIds, newYear);
      }
      setQuizzes(prev => prev.map(q => {
        if (quizIds.includes(q.id)) {
          return {
            ...q,
            academicYear: newYear
          };
        }
        return q;
      }));
    } catch (error: any) {
      alert("Lỗi khi cập nhật năm học: " + (error.message || "Không xác định"));
      throw error;
    }
  };

  const handleSaveFolder = async (folder: QuizFolder) => {
    try {
      await saveQuizFolder(folder);
      setFolders(prev => {
        const idx = prev.findIndex(f => f.id === folder.id);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = folder;
          return next;
        }
        return [folder, ...prev];
      });
      alert(`Đã lưu thư mục "${folder.name}" thành công!`);
    } catch (err: any) {
      alert("Lỗi khi lưu thư mục: " + (err.message || "Không xác định"));
    }
  };

  const handleDeleteFolder = async (id: string) => {
    try {
      await deleteQuizFolder(id);
      setFolders(prev => prev.filter(f => f.id !== id));
      // Gỡ folderId khỏi state quizzes
      setQuizzes(prev => prev.map(q => q.folderId === id ? { ...q, folderId: undefined, folderName: undefined } : q));
    } catch (err: any) {
      alert("Lỗi khi xóa thư mục: " + (err.message || "Không xác định"));
    }
  };

  const handleBatchMoveToFolder = async (quizIds: string[], folderId?: string, folderName?: string, chapterName?: string) => {
    try {
      await batchMoveQuizzesToFolder(quizIds, folderId, folderName, chapterName);
      setQuizzes(prev => prev.map(q => {
        if (quizIds.includes(q.id)) {
          return {
            ...q,
            folderId: folderId,
            folderName: folderName,
            category: chapterName || q.category
          };
        }
        return q;
      }));
    } catch (err: any) {
      alert("Lỗi khi di chuyển đề thi vào thư mục: " + (err.message || "Không xác định"));
      throw err;
    }
  };

  const handlePdfExtract = async (e: React.ChangeEvent<HTMLInputElement>, includeSolutions: boolean = true) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsAiLoading(true);
    try {
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const base64 = (reader.result as string).split(',')[1];
          const newQs = await parseQuestionsFromPDF(base64, includeSolutions);
          setQuestions([...questions, ...newQs]);
        } catch (error: any) {
          alert("Lỗi bóc tách PDF: " + (error.message || 'Lỗi xử lý'));
        } finally {
          setIsAiLoading(false);
        }
      };
      reader.readAsDataURL(file);
    } catch (error: any) { alert(error.message); setIsAiLoading(false); }
  };

  const handleTextExtract = async (text: string, includeSolutions: boolean = true, docxMeta?: DocxExtractResult) => {
      if (!text.trim() && (!docxMeta || docxMeta.images.length === 0)) return;
      setIsAiLoading(true);
      try {
          let newQs = await parseQuestionsFromText(text, includeSolutions);
          if (docxMeta && docxMeta.images.length > 0) {
              const imgRes = await attachDocxImagesToQuestions(newQs, docxMeta.text, docxMeta.images);
              newQs = imgRes.questions;
              setQuestions(prev => [...prev, ...newQs]);
              const skippedNote = docxMeta.skippedUnsupportedCount > 0
                ? `\n• Bỏ qua ${docxMeta.skippedUnsupportedCount} hình vector WMF/EMF (công thức cũ không hỗ trợ hiển thị web).`
                : '';
              const failNote = imgRes.failedCount > 0 ? `\n• Có ${imgRes.failedCount} ảnh chưa tải lên được.` : '';
              showAlert(
                "Bóc tách DOCX thành công",
                `Đã trích xuất ${newQs.length} câu hỏi và tự động gắn ${imgRes.attachedCount}/${docxMeta.images.length} hình ảnh từ file Word!${skippedNote}${failNote}`,
                "success"
              );
          } else {
              newQs = stripUnresolvedDocxTokens(newQs);
              setQuestions(prev => [...prev, ...newQs]);
              if (docxMeta && docxMeta.skippedUnsupportedCount > 0) {
                  showAlert(
                    "Bóc tách DOCX thành công",
                    `Đã trích xuất ${newQs.length} câu hỏi. Lưu ý: file có ${docxMeta.skippedUnsupportedCount} hình dạng WMF/EMF cũ hoặc lỗi không hỗ trợ tự động gắn ảnh.`,
                    "info"
                  );
              }
          }
      } catch (error: any) {
          alert(error.message);
      } finally {
          setIsAiLoading(false);
      }
  };

  const handleUploadImage = async (id: string, f: File, customProvider?: 'auto' | 'base64' | 'imgbb') => {
    setUploadingId(id);
    try {
      const res = await uploadQuizImageWithResult(f, customProvider);
      if (res && res.url) {
        setQuestions(prev => prev.map(q => q.id === id ? { ...q, imageUrl: res.url } : q));
      }
    } catch (err: any) {
      console.error("Lỗi khi tải ảnh:", err);
      alert("Lỗi khi tải ảnh: " + (err?.message || "Không xác định"));
    } finally {
      setUploadingId(null);
    }
  };

  const handleCleanLabels = () => {
    const stripLabel = (text: string): string => {
        if (!text) return "";
        let cleaned = normalizeFullText(text.trim());
        const labelRegex = /^(?:\*?[A-D][.)/:]\s+|\*?[A-D]\.(?=\$)|\*?[a-d][.)/:]\s+|\*?[1-9][.)]\s+)/;
        while (labelRegex.test(cleaned)) {
            cleaned = cleaned.replace(labelRegex, "").trim();
        }
        return cleaned;
    };

    const cleanedQuestions = questions.map(q => {
        const newQ = { ...q };
        newQ.text = stripLabel(q.text);
        if (q.solution) newQ.solution = normalizeFullText(q.solution);
        
        if (q.options) {
            newQ.options = q.options.map(opt => stripLabel(opt));
        }

        if (q.type === 'mcq' && q.correctAnswer && q.options) {
            const currentAns = q.correctAnswer.trim();
            const cleanAns = stripLabel(currentAns);
            
            // Nếu đáp án hiện tại là một nhãn đơn lẻ (A, B, C, D)
            const matchLabel = currentAns.match(/^[A-D][\.\)\s]*$/i);
            if (matchLabel) {
                const label = matchLabel[0].charAt(0).toUpperCase();
                const index = label.charCodeAt(0) - 65;
                if (q.options[index]) {
                    newQ.correctAnswer = stripLabel(q.options[index]);
                }
            } else {
                newQ.correctAnswer = cleanAns;
            }
        }

        if (q.subQuestions) {
            newQ.subQuestions = q.subQuestions.map(sq => ({
                ...sq,
                text: stripLabel(sq.text)
            }));
        }
        return newQ;
    });

    setQuestions(cleanedQuestions);
    showAlert("Thành công", "Đã chuẩn hóa dấu tiếng Việt, sửa lỗi vỡ chữ và dọn dẹp nhãn cho toàn bộ câu hỏi!", "success");
  };

  const handleImportCsv = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsDataLoading(true);
    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: async (resultsObj: any) => {
        setIsDataLoading(false);
        const data = resultsObj.data as any[];
        if (!data || data.length === 0) {
          showAlert("Không có dữ liệu", "File CSV rỗng hoặc không đúng định dạng.", "error");
          e.target.value = '';
          return;
        }

        const firstRow = data[0];
        const headers = Object.keys(firstRow).map(h => h.toLowerCase().trim());
        
        // Cụ thể hóa kiểm tra file học sinh
        const isUserFile = headers.includes('role') || 
                           headers.includes('student_code') || 
                           headers.includes('studentcode') || 
                           headers.includes('mahs') || 
                           headers.includes('hoten');
                           
        const isResultFile = headers.includes('score') || headers.includes('quiz_id') || headers.includes('quizid');

        if (isUserFile) {
          const parsedUsers: User[] = data.map(row => {
            const getVal = (keys: string[]) => {
              for (const k of keys) {
                const foundKey = Object.keys(row).find(x => x.toLowerCase().trim() === k.toLowerCase().trim());
                if (foundKey && row[foundKey] !== undefined) {
                  return String(row[foundKey]).trim();
                }
              }
              return '';
            };

            const rawMahs = getVal(['mahs', 'studentCode', 'student_code', 'studentcode']);
            const rawSbd = getVal(['sbd', 'sobaodanh', 'so_bao_danh', 'Số báo danh (SBD)']).replace(/\D/g, '').slice(0, 6);
            const fullName = getVal(['hoten', 'fullName', 'full_name', 'fullname']) || 'Học sinh';
            const grade = (getVal(['khoi', 'grade']) || '12') as Grade;
            const password = getVal(['pass', 'password']) || '123';
            const role = (getVal(['role']) || 'student') as Role;
            const rawClassName = getVal(['lop', 'class', 'className', 'classname']);
            const rawAcademicYear = getVal(['nienkhoa', 'academicYear', 'academic_year', 'namhoc']);

            const studentCode = rawMahs.toUpperCase();
            const username = studentCode.toLowerCase();

            // Tìm class tương ứng nếu có
            let matchedClass = classes.find(c => 
              c.name.trim().toLowerCase() === rawClassName.trim().toLowerCase() &&
              (!rawAcademicYear || c.academicYear.trim() === rawAcademicYear.trim())
            );

            return {
              id: String(row.id || uuidv4()),
              username,
              password,
              role,
              fullName,
              studentCode,
              sbd: rawSbd || undefined,
              grade: (matchedClass ? matchedClass.grade : grade) as Grade,
              classId: matchedClass?.id || (row.classId || row.class_id || undefined),
              className: matchedClass?.name || (rawClassName || undefined),
              academicYear: matchedClass?.academicYear || (rawAcademicYear || undefined),
              points: Number(row.points || 0)
            };
          }).filter(u => u.role === 'student' && u.studentCode);

          if (parsedUsers.length === 0) {
            showAlert(
              "Định dạng không khớp", 
              "Không tìm thấy học sinh hợp lệ. Yêu cầu file CSV chứa các cột thông tin: Mahs (hoặc studentCode), Hoten (hoặc fullName), khoi (hoặc grade), pass (hoặc password).", 
              "error"
            );
            e.target.value = '';
            return;
          }

          if (isDatabaseConnected()) {
            showConfirm(
              "Nạp học sinh từ CSV",
              `Bạn đang kết nối Cloud. Bạn có chắc chắn muốn nạp và lưu trữ vĩnh viễn ${parsedUsers.length} học sinh này vào Database Cloud? Các học sinh có mã số trùng lặp sẽ tự động cập nhật thông tin mới.`,
              async () => {
                setIsDataLoading(true);
                try {
                  await saveUsersBatch(parsedUsers);
                  await loadTabData('students');
                  showAlert(
                    "Thành công", 
                    `Đã nạp và lưu thành công ${parsedUsers.length} học sinh lên Database Cloud!`, 
                    "success"
                  );
                } catch (err: any) {
                  showAlert("Lỗi", "Không thể lưu học sinh lên Database: " + err.message, "error");
                } finally {
                  setIsDataLoading(false);
                }
              },
              undefined,
              "Đồng ý lưu Cloud",
              "Hủy"
            );
          } else {
            setStudents(parsedUsers);
            setStudentsTotal(parsedUsers.length);
            showAlert(
              "Đã tải tạm thời", 
              `Đã tải tạm thời ${parsedUsers.length} học sinh vào bộ nhớ (Chưa lưu trữ Cloud vì mất kết nối Database).`, 
              "success"
            );
          }
        } else if (isResultFile) {
          // File kết quả thi
          const parsedResults = data.map(row => {
            const sId = row.studentId || row.student_id;
            const scStr = String(row.studentCode || row.student_code || "").trim();
            return {
              ...row,
              id: row.id || uuidv4(),
              quizId: row.quizId || row.quiz_id,
              studentId: sId,
              studentCode: scStr || 'N/A',
              studentName: row.studentName || row.student_name || row.full_name || 'Học sinh',
              score: Number(row.score || 0),
              submittedAt: row.submittedAt || row.submitted_at || new Date().toISOString()
            };
          });

          setResults(parsedResults);
          setResultsTotal(parsedResults.length);
          showAlert("Thành công", `Đã tải ${parsedResults.length} kết quả thi từ file CSV.`, "success");
        } else {
          showAlert(
            "Không thể nhận diện", 
            "Định dạng file CSV không được hỗ trợ. Hãy sử dụng các cột tiêu đề sau: Mahs, Hoten, khoi, pass.", 
            "error"
          );
        }
        e.target.value = '';
      },
      error: (err: any) => {
        setIsDataLoading(false);
        showAlert("Lỗi đọc file", "Không thể parse file CSV: " + err.message, "error");
        e.target.value = '';
      }
    });
  };

  const handleSaveStudent = async () => {
    if (!studentForm.fullName || !studentForm.studentCode) {
      return showAlert("Thiếu thông tin", "Vui lòng điền đủ thông tin học sinh!", "warning");
    }
    
    const code = studentForm.studentCode.trim().toUpperCase();
    const cleanSbd = (studentForm.sbd || '').replace(/\D/g, '').slice(0, 6);
    
    // Kiểm tra trùng mã học sinh (MAHS)
    const isDuplicate = students.some(s => s.studentCode === code && s.id !== selectedStudent?.id);
    if (isDuplicate) {
      return showAlert("Trùng mã số học sinh", `Mã học sinh "${code}" đã tồn tại trong hệ thống. Vui lòng kiểm tra lại!`, "error");
    }

    if (cleanSbd) {
      const dupSbd = students.find(s => s.sbd === cleanSbd && s.id !== selectedStudent?.id);
      if (dupSbd) {
        return showAlert("Trùng số báo danh", `SBD "${cleanSbd}" đã được gán cho học sinh "${dupSbd.fullName}".`, "error");
      }
    }

    setIsSavingStudent(true);
    try {
      const newUser: User = {
        id: selectedStudent?.id || uuidv4(), username: code.toLowerCase(),
        password: studentForm.password, role: 'student', fullName: studentForm.fullName,
        studentCode: code,
        sbd: cleanSbd || undefined,
        grade: studentForm.grade,
        classId: studentForm.classId,
        className: studentForm.className,
        academicYear: studentForm.academicYear,
        points: selectedStudent?.points || 0
      };
      await saveUser(newUser); setIsStudentModalOpen(false); await loadTabData('students', true);
      showAlert("Thành công", `Đã lưu học sinh ${studentForm.fullName} thành công!`, "success");
    } catch (e: any) { 
      showAlert("Lỗi", "Lỗi lưu học sinh trên Cloud", "error"); 
    } finally { 
      setIsSavingStudent(false); 
    }
  };

  const handleAssignRandomSbd = async (targetIds?: string[], overwriteExisting: boolean = false) => {
    setIsDataLoading(true);
    try {
      const fullPool = studentsTotal > students.length ? await getUsers(true) : students;
      const studentPool = fullPool.filter(u => u.role === 'student');
      const { updatedCount, updatedUsers } = await assignRandomSbdForStudents(studentPool, {
        targetIds,
        overwriteExisting,
      });
      setStudents(updatedUsers);
      setStudentsTotal(updatedUsers.length);
      if (updatedCount > 0) {
        showAlert("Thành công", `Đã cấp ngẫu nhiên Số báo danh 6 chữ số cho ${updatedCount} học sinh!`, "success");
      } else {
        showAlert("Thông báo", "Tất cả học sinh đều đã có Số báo danh. Hãy tích chọn học sinh nếu muốn tạo lại SBD mới.", "info");
      }
    } catch (e: any) {
      showAlert("Lỗi", "Không thể tạo SBD ngẫu nhiên: " + (e?.message || "Lỗi kết nối"), "error");
    } finally {
      setIsDataLoading(false);
    }
  };

  const handleBulkAssignClass = async (studentIds: string[], classInfo: any) => {
    setIsDataLoading(true);
    try {
      if (classInfo) {
        await assignStudentsToClass(studentIds, {
          classId: classInfo.classId,
          className: classInfo.className,
          academicYear: classInfo.academicYear,
          grade: classInfo.grade
        });
      } else {
        await assignStudentsToClass(studentIds, null);
      }
      await loadTabData('students', true);
      showAlert("Thành công", `Đã cập nhật phân lớp cho ${studentIds.length} học sinh!`, "success");
    } catch (e: any) {
      showAlert("Lỗi", "Không thể phân lớp: " + (e.message || "Lỗi không xác định"), "error");
    } finally {
      setIsDataLoading(false);
    }
  };

  const handleDeleteStudent = async (id: string, name: string) => {
    showConfirm(
      "Xác nhận xóa học sinh",
      `CẢNH BÁO: Xóa học sinh "${name}" sẽ xóa vĩnh viễn toàn bộ lịch sử bài làm của học sinh này trên Database. Bạn có chắc chắn muốn tiếp tục?`,
      async () => {
        await handleDeleteStudentsBatch([id]);
      }
    );
  };

  const handleDeleteResultBatch = async (resultsToDelete: Result[]) => {
    setIsDataLoading(true);
    try {
        await Promise.all(resultsToDelete.map(r => deleteResult(r.id)));
        await loadTabData('results', true);
        showAlert("Thành công", `Đã xóa thành công ${resultsToDelete.length} bản ghi kết quả thi.`, "success");
    } catch (e: any) {
        showAlert("Lỗi", "Lỗi khi xóa kết quả: " + e.message, "error");
    } finally {
        setIsDataLoading(false);
    }
  };

  const handleDeleteStudentsBatch = async (studentIds: string[]) => {
    setIsDataLoading(true);
    try {
        await Promise.all(studentIds.map(id => deleteUser(id)));
        await loadTabData('students', true);
        showAlert("Thành công", `Đã xóa thành công ${studentIds.length} học sinh.`, "success");
    } catch (e: any) {
        showAlert("Lỗi", "Lỗi khi xóa học sinh: " + e.message, "error");
    } finally {
        setIsDataLoading(false);
    }
  };

  const handleResetPassword = async (student: User) => {
    const defaultPass = '123';
    showConfirm(
      "Đặt lại mật khẩu",
      `Đặt lại mật khẩu cho học sinh "${student.fullName}" về mặc định "${defaultPass}"?`,
      async () => {
        setIsDataLoading(true);
        try {
          const success = await changePassword(student.id, defaultPass);
          if (success) {
            showAlert("Thành công", `Đã đặt lại mật khẩu cho ${student.fullName} thành công về "123"!`, "success");
            loadTabData('students', true);
          } else {
            showAlert("Thất bại", "Có lỗi xảy ra khi đặt lại mật khẩu trên Cloud.", "error");
          }
        } catch (e: any) {
          showAlert("Lỗi", "Lỗi: " + e.message, "error");
        } finally {
          setIsDataLoading(false);
        }
      }
    );
  };

  const handleLoadMoreStudents = async () => {
    setIsDataLoading(true);
    try {
      const nextPage = studentsPage + 1;
      const paged = await getUsersPage(nextPage, 50, sSearch);
      setStudents(prev => [...prev, ...paged.data.filter(u => u.role === 'student')]);
      setStudentsPage(nextPage);
      setStudentsTotal(paged.total);
    } catch (e) {
      console.error("Lỗi tải thêm học sinh:", e);
    } finally {
      setIsDataLoading(false);
    }
  };

  const handleLoadMoreResults = async () => {
    setIsDataLoading(true);
    try {
      const nextPage = resultsPage + 1;
      const paged = await getResultsMetadataPage(nextPage, 50, rQuizFilter, rSearch);
      setResults(prev => [...prev, ...paged.data]);
      setResultsPage(nextPage);
      setResultsTotal(paged.total);
    } catch (e) {
      console.error("Lỗi tải thêm kết quả:", e);
    } finally {
      setIsDataLoading(false);
    }
  };

  const dbConnected = isDatabaseConnected();

  return (
    <div onClick={handleMainClick} className="flex-1 min-h-[calc(100vh-6.5rem)] bg-white flex">
      <aside className="w-16 lg:w-64 bg-slate-900 text-white flex flex-col shrink-0 transition-all">
        <div className="p-4 lg:p-6 border-b border-white/10 text-center lg:text-left">
          <h2 className="text-xl font-black uppercase tracking-tighter italic">
            <span className="hidden lg:inline">TNMenu<span className="text-blue-500">_U60</span></span>
            <span className="lg:hidden text-blue-500">EQ</span>
          </h2>
        </div>
        <nav className="flex-1 p-2 lg:p-3 space-y-1 mt-2">
          {[
            { id: 'quizzes', icon: LayoutDashboard, label: 'Đề thi' },
            { id: 'review', icon: Presentation, label: 'Sửa Bài Bảng' },
            { id: 'classes', icon: GraduationCap, label: 'Lớp học' },
            { id: 'ai', icon: Sparkles, label: 'AI Soạn đề' },
            { id: 'students', icon: Users, label: 'Học sinh' },
            { id: 'results', icon: BarChart3, label: 'Bảng điểm' },
            { id: 'ctt', icon: Activity, label: 'Phân tích CTT' },
            { id: 'paper_grader', icon: ScanLine, label: 'Chấm bài giấy' },
            { id: 'monitor', icon: ShieldAlert, label: 'Giám sát' },
            { id: 'chapters', icon: FolderTree, label: 'Chương' },
            { id: 'lessons', icon: BookOpen, label: 'Bài học & Link' },
            { id: 'bank', icon: Database, label: 'Ngân hàng' },
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => { 
                setActiveTab(tab.id as AdminTab); 
                setIsEditingQuiz(false); 
              }}
              className={`w-full flex items-center justify-center lg:justify-start gap-3 px-4 py-2.5 rounded-xl text-[10px] font-black uppercase transition-all ${activeTab === tab.id ? 'bg-blue-600 text-white' : 'text-slate-400 hover:bg-white/5'}`}
            >
              <tab.icon size={18}/> <span className="hidden lg:inline">{tab.label}</span>
            </button>
          ))}
        </nav>
        
        <div className="p-2 lg:p-3 border-t border-white/10 mt-auto">
          <button
            onClick={async () => {
              clearAllLocalCaches();
              await loadTabData(activeTab, true);
              showAlert("Đã đồng bộ", "Đã dọn dẹp toàn bộ bộ nhớ đệm và tải dữ liệu mới nhất 100% từ Máy chủ!", "success");
            }}
            disabled={isDataLoading}
            title="Xóa cache và tải lại toàn bộ dữ liệu mới nhất từ Cloud"
            className="w-full flex items-center justify-center lg:justify-start gap-3 px-4 py-2.5 rounded-xl text-[10px] font-black uppercase text-slate-400 hover:text-white hover:bg-white/5 transition-all"
          >
            <RefreshCw size={18} className={isDataLoading ? "animate-spin text-blue-400" : ""} />
            <span className="hidden lg:inline">Xóa Cache & Đồng bộ</span>
          </button>
        </div>
      </aside>

      <main 
        ref={mainScrollRef}
        tabIndex={-1}
        onClick={handleMainClick}
        className="flex-1 bg-slate-50 outline-none focus:outline-none flex flex-col"
      >
        <div className="p-4 lg:p-6 max-w-[1600px] w-full mx-auto flex-1 flex flex-col">
          {!dbConnected && (
            <div className="mb-8 bg-red-50 border-2 border-red-100 p-8 rounded-[3rem] shadow-sm flex flex-col md:flex-row items-center justify-between gap-6 animate-pulse">
                <div className="flex items-center gap-5">
                    <div className="p-4 bg-red-600 text-white rounded-[1.5rem] shadow-lg"><AlertTriangle size={28}/></div>
                    <div>
                        <h4 className="text-red-900 font-black uppercase text-sm">Hệ thống đang mất kết nối Database</h4>
                        <p className="text-red-700 text-[10px] font-bold uppercase tracking-tight mt-1 leading-tight">Bạn không thể tải dữ liệu từ Cloud. Vui lòng sử dụng file CSV đã export từ Supabase để xem tạm thời.</p>
                    </div>
                </div>
                <div className="flex gap-3">
                    <label className="flex items-center gap-2 px-8 py-4 bg-white text-red-600 border border-red-200 rounded-2xl hover:bg-red-600 hover:text-white transition-all text-[10px] font-black uppercase shadow-sm cursor-pointer">
                        <FileUp size={16}/> Chọn file CSV
                        <input type="file" accept=".csv" className="hidden" onChange={handleImportCsv}/>
                    </label>
                </div>
            </div>
          )}

          {activeTab === 'quizzes' && (
            isEditingQuiz ? (
              <>
                {isSavingInProgress && (
                    <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-[3000] flex items-center justify-center">
                        <div className="bg-white p-10 rounded-[2rem] shadow-2xl flex flex-col items-center gap-4">
                            <Loader2 className="animate-spin text-blue-600" size={48}/>
                            <p className="font-black uppercase text-xs tracking-widest text-slate-800">Đang ghi dữ liệu vào Cloud...</p>
                        </div>
                    </div>
                )}
                <QuizEditor
                    editingId={editingQuizId} title={quizTitle} setTitle={setQuizTitle}
                    grade={quizGrade} setGrade={setQuizGrade} quizType={quizType} setQuizType={setQuizType}
                    academicYear={quizAcademicYear} setAcademicYear={setQuizAcademicYear}
                    isPublished={isPublished} setIsPublished={setIsPublished} isMonitored={isMonitored} setIsMonitored={setIsMonitored}
                    isUnlisted={isUnlisted} setIsUnlisted={setIsUnlisted}
                    targetType={targetType} setTargetType={setTargetType}
                    assignedClassIds={assignedClassIds} setAssignedClassIds={setAssignedClassIds}
                    classes={classes}
                    maxAttempts={maxAttempts} setMaxAttempts={setMaxAttempts}
                    allowReview={allowReview} setAllowReview={setAllowReview}
                    duration={duration} setDuration={setDuration} category={category} setCategory={setCategory}
                    folders={folders}
                    folderId={quizFolderId} setFolderId={setQuizFolderId}
                    folderName={quizFolderName} setFolderName={setQuizFolderName}
                    orderIndex={orderIndex} setOrderIndex={setOrderIndex}
                    startTime={startTime} setStartTime={setStartTime} endTime={endTime} setEndTime={setEndTime}
                    questions={questions} setQuestions={setQuestions} chapters={chapters} onSave={handleSaveQuiz}
                    lessons={lessons} onSaveLesson={handleSaveLesson}
                    onCleanLabels={handleCleanLabels}
                    onOpenBank={(type) => { 
                        setBTypeFilter(type); 
                        setBGradeFilter(quizGrade); 
                        loadBankDataIfNeeded(quizGrade);
                        setIsBankOpen(true); 
                    }}
                    onPdfExtract={handlePdfExtract} onTextExtract={handleTextExtract} onUploadImage={handleUploadImage} uploadingId={uploadingId} isAiLoading={isAiLoading}
                    onCancel={() => {
                        setIsEditingQuiz(false);
                        setEditingQuizId(null);
                        setQuestions([]);
                        setQuizTitle('');
                        setQuizFolderId('');
                        setQuizFolderName('');
                    }}
                    onResetQuiz={() => {
                        if (window.confirm("Bạn có chắc chắn muốn làm trống đề hiện tại để tạo đề mới?")) {
                            setEditingQuizId(null);
                            setQuestions([]);
                            setQuizTitle('');
                            setQuizFolderId('');
                            setQuizFolderName('');
                        }
                    }}
                />
              </>
            ) : (
              <div className="space-y-6">
                <div className="flex justify-between items-center">
                   <div className="flex items-center gap-3">
                     <h1 className="text-xl font-black text-slate-800 uppercase italic">QUẢN LÝ ĐỀ THI</h1>
                     {isDataLoading && (
                       <span className="flex items-center gap-1.5 text-[10px] font-black uppercase text-blue-600 bg-blue-50 px-2.5 py-1 rounded-full border border-blue-200">
                         <Loader2 size={11} className="animate-spin" />
                         Đang đồng bộ...
                       </span>
                     )}
                   </div>
                   <div className="flex gap-3">
                      <button 
                        onClick={handleSyncAllQuizzes} 
                        disabled={isSyncing}
                        className="flex items-center gap-2 px-5 py-3 bg-white border-2 border-slate-200 text-slate-500 rounded-xl font-black uppercase text-[10px] shadow-sm hover:bg-slate-50 transition-all disabled:opacity-50"
                      >
                         {isSyncing ? <Loader2 className="animate-spin" size={16}/> : <RefreshCw size={16}/>}
                         CẬP NHẬT & KHÔI PHỤC ĐỀ
                      </button>
                      <button onClick={handleCreateQuiz} className="flex items-center gap-2 px-6 py-3 bg-blue-600 text-white rounded-xl font-black uppercase text-[10px] shadow-lg hover:bg-black transition-all">
                          <Plus size={16}/> TẠO ĐỀ MỚI
                      </button>
                   </div>
                </div>
                
                <QuizList 
                    quizzes={quizzes} results={results} chapters={chapters} classes={classes}
                    folders={folders}
                    onEdit={handleEditQuiz} onDelete={handleDeleteQuiz} onPreview={handlePreviewQuiz}
                    onUpdateQuiz={handleUpdateQuiz}
                    onQuickAssignTarget={handleQuickAssignTarget}
                    onToggleAllowReview={handleToggleAllowReview}
                    onQuickUpdateAcademicYear={handleQuickUpdateAcademicYear}
                    onSaveFolder={handleSaveFolder}
                    onDeleteFolder={handleDeleteFolder}
                    onBatchMoveToFolder={handleBatchMoveToFolder}
                    onOpenReviewBoard={(quizId) => {
                      setActiveReviewQuizId(quizId);
                      setActiveTab('review');
                    }}
                    onOpenCTTAnalysis={(quizId) => {
                      setActiveCttQuizId(quizId);
                      setActiveTab('ctt');
                    }}
                    onOpenPaperGrader={(quizId) => {
                      setActivePaperQuizId(quizId);
                      setActiveTab('paper_grader');
                    }}
                    qAcademicYearFilter={qAcademicYearFilter} setQAcademicYearFilter={setQAcademicYearFilter}
                    qSearch={qSearch} setQSearch={setQSearch} qGradeFilter={qGradeFilter} setQGradeFilter={setQGradeFilter}
                    qChapterFilter={qChapterFilter} setQChapterFilter={setQChapterFilter}
                    qStatusFilter={qStatusFilter} setQStatusFilter={setQStatusFilter}
                    viewMode={qViewMode} setViewMode={setQViewMode}
                    activeFolderId={qActiveFolderId} setActiveFolderId={setQActiveFolderId}
                />
              </div>
            )
          )}

          {activeTab === 'review' && (
            <div className="space-y-4">
              <QuestionReviewBoard 
                quizzes={quizzes}
                bankQuestions={allAvailableQuestions}
                initialQuizId={activeReviewQuizId}
                remotePlickersSessionId={remotePlickers.sessionId}
                remotePlickersClassId={remotePlickers.classId}
                onRemoteSessionConsumed={clearRemotePlickersParams}
                onRemoteSessionInvalid={() => {
                  clearRemotePlickersParams();
                  setRemotePlickers({ sessionId: null, classId: null });
                  setActiveTab('quizzes');
                }}
                classes={classes}
                students={students}
                onClose={() => {
                  clearRemotePlickersParams();
                  setRemotePlickers({ sessionId: null, classId: null });
                  setActiveTab('quizzes');
                }}
              />
            </div>
          )}

          {activeTab === 'classes' && (
            <ClassManager 
              classes={classes}
              students={students}
              quizzes={quizzes}
              results={results}
              chapters={chapters}
              isLoading={isDataLoading}
              onSaveClass={async (c) => {
                await saveClass(c);
                await loadTabData('classes', true);
              }}
              onDeleteClass={async (id, name) => {
                showConfirm(
                  "Xác nhận xóa lớp học",
                  `Bạn có chắc chắn muốn xóa lớp "${name}" không? Học sinh thuộc lớp này sẽ không bị xóa khỏi hệ thống mà chỉ gỡ liên kết lớp.`,
                  async () => {
                    await deleteClass(id);
                    await loadTabData('classes', true);
                  }
                );
              }}
              onAssignStudents={async (studentIds, classInfo) => {
                await assignStudentsToClass(studentIds, classInfo);
                await loadTabData('classes', true);
              }}
              onRefresh={() => loadTabData('classes', true)}
              onPreviewQuiz={handlePreviewQuiz}
            />
          )}

          {activeTab === 'ai' && (
            <div className="space-y-6">
                <h1 className="text-xl font-black text-slate-800 uppercase italic">SOẠN ĐỀ THÔNG MINH</h1>
                <AIRenderer 
                    grade={quizGrade} 
                    setGrade={setQuizGrade} 
                    chapters={chapters}
                    onGenerate={handleAiGenerate}
                    onGenerateFromMatrix={handleGenerateFromMatrix}
                    isLoading={isAiLoading}
                    hasQuestionsInEditor={questions.length > 0}
                />
            </div>
          )}

          {activeTab === 'students' && (
            <div className="space-y-6">
                <div className="flex items-center gap-3">
                  <h1 className="text-xl font-black text-slate-800 uppercase italic">DANH SÁCH HỌC SINH</h1>
                  {isDataLoading && (
                    <span className="flex items-center gap-1.5 text-[10px] font-black uppercase text-blue-600 bg-blue-50 px-2.5 py-1 rounded-full border border-blue-200">
                      <Loader2 size={11} className="animate-spin" />
                      Đang đồng bộ...
                    </span>
                  )}
                </div>
                <StudentManager 
                    students={students} results={results} quizzes={quizzes} classes={classes}
                    sSearch={sSearch} setSSearch={setSSearch} sGradeFilter={sGradeFilter} setSGradeFilter={setSGradeFilter}
                    onRefresh={() => loadTabData('students', true)}
                    onAdd={() => { setSelectedStudent(null); setStudentForm({fullName: '', studentCode: '', sbd: '', grade: '12', password: '123', classId: '', className: '', academicYear: ''}); setIsStudentModalOpen(true); }}
                    onImportCsv={handleImportCsv} onViewDetail={setViewingStudent}
                    onEdit={(u) => { setSelectedStudent(u); setStudentForm({fullName: u.fullName, studentCode: u.studentCode || '', sbd: u.sbd || '', grade: u.grade || '12', password: u.password, classId: u.classId || '', className: u.className || '', academicYear: u.academicYear || ''}); setIsStudentModalOpen(true); }}
                    onDelete={handleDeleteStudent} 
                    onBulkDelete={handleDeleteStudentsBatch}
                    onResetPassword={handleResetPassword}
                    onBulkAssignClass={handleBulkAssignClass}
                    onAssignRandomSbd={handleAssignRandomSbd}
                    totalCount={studentsTotal}
                    onLoadMore={handleLoadMoreStudents}
                    isMoreLoading={isDataLoading}
                />
            </div>
          )}

          {activeTab === 'results' && (
             <div className="space-y-6">
                <div className="flex items-center gap-3">
                  <h1 className="text-xl font-black text-slate-800 uppercase italic">KẾT QUẢ HỌC TẬP</h1>
                  {isDataLoading && (
                    <span className="flex items-center gap-1.5 text-[10px] font-black uppercase text-blue-600 bg-blue-50 px-2.5 py-1 rounded-full border border-blue-200">
                      <Loader2 size={11} className="animate-spin" />
                      Đang đồng bộ...
                    </span>
                  )}
                </div>
                <ResultsBoard 
                    results={results} quizzes={quizzes} users={students} chapters={chapters}
                    rGradeFilter={rGradeFilter} setRGradeFilter={setRGradeFilter}
                    rChapterFilter={rChapterFilter} setRChapterFilter={setRChapterFilter}
                    rQuizFilter={rQuizFilter} setRQuizFilter={setRQuizFilter}
                    rSearch={rSearch} setRSearch={setRSearch}
                    onRefresh={() => loadTabData('results', true)}
                    onClearCache={clearLocalCache}
                    onViewHistory={(name, code, title, history) => setHistoryData({ studentName: name, studentCode: code, quizTitle: title, history })}
                    onDeleteResult={handleDeleteResultBatch}
                    onImportCsv={handleImportCsv}
                    totalCount={resultsTotal}
                    onLoadMore={handleLoadMoreResults}
                    isMoreLoading={isDataLoading}
                    onOpenCTTAnalysis={(quizId) => {
                      setActiveCttQuizId(quizId || null);
                      setActiveTab('ctt');
                    }}
                />
             </div>
          )}

          {activeTab === 'ctt' && (
            <CTTAnalysisBoard
              quizzes={quizzes}
              classes={classes}
              initialQuizId={activeCttQuizId}
              onEditQuiz={handleEditQuiz}
              onQuizUpdated={(updated) => {
                setQuizzes(prev => prev.map(q => (q.id === updated.id ? { ...q, ...updated, questions: [] } : q)));
              }}
              onClose={() => setActiveTab('quizzes')}
            />
          )}

          {activeTab === 'paper_grader' && (
            <PaperGraderBoard
              quizzes={quizzes}
              classes={classes}
              students={students}
              initialQuizId={activePaperQuizId}
              onQuizUpdated={(updated) => {
                setQuizzes(prev => prev.map(q => (q.id === updated.id ? { ...q, ...updated, questions: [] } : q)));
              }}
              onResultSaved={() => {
                // Invalidate local cached results so next Bảng điểm visit fetches fresh paper results
                setResults([]);
              }}
              onStudentsUpdated={(updatedList) => {
                setStudents(updatedList);
                setStudentsTotal(updatedList.length);
              }}
            />
          )}

          {activeTab === 'monitor' && <ExamMonitor />}
          {activeTab === 'chapters' && (
            <ChapterManager chapters={chapters} onSave={async (c) => { await saveChapter(c); loadTabData('chapters'); }} onDelete={async (id) => { await deleteChapter(id); loadTabData('chapters'); }} />
          )}
          {activeTab === 'lessons' && (
            <LessonManager
              lessons={lessons}
              chapters={chapters}
              onSaveLesson={handleSaveLesson}
              onSaveBatchLessons={handleSaveBatchLessons}
              onDeleteLesson={handleDeleteLesson}
              isLoading={isDataLoading}
            />
          )}
          {activeTab === 'bank' && (
            <div className="space-y-6">
                <div className="flex justify-between items-center">
                   <div className="flex items-center gap-3">
                     <h1 className="text-xl font-black text-slate-800 uppercase italic">NGÂN HÀNG CÂU HỎI</h1>
                     {isDataLoading && (
                       <span className="flex items-center gap-1.5 text-[10px] font-black uppercase text-blue-600 bg-blue-50 px-2.5 py-1 rounded-full border border-blue-200">
                         <Loader2 size={11} className="animate-spin" />
                         Đang đồng bộ...
                       </span>
                     )}
                   </div>
                   <button 
                      onClick={() => setIsSyncBankModalOpen(true)} 
                      disabled={isSyncing}
                      className="flex items-center gap-2 px-5 py-3 bg-white border-2 border-slate-200 text-blue-600 rounded-xl font-black uppercase text-[10px] shadow-sm hover:bg-blue-50 transition-all disabled:opacity-50"
                   >
                      {isSyncing ? <Loader2 className="animate-spin" size={16}/> : <RefreshCw size={16}/>}
                      CẬP NHẬT TỪ ĐỀ THI
                   </button>
                </div>
                <QuestionBank 
                    questions={allAvailableQuestions} chapters={chapters} 
                    quizzes={quizzes}
                    onRequestQuizzes={ensureQuizzesLoaded}
                    bGradeFilter={bGradeFilter} setBGradeFilter={(g) => { setBGradeFilter(g); setBPage(1); }}
                    bChapterFilter={bChapterFilter} setBChapterFilter={(ch) => { setBChapterFilter(ch); setBPage(1); }}
                    bTypeFilter={bTypeFilter} setBTypeFilter={(t) => { setBTypeFilter(t); setBPage(1); }}
                    bLevelFilter={bLevelFilter} setBLevelFilter={(l) => { setBLevelFilter(l); setBPage(1); }}
                    bSearch={bSearch} setBSearch={(s) => { setBSearch(s); setBPage(1); }}
                    bPage={bPage} setBPage={setBPage}
                    totalCount={bankTotal}
                    isLoading={isDataLoading}
                    onAddMultiple={(qs) => { 
                        setQuestions(prev => [...prev, ...qs]); 
                        setActiveTab('quizzes'); 
                        setIsEditingQuiz(true); 
                    }}
                    onOpenMatrixGenerator={() => setActiveTab('ai')}
                    onAddNew={() => {
                        setSelectedBankQuestion(null);
                        setIsBankQuestionModalOpen(true);
                    }}
                    onEdit={(q) => {
                        setSelectedBankQuestion(q);
                        setIsBankQuestionModalOpen(true);
                    }}
                    onDelete={async (q) => {
                        if (confirm("Bạn có chắc chắn muốn xóa câu hỏi này khỏi Ngân hàng?")) {
                            await deleteBankQuestion(q.id);
                            setBankQuestions(prev => prev.filter(item => item.id !== q.id));
                            showAlert("Thành công", "Đã xóa câu hỏi khỏi Ngân hàng!", "success");
                            loadTabData('bank', true);
                        }
                    }}
                />
            </div>
          )}
        </div>
      </main>

      {/* Modals */}
      {isStudentModalOpen && (
        <StudentModal 
          isOpen={isStudentModalOpen} 
          student={selectedStudent} 
          form={studentForm} 
          setForm={setStudentForm} 
          classes={classes}
          onClose={() => setIsStudentModalOpen(false)} 
          onSave={handleSaveStudent} 
          isSaving={isSavingStudent} 
          isDuplicate={students.some(s => s.studentCode === studentForm.studentCode.trim().toUpperCase() && s.id !== selectedStudent?.id)}
        />
      )}
      {viewingStudent && <StudentDetailModal student={viewingStudent} results={results} quizzes={quizzes} onClose={() => setViewingStudent(null)} onViewResult={handleViewResultDetail} />}
      {historyData && <ResultHistoryModal isOpen={true} {...historyData} onClose={() => setHistoryData(null)} onViewDetail={handleViewResultDetail} onDeleteOne={(r) => deleteResult(r.id).then(() => loadTabData('results'))} />}
      {selectedResultDetail && <ResultDetailModal isOpen={true} result={selectedResultDetail.result} quiz={selectedResultDetail.quiz} onClose={() => setSelectedResultDetail(null)} />}
      {previewQuiz && <QuizPreviewModal quiz={previewQuiz} onClose={() => setPreviewQuiz(null)} />}
      
      {isSyncBankModalOpen && (
        <SyncBankModal 
          isOpen={isSyncBankModalOpen} 
          onClose={() => setIsSyncBankModalOpen(false)} 
          onSync={handleSyncBank} 
          isSyncing={isSyncing} 
          quizzes={quizzes} 
        />
      )}
      
      {isBankOpen && (
        <div className="fixed inset-0 bg-slate-900/40 z-[2000] flex items-stretch justify-end">
             <div className="bg-white w-full h-full flex flex-col overflow-hidden shadow-2xl">
                <div className="px-4 py-2 bg-slate-900 text-white flex justify-between items-center border-b border-white/5">
                    <div className="flex items-center gap-2">
                        <Database size={16} className="text-blue-500"/>
                        <h3 className="text-[11px] font-black uppercase italic">Chọn từ Ngân hàng</h3>
                    </div>
                    <div className="flex items-center gap-2">
                        <button 
                          onClick={() => setIsSyncBankModalOpen(true)} 
                          disabled={isSyncing}
                          className="px-2.5 py-1.5 bg-blue-600/90 hover:bg-blue-600 rounded-lg text-[9px] font-black uppercase flex items-center gap-1.5 transition-all text-white disabled:opacity-50"
                          title="Cập nhật câu hỏi từ đề thi vào Ngân hàng"
                        >
                          <RefreshCw size={12} className={isSyncing ? "animate-spin" : ""}/>
                          <span>Cập nhật từ đề thi</span>
                        </button>
                        <button onClick={() => setIsBankOpen(false)} className="px-3 py-1.5 bg-slate-800 rounded-lg hover:bg-red-600 text-[10px] font-black uppercase flex items-center gap-1">
                            <span>Đóng</span> <X size={14}/>
                        </button>
                    </div>
                </div>
                <div className="flex-1 overflow-y-auto p-4 bg-slate-50 custom-scrollbar">
                    {isBankLoading ? (
                        <div className="py-20 text-center">
                            <Loader2 className="animate-spin mx-auto text-blue-500" size={40}/>
                            <p className="mt-4 text-[10px] font-black uppercase text-slate-400">Đang tải Ngân hàng câu hỏi từ Cloud...</p>
                        </div>
                    ) : (
                        <QuestionBank 
                            questions={allAvailableQuestions} 
                            chapters={chapters}
                            quizzes={quizzes}
                            onRequestQuizzes={ensureQuizzesLoaded}
                            bGradeFilter={bGradeFilter} setBGradeFilter={(g) => { setBGradeFilter(g); setBPage(1); }}
                            bChapterFilter={bChapterFilter} setBChapterFilter={(ch) => { setBChapterFilter(ch); setBPage(1); }}
                            bTypeFilter={bTypeFilter} setBTypeFilter={(t) => { setBTypeFilter(t); setBPage(1); }}
                            bLevelFilter={bLevelFilter} setBLevelFilter={(l) => { setBLevelFilter(l); setBPage(1); }}
                            bSearch={bSearch} setBSearch={(s) => { setBSearch(s); setBPage(1); }}
                            bPage={bPage} setBPage={setBPage}
                            totalCount={bankTotal}
                            isLoading={isDataLoading}
                            onAddMultiple={(qs) => { 
                                setQuestions(prev => [...prev, ...qs]); 
                                setIsBankOpen(false); 
                            }}
                            onOpenMatrixGenerator={() => {
                                setIsBankOpen(false);
                                setActiveTab('ai');
                            }}
                        />
                    )}
                </div>
             </div>
        </div>
      )}

      {/* Alert and Confirmation Modal Overlay */}
      {alertModal && alertModal.isOpen && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[5000] flex items-center justify-center p-4">
          <div className="bg-white max-w-md w-full rounded-3xl border shadow-2xl p-6 overflow-hidden animate-scale-up">
            <div className="flex items-start gap-4 mb-4">
              <div className={`p-3 rounded-2xl shrink-0 ${
                alertModal.type === 'success' ? 'bg-emerald-50 text-emerald-600' :
                alertModal.type === 'error' ? 'bg-red-50 text-red-600' :
                alertModal.type === 'warning' ? 'bg-amber-50 text-amber-600' :
                'bg-blue-50 text-blue-600'
              }`}>
                {alertModal.type === 'success' && <DatabaseZap size={24} className="text-emerald-600" />}
                {alertModal.type === 'error' && <AlertTriangle size={24} className="text-red-600" />}
                {alertModal.type === 'warning' && <AlertTriangle size={24} />}
                {alertModal.type === 'info' && <DatabaseZap size={24} />}
              </div>
              <div className="flex-1 min-w-0">
                <h3 className="text-sm font-black text-slate-900 uppercase tracking-tight mb-1 leading-tight">{alertModal.title}</h3>
                <p className="text-xs text-slate-500 font-bold leading-relaxed break-words">{alertModal.message}</p>
              </div>
            </div>
            
            <div className="flex justify-end gap-3 mt-6">
              {alertModal.cancelText && (
                <button 
                  onClick={() => {
                    if (alertModal.onCancel) alertModal.onCancel();
                    setAlertModal(null);
                  }}
                  className="px-5 py-2.5 bg-slate-100 text-slate-600 hover:bg-slate-200 rounded-xl text-[10px] font-black uppercase transition-all"
                >
                  {alertModal.cancelText}
                </button>
              )}
              <button 
                onClick={() => {
                  if (alertModal.onConfirm) alertModal.onConfirm();
                  else setAlertModal(null);
                }}
                className={`px-5 py-2.5 text-white rounded-xl text-[10px] font-black uppercase transition-all shadow-md ${
                  alertModal.type === 'success' ? 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-100' :
                  alertModal.type === 'error' ? 'bg-red-600 hover:bg-red-700 shadow-red-100' :
                  alertModal.type === 'warning' ? 'bg-amber-500 hover:bg-amber-600 shadow-amber-100' :
                  'bg-blue-600 hover:bg-blue-700 shadow-blue-100'
                }`}
              >
                {alertModal.confirmText || 'Đồng ý'}
              </button>
            </div>
          </div>
        </div>
      )}

      {isBankQuestionModalOpen && (
        <BankQuestionModal
          isOpen={isBankQuestionModalOpen}
          question={selectedBankQuestion}
          chapters={chapters}
          grade={selectedBankQuestion?.quizGrade || (bGradeFilter !== 'all' ? bGradeFilter : quizGrade)}
          defaultChapter={selectedBankQuestion?.chapterName || (bChapterFilter !== 'all' ? bChapterFilter : '')}
          onClose={() => setIsBankQuestionModalOpen(false)}
          onSave={async (q) => {
            const isEditing = !!selectedBankQuestion;
            try {
              await saveBankQuestion(q);
              setBankQuestions(prev => {
                const next = [...prev];
                const idx = next.findIndex(item => item.id === q.id);
                if (idx !== -1) {
                  next[idx] = q;
                } else {
                  next.unshift(q);
                }
                return next;
              });

              if (isEditing) {
                // Sửa câu: Lưu trang hiện hành, lưu chương hiện hành và hiển thị theo chương hiện hành
                if (q.chapterName && bChapterFilter !== 'all' && selectedBankQuestion?.chapterName && bChapterFilter === selectedBankQuestion.chapterName) {
                  setBChapterFilter(q.chapterName);
                }
                if (q.quizGrade && bGradeFilter !== 'all' && bGradeFilter !== q.quizGrade) {
                  setBGradeFilter(q.quizGrade);
                }
                showAlert("Thành công", "Đã cập nhật câu hỏi vào Ngân hàng!", "success");
              } else {
                // Thêm mới: Tự động lọc theo khối lớp và chương vừa tạo, chuyển về trang 1
                if (q.quizGrade) setBGradeFilter(q.quizGrade);
                if (q.chapterName) setBChapterFilter(q.chapterName);
                setBTypeFilter('all');
                setBSearch('');
                setBPage(1);
                showAlert("Thành công", `Đã thêm câu hỏi mới vào Ngân hàng (${q.quizGrade ? 'Khối ' + q.quizGrade : ''}${q.chapterName ? ' - ' + q.chapterName : ''})!`, "success");
              }
              setIsBankQuestionModalOpen(false);
              loadTabData('bank', true);
            } catch (err: any) {
              console.error(err);
              showAlert("Lỗi", "Không thể lưu câu hỏi vào Ngân hàng: " + (err.message || ''), "error");
            }
          }}
        />
      )}
    </div>
  );
}
