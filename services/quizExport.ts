import { Question, Quiz } from '../types';

const SECTION_ORDER: Record<string, number> = {
    mcq: 0,
    'group-tf': 1,
    short: 2
};

const sortQuestionsBySection = (questions: Question[]): Question[] => {
    return questions
        .map((q, idx) => ({ q, idx }))
        .sort((a, b) => {
            const orderA = SECTION_ORDER[a.q.type] ?? 3;
            const orderB = SECTION_ORDER[b.q.type] ?? 3;
            if (orderA !== orderB) return orderA - orderB;
            return a.idx - b.idx;
        })
        .map(item => item.q);
};

const normalizeHtmlBreaks = (value?: string): string | undefined => {
    if (typeof value !== 'string') return value;
    return value.replace(/<br\s*\/?>/gi, '\n');
};

const normalizePoints = (points: any, type: string): number => {
    const num = typeof points === 'number' ? points : parseFloat(String(points ?? ''));
    if (!isNaN(num) && isFinite(num) && num > 0) return num;
    return type === 'group-tf' ? 1.0 : 0.25;
};

const buildCleanExportQuestion = (q: Question, idx: number, quiz: Quiz) => ({
    id: q.id,
    index: idx + 1,
    type: q.type,
    level: q.level || undefined,
    context: q.context ? normalizeHtmlBreaks(q.context) : undefined,
    text: normalizeHtmlBreaks(q.text) || '',
    options: q.type === 'mcq' ? (q.options || []).map(opt => normalizeHtmlBreaks(opt) || '') : undefined,
    correctAnswer: q.correctAnswer ? normalizeHtmlBreaks(q.correctAnswer) : undefined,
    subQuestions: q.type === 'group-tf' ? (q.subQuestions || []).map((sq) => ({
        id: sq.id,
        text: normalizeHtmlBreaks(sq.text) || '',
        level: sq.level || undefined,
        correctAnswer: sq.correctAnswer
    })) : undefined,
    solution: q.solution ? normalizeHtmlBreaks(q.solution) : undefined,
    points: normalizePoints(q.points, q.type),
    imageUrl: q.imageUrl || undefined,
    chapterId: q.chapterId || undefined,
    chapterName: q.chapterName || (quiz.category && quiz.category !== 'KTGK' && quiz.category !== 'KTTX' ? quiz.category : undefined) || undefined
});

/**
 * Tải file JSON xuống máy người dùng
 */
export const downloadJsonFile = (data: any, filename: string) => {
    const jsonStr = JSON.stringify(data, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    
    // Khử ký tự không hợp lệ trong tên file
    const safeFilename = filename.replace(/[/\\?%*:|"<>]/g, '_').trim();
    link.href = url;
    link.download = safeFilename.endsWith('.json') ? safeFilename : `${safeFilename}.json`;
    
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
};

/**
 * Xuất 1 đề thi thành file JSON chuẩn định dạng
 */
export const exportQuizToJson = (quiz: Quiz) => {
    const orderedQuestions = sortQuestionsBySection(quiz.questions || []);
    const cleanQuizData = {
        id: quiz.id,
        title: quiz.title,
        grade: quiz.grade,
        type: quiz.type,
        category: quiz.category || '',
        durationMinutes: quiz.durationMinutes || 45,
        orderIndex: quiz.orderIndex || 0,
        isPublished: quiz.isPublished ?? true,
        isMonitored: quiz.isMonitored ?? false,
        isUnlisted: quiz.isUnlisted ?? false,
        targetType: quiz.targetType || 'all',
        assignedClassIds: quiz.assignedClassIds || [],
        startTime: quiz.startTime || '',
        endTime: quiz.endTime || '',
        questionCount: orderedQuestions.length || quiz.questionCount || 0,
        questions: orderedQuestions.map((q, idx) => buildCleanExportQuestion(q, idx, quiz)),
        createdAt: quiz.createdAt || new Date().toISOString()
    };

    const fileName = `${quiz.title || 'de_thi'}_K${quiz.grade || ''}`;
    downloadJsonFile(cleanQuizData, fileName);
};

/**
 * Xuất hàng loạt đề thi thành 1 gói JSON
 */
export const exportQuizzesBatchToJson = (quizzes: Quiz[], packageTitle: string = 'danh_sach_de_thi') => {
    const cleanPackage = {
        packageTitle,
        exportedAt: new Date().toISOString(),
        totalQuizzes: quizzes.length,
        quizzes: quizzes.map(quiz => {
            const orderedQuestions = sortQuestionsBySection(quiz.questions || []);
            return {
                id: quiz.id,
                title: quiz.title,
                grade: quiz.grade,
                type: quiz.type,
                category: quiz.category || '',
                durationMinutes: quiz.durationMinutes || 45,
                orderIndex: quiz.orderIndex || 0,
                isPublished: quiz.isPublished ?? true,
                isMonitored: quiz.isMonitored ?? false,
                isUnlisted: quiz.isUnlisted ?? false,
                targetType: quiz.targetType || 'all',
                assignedClassIds: quiz.assignedClassIds || [],
                startTime: quiz.startTime || '',
                endTime: quiz.endTime || '',
                questionCount: orderedQuestions.length || quiz.questionCount || 0,
                questions: orderedQuestions.map((q, idx) => buildCleanExportQuestion(q, idx, quiz))
            };
        })
    };

    downloadJsonFile(cleanPackage, packageTitle);
};
