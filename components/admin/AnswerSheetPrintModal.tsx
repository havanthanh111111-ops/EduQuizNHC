import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import * as XLSX from 'xlsx';
import { ClassRoom, PaperExamVariant, Quiz, User } from '../../types';
import {
  BLOCK_COLS_X,
  CANONICAL_H,
  CANONICAL_W,
  EXAM_CODE_X,
  IDENTITY_Y,
  PART1_Y,
  PART2_Y,
  PART3_COLS_X,
  PART3_ROW_CHARS,
  PART3_Y,
  SBD_X,
  TEMPLATE_ANCHORS,
  buildVariantQuizForExport,
  generatePaperVariantsForQuiz,
} from '../../services/omrEngine';
import { generateNativeWordDocx } from '../../services/docxExporter';
import { assignRandomSbdForStudents, updateQuiz } from '../../services/storage';
import { isStudentInClass } from './ClassManager';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
  Printer,
  QrCode,
  Shuffle,
  Trash2,
  Users,
  X,
} from 'lucide-react';

interface AnswerSheetPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  quiz: Quiz;
  classes: ClassRoom[];
  students: User[];
  initialClassId?: string;
  onQuizUpdated: (updated: Quiz) => void;
  onStudentsUpdated?: (updatedStudents: User[]) => void;
}

interface PrintablePageData {
  key: string;
  studentName: string;
  className: string;
  studentCode: string;
  sbd6: string;
  examCode: string;
  qrDataUrl?: string;
}

const extractSbd6Digits = (code?: string): string => {
  if (!code) return '';
  const digits = code.replace(/\D/g, '');
  if (!digits) return '';
  return digits.slice(-6).padStart(6, '0');
};

export default function AnswerSheetPrintModal({
  isOpen,
  onClose,
  quiz,
  classes,
  students,
  initialClassId,
  onQuizUpdated,
  onStudentsUpdated,
}: AnswerSheetPrintModalProps) {
  const [activeTab, setActiveTab] = useState<'print' | 'variants'>('print');

  // Header fields on printed sheet
  const [schoolName, setSchoolName] = useState('TRƯỜNG THPT NGUYỄN HỮU CẦU');
  const [examTitle, setExamTitle] = useState(quiz.title || 'KIỂM TRA ĐỊNH KỲ');
  const [subjectName, setSubjectName] = useState('VẬT LÝ');
  const [examDate, setExamDate] = useState(() => new Date().toLocaleDateString('vi-VN'));
  const [inkMode, setInkMode] = useState<'red' | 'mono'>('red');

  // Compute student count per class using standard isStudentInClass matcher (supports both classId & className)
  const classListWithCounts = useMemo(() => {
    const validStudents = students.filter(s => s.role === 'student');
    return classes.map(c => {
      const members = validStudents
        .filter(s => isStudentInClass(s, c))
        .sort((a, b) => (a.studentCode || a.fullName).localeCompare(b.studentCode || b.fullName));
      return { classRoom: c, members, count: members.length };
    });
  }, [classes, students]);

  // Print mode: 'blank' | 'class' | 'paste'
  const [printMode, setPrintMode] = useState<'blank' | 'class' | 'paste'>('class');
  const [selectedClassId, setSelectedClassId] = useState<string>('');
  const [excludedStudentIds, setExcludedStudentIds] = useState<Record<string, boolean>>({});
  const [pasteListText, setPasteListText] = useState<string>('');
  const [pasteClassLabel, setPasteClassLabel] = useState<string>('12A1');

  const [blankCopies, setBlankCopies] = useState<number>(1);
  // For blank sheets: default empty ('000') or fixed variant
  const [selectedBlankExamCode, setSelectedBlankExamCode] = useState<string>('000');

  // For class/list sheets: default LEAVE EXAM CODE BLANK so student bubbles it! (User feedback #2)
  const [classExamCodeMode, setClassExamCodeMode] = useState<'blank' | 'distribute' | 'fixed'>('blank');
  const [fixedClassExamCode, setFixedClassExamCode] = useState<string>(
    quiz.paperVariants?.[0]?.code || '000'
  );
  const [preFillSbdBubbles, setPreFillSbdBubbles] = useState<boolean>(true);

  // QR map cache: `${studentCode}|${examCode}` -> dataUrl
  const [qrMap, setQrMap] = useState<Record<string, string>>({});
  const [isGeneratingPrint, setIsGeneratingPrint] = useState(false);
  const [isAssigningSbd, setIsAssigningSbd] = useState(false);

  // Exam mixer (Mã đề)
  const [variantCountInput, setVariantCountInput] = useState<number>(4);
  const [customCodesInput, setCustomCodesInput] = useState<string>('001, 002, 003, 004');
  const [isSavingVariants, setIsSavingVariants] = useState(false);
  const [exportingCode, setExportingCode] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    setExamTitle(quiz.title || 'KIỂM TRA ĐỊNH KỲ');
    if (quiz.paperVariants && quiz.paperVariants.length > 0) {
      setFixedClassExamCode(quiz.paperVariants[0].code);
    }
  }, [quiz.id, quiz.title, quiz.paperVariants]);

  // Automatically pick initialClassId (if it has students) or the first class that actually has > 0 students!
  useEffect(() => {
    if (classListWithCounts.length === 0) return;

    const currentValid = classListWithCounts.find(
      item => item.classRoom.id === selectedClassId && item.count > 0
    );
    if (currentValid) return;

    if (initialClassId) {
      const initMatch = classListWithCounts.find(item => item.classRoom.id === initialClassId);
      if (initMatch && initMatch.count > 0) {
        setSelectedClassId(initMatch.classRoom.id);
        return;
      }
    }

    const firstWithStudents = classListWithCounts.find(item => item.count > 0);
    if (firstWithStudents) {
      setSelectedClassId(firstWithStudents.classRoom.id);
    } else if (!selectedClassId) {
      setSelectedClassId(classListWithCounts[0].classRoom.id);
    }
  }, [classListWithCounts, initialClassId, selectedClassId]);

  const activeClassEntry = useMemo(
    () => classListWithCounts.find(item => item.classRoom.id === selectedClassId) || null,
    [classListWithCounts, selectedClassId]
  );

  const classStudents = useMemo(() => activeClassEntry?.members || [], [activeClassEntry]);

  const selectedClassStudents = useMemo(
    () => classStudents.filter(st => !excludedStudentIds[st.id]),
    [classStudents, excludedStudentIds]
  );

  // Parse pasted quick roster lines: "HS11A08 \t Nguyễn Văn A" or "HS11A08, Nguyễn Văn A" or just "Nguyễn Văn A"
  const pastedStudents = useMemo(() => {
    return pasteListText
      .split(/\r?\n/)
      .map(line => line.trim())
      .filter(Boolean)
      .map((line, idx) => {
        const parts = line.split(/[\t,|;]+/).map(p => p.trim()).filter(Boolean);
        let code = '';
        let name = '';
        let sbd = '';
        if (parts.length >= 3) {
          code = parts[0];
          name = parts[1];
          sbd = parts[2].replace(/\D/g, '').slice(0, 6);
        } else if (parts.length === 2) {
          code = parts[0];
          name = parts[1];
          if (/^\d{6}$/.test(code)) sbd = code;
        } else {
          const match = line.match(/^([A-Za-z0-9_-]{3,14})\s+(.+)$/);
          if (match && /\d/.test(match[1])) {
            code = match[1];
            name = match[2].trim();
            if (/^\d{6}$/.test(code)) sbd = code;
          } else {
            code = String(idx + 1).padStart(4, '0');
            name = line;
          }
        }
        return {
          id: `paste_${idx}_${code}`,
          studentCode: code,
          sbd: sbd || extractSbd6Digits(code),
          fullName: name,
          className: pasteClassLabel.trim(),
        };
      });
  }, [pasteListText, pasteClassLabel]);

  const variants = useMemo(() => quiz.paperVariants || [], [quiz.paperVariants]);

  const resolveClassRowExamCode = (idx: number): string => {
    if (classExamCodeMode === 'blank') return '';
    if (classExamCodeMode === 'distribute' && variants.length > 0) {
      return variants[idx % variants.length].code;
    }
    if (classExamCodeMode === 'fixed' && fixedClassExamCode !== '000') {
      return fixedClassExamCode;
    }
    return '';
  };

  // Build list of pages to preview/print
  const pagesData: PrintablePageData[] = useMemo(() => {
    if (printMode === 'blank') {
      const code = selectedBlankExamCode === '000' ? '' : selectedBlankExamCode;
      return Array.from({ length: Math.max(1, Math.min(40, blankCopies)) }).map((_, i) => ({
        key: `blank_${i}_${code}`,
        studentName: '',
        className: '',
        studentCode: '',
        sbd6: '',
        examCode: code,
        qrDataUrl: code ? qrMap[`BLANK|${code}`] : undefined,
      }));
    }

    const roster =
      printMode === 'class'
        ? selectedClassStudents.map(st => ({
            id: st.id,
            fullName: st.fullName,
            className: st.className || activeClassEntry?.classRoom.name || '',
            studentCode: (st.studentCode || st.username || st.id).trim(),
            sbd: (st.sbd || '').trim(),
          }))
        : pastedStudents;

    return roster.map((st, idx) => {
      const assignedCode = resolveClassRowExamCode(idx);
      const qrKey = `${st.studentCode}|${assignedCode}`;
      const resolvedSbd = st.sbd ? st.sbd.slice(-6).padStart(6, '0') : extractSbd6Digits(st.studentCode);
      return {
        key: `${st.id}_${assignedCode}`,
        studentName: st.fullName,
        className: st.className,
        studentCode: st.studentCode,
        sbd6: resolvedSbd,
        examCode: assignedCode,
        qrDataUrl: qrMap[qrKey],
      };
    });
  }, [
    printMode,
    blankCopies,
    selectedBlankExamCode,
    selectedClassStudents,
    pastedStudents,
    activeClassEntry,
    classExamCodeMode,
    fixedClassExamCode,
    variants,
    qrMap,
  ]);

  // Generate QR codes asynchronously for pages
  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;

    const needed: { key: string; payload: string }[] = [];
    if (printMode === 'blank' && selectedBlankExamCode && selectedBlankExamCode !== '000') {
      const k = `BLANK|${selectedBlankExamCode}`;
      if (!qrMap[k]) needed.push({ key: k, payload: `EQ||${selectedBlankExamCode}` });
    } else if (printMode === 'class' || printMode === 'paste') {
      const roster =
        printMode === 'class'
          ? selectedClassStudents.map(st => ({
              studentCode: (st.studentCode || st.username || st.id).trim(),
            }))
          : pastedStudents;

      roster.forEach((st, idx) => {
        const assignedCode = resolveClassRowExamCode(idx);
        const k = `${st.studentCode}|${assignedCode}`;
        const payload = assignedCode ? `EQ|${st.studentCode}|${assignedCode}` : `EQ|${st.studentCode}`;
        if (!qrMap[k]) {
          needed.push({ key: k, payload });
        }
      });
    }

    if (needed.length === 0) return;

    (async () => {
      const updates: Record<string, string> = {};
      for (const item of needed) {
        try {
          updates[item.key] = await QRCode.toDataURL(item.payload, {
            width: 170,
            margin: 1,
            errorCorrectionLevel: 'M',
          });
        } catch {
          // ignore
        }
      }
      if (!cancelled && Object.keys(updates).length > 0) {
        setQrMap(prev => ({ ...prev, ...updates }));
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    printMode,
    selectedBlankExamCode,
    selectedClassStudents,
    pastedStudents,
    classExamCodeMode,
    fixedClassExamCode,
    variants,
    qrMap,
  ]);

  if (!isOpen) return null;

  const handleVariantCountChange = (n: number) => {
    const safe = Math.max(1, Math.min(12, n));
    setVariantCountInput(safe);
    setCustomCodesInput(
      Array.from({ length: safe })
        .map((_, i) => String(i + 1).padStart(3, '0'))
        .join(', ')
    );
  };

  const handleCreateAndSaveVariants = async () => {
    const codes = customCodesInput
      .split(/[,;\s]+/)
      .map(s => s.trim())
      .filter(Boolean);
    if (codes.length === 0) {
      setFeedback({ type: 'error', text: 'Vui lòng nhập ít nhất 1 mã đề (ví dụ: 001, 002).' });
      return;
    }

    setIsSavingVariants(true);
    setFeedback(null);
    try {
      const updatedVariants = generatePaperVariantsForQuiz(quiz, codes);
      const updatedQuiz: Quiz = { ...quiz, paperVariants: updatedVariants };
      await updateQuiz(updatedQuiz);
      onQuizUpdated(updatedQuiz);
      setFixedClassExamCode(updatedVariants[0]?.code || '000');
      setFeedback({
        type: 'success',
        text: `Đã tạo và lưu ${codes.length} mã đề trộn vào ngân hàng đề thi.`,
      });
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Lỗi khi lưu mã đề trộn.' });
    } finally {
      setIsSavingVariants(false);
    }
  };

  const handleDeleteVariant = async (code: string) => {
    setIsSavingVariants(true);
    try {
      const next = (quiz.paperVariants || []).filter(v => v.code !== code);
      const updatedQuiz: Quiz = { ...quiz, paperVariants: next };
      await updateQuiz(updatedQuiz);
      onQuizUpdated(updatedQuiz);
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Không thể xóa mã đề.' });
    } finally {
      setIsSavingVariants(false);
    }
  };

  const handleDownloadVariantWord = async (variant: PaperExamVariant) => {
    setExportingCode(variant.code);
    try {
      const variantQuiz = buildVariantQuizForExport(quiz, variant);
      const blob = await generateNativeWordDocx(variantQuiz, true, 'single');
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeTitle = (quiz.title || 'DeThi').replace(/[^\w\s-]/g, '').replace(/\s+/g, '_');
      a.download = `${safeTitle}_MaDe_${variant.code}.docx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setFeedback({ type: 'error', text: 'Lỗi xuất file Word: ' + (err?.message || '') });
    } finally {
      setExportingCode(null);
    }
  };

  const handleExportAnswerKeyExcel = () => {
    if (variants.length === 0) return;
    const wb = XLSX.utils.book_new();
    const qMap = new Map(quiz.questions.map(q => [q.id, q]));

    variants.forEach(v => {
      const rows: any[][] = [['Phần', 'Câu', 'Đáp án đúng', 'Điểm']];
      const ordered = v.questionOrder.map(id => qMap.get(id)).filter(Boolean);
      const mcq = ordered.filter(q => q!.type === 'mcq');
      const tf = ordered.filter(q => q!.type === 'group-tf');
      const short = ordered.filter(q => q!.type === 'short');

      mcq.forEach((q, idx) => {
        const perm = v.mcqOptionOrders[q!.id];
        const opts = perm && q!.options ? perm.map(i => q!.options![i]) : q!.options || [];
        const corr = (q!.correctAnswer || '').trim();
        const foundIdx = opts.findIndex(
          o => o.trim() === corr || o.replace(/^[A-D][.)/:]\s*/, '').trim() === corr
        );
        rows.push([
          'Phần I',
          `Câu ${idx + 1}`,
          foundIdx >= 0 ? String.fromCharCode(65 + foundIdx) : corr,
          q!.points || 0.25,
        ]);
      });

      tf.forEach((q, idx) => {
        const ans = (q!.subQuestions || [])
          .map((sq, i) => `${String.fromCharCode(97 + i)}:${sq.correctAnswer === 'True' ? 'Đ' : 'S'}`)
          .join(' | ');
        rows.push(['Phần II', `Câu ${idx + 1}`, ans, q!.points || 1]);
      });

      short.forEach((q, idx) => {
        rows.push(['Phần III', `Câu ${idx + 1}`, q!.correctAnswer || '', q!.points || 0.5]);
      });

      const ws = XLSX.utils.aoa_to_sheet(rows);
      ws['!cols'] = [{ wch: 12 }, { wch: 10 }, { wch: 28 }, { wch: 10 }];
      XLSX.utils.book_append_sheet(wb, ws, `MaDe_${v.code}`);
    });

    const wbout = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
    const blob = new Blob([wbout], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Bang_Dap_An_Ma_De_${(quiz.title || 'DeThi').replace(/\s+/g, '_')}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Render pure SVG string for A4 printing (guarantees exact coordinates matching omrEngine.ts)
  const buildSheetSvgMarkup = (page: PrintablePageData): string => {
    const strokeMain = inkMode === 'red' ? '#be123c' : '#1e293b';
    const strokeSoft = inkMode === 'red' ? '#fb7185' : '#94a3b8';
    const fillTint = inkMode === 'red' ? '#fff1f2' : '#f8fafc';
    const textInk = inkMode === 'red' ? '#9f1239' : '#0f172a';
    const bubbleFillDark = '#0f172a';

    const anchors = TEMPLATE_ANCHORS.eduquiz_2025;
    const escapeXml = (str: string) =>
      String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');

    const parts: string[] = [];
    parts.push(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANONICAL_W} ${CANONICAL_H}" width="100%" height="100%" style="display:block;font-family:Arial,Helvetica,sans-serif;background:#ffffff;">`
    );

    // Outer light border
    parts.push(
      `<rect x="16" y="16" width="${CANONICAL_W - 32}" height="${CANONICAL_H - 32}" fill="none" stroke="${strokeSoft}" stroke-width="1" />`
    );

    // 4 Corner Alignment Squares (Exact centers matching TEMPLATE_ANCHORS.eduquiz_2025)
    anchors.forEach(pt => {
      const cx = pt.x * CANONICAL_W;
      const cy = pt.y * CANONICAL_H;
      const size = 28;
      parts.push(
        `<rect x="${(cx - size / 2).toFixed(1)}" y="${(cy - size / 2).toFixed(
          1
        )}" width="${size}" height="${size}" fill="#000000" />`
      );
    });

    // Header Banner (Top Left + Center, x = 78..976)
    parts.push(
      `<rect x="78" y="68" width="900" height="108" rx="8" fill="${fillTint}" stroke="${strokeMain}" stroke-width="2" />`
    );
    parts.push(
      `<text x="528" y="96" text-anchor="middle" font-size="16" font-weight="700" fill="${textInk}">${escapeXml(
        schoolName.toUpperCase()
      )}</text>`
    );
    parts.push(
      `<text x="528" y="128" text-anchor="middle" font-size="22" font-weight="800" fill="#0f172a">PHIẾU TRẢ LỜI TRẮC NGHIỆM CHUẨN 2025</text>`
    );
    parts.push(
      `<text x="528" y="156" text-anchor="middle" font-size="14" font-weight="600" fill="${textInk}">${escapeXml(
        examTitle.toUpperCase()
      )} • MÔN: ${escapeXml(subjectName.toUpperCase())}</text>`
    );

    // Student Info Box (x = 78..770, y = 192..588)
    parts.push(
      `<rect x="78" y="192" width="692" height="396" rx="8" fill="#ffffff" stroke="${strokeMain}" stroke-width="1.6" />`
    );
    const infoRows = [
      { label: '1. Kỳ thi / Đề:', val: examTitle },
      { label: '2. Môn thi:', val: subjectName },
      { label: '3. Ngày thi:', val: examDate },
      { label: '4. Họ và tên:', val: page.studentName },
      { label: '5. Lớp / Phòng:', val: page.className },
      {
        label: '6. Mã HS / SBD:',
        val: page.studentCode
          ? page.sbd6 && page.sbd6 !== page.studentCode
            ? `${page.studentCode}   •   SBD: ${page.sbd6}`
            : page.studentCode
          : page.sbd6,
      },
    ];
    infoRows.forEach((row, idx) => {
      const y = 232 + idx * 46;
      parts.push(
        `<text x="98" y="${y}" font-size="15" font-weight="700" fill="${textInk}">${escapeXml(row.label)}</text>`
      );
      if (row.val) {
        parts.push(
          `<text x="235" y="${y}" font-size="16" font-weight="700" fill="#0f172a">${escapeXml(row.val)}</text>`
        );
      }
      parts.push(
        `<line x1="230" y1="${y + 8}" x2="748" y2="${y + 8}" stroke="${strokeSoft}" stroke-width="1" stroke-dasharray="3,3" />`
      );
    });

    // Signatures inside info box
    parts.push(
      `<rect x="98" y="492" width="310" height="80" rx="6" fill="none" stroke="${strokeSoft}" stroke-width="1" />`
    );
    parts.push(
      `<text x="253" y="514" text-anchor="middle" font-size="13" font-weight="700" fill="${textInk}">Chữ ký thí sinh</text>`
    );
    parts.push(
      `<rect x="438" y="492" width="310" height="80" rx="6" fill="none" stroke="${strokeSoft}" stroke-width="1" />`
    );
    parts.push(
      `<text x="593" y="514" text-anchor="middle" font-size="13" font-weight="700" fill="${textInk}">Chữ ký cán bộ coi thi</text>`
    );

    // QR Code & Instructions Box (x = 786..978, y = 192..588)
    parts.push(
      `<rect x="786" y="192" width="192" height="396" rx="8" fill="#ffffff" stroke="${strokeMain}" stroke-width="1.6" />`
    );
    parts.push(
      `<text x="882" y="218" text-anchor="middle" font-size="13" font-weight="800" fill="${textInk}">MÃ QR CHẤM BÀI</text>`
    );
    if (page.qrDataUrl) {
      parts.push(`<image href="${page.qrDataUrl}" x="810" y="232" width="144" height="144" />`);
      parts.push(
        `<text x="882" y="394" text-anchor="middle" font-size="13" font-weight="800" fill="#0f172a">${escapeXml(
          page.sbd6 ? `SBD: ${page.sbd6}` : page.studentCode || 'PHIẾU MÃ ĐỀ'
        )}</text>`
      );
      if (page.examCode) {
        parts.push(
          `<text x="882" y="414" text-anchor="middle" font-size="12" font-weight="700" fill="${textInk}">Mã đề: ${escapeXml(
            page.examCode
          )}</text>`
        );
      } else {
        parts.push(
          `<text x="882" y="414" text-anchor="middle" font-size="11" font-weight="600" fill="${textInk}">(HS tự tô mục 8. Mã đề)</text>`
        );
      }
    } else {
      parts.push(
        `<rect x="818" y="238" width="128" height="128" rx="6" fill="${fillTint}" stroke="${strokeSoft}" stroke-dasharray="4,4" />`
      );
      parts.push(
        `<text x="882" y="306" text-anchor="middle" font-size="11" font-weight="600" fill="${textInk}">In theo lớp</text>`
      );
      parts.push(
        `<text x="882" y="324" text-anchor="middle" font-size="11" font-weight="600" fill="${textInk}">để tạo QR</text>`
      );
    }
    parts.push(
      `<text x="800" y="452" font-size="11" font-weight="700" fill="${textInk}">LƯU Ý TÔ PHIẾU:</text>`
    );
    parts.push(
      `<text x="800" y="472" font-size="10.5" fill="#334155">- Tô kín, đậm toàn bộ ô tròn.</text>`
    );
    parts.push(
      `<text x="800" y="490" font-size="10.5" fill="#334155">- Tô đúng 3 số ở mục 8. Mã đề.</text>`
    );
    parts.push(
      `<text x="800" y="508" font-size="10.5" fill="#334155">- Tẩy thật sạch nếu sửa đáp án.</text>`
    );
    parts.push(
      `<text x="800" y="528" font-size="10.5" fill="#334155">- Không làm rách hoặc che mờ</text>`
    );
    parts.push(
      `<text x="800" y="544" font-size="10.5" fill="#334155">  4 ô vuông đen ở 4 góc.</text>`
    );

    // 7. Số báo danh (SBD_X x IDENTITY_Y)
    const sbdLeft = SBD_X[0] * CANONICAL_W - 22;
    const sbdRight = SBD_X[SBD_X.length - 1] * CANONICAL_W + 18;
    parts.push(
      `<rect x="${sbdLeft.toFixed(1)}" y="110" width="${(sbdRight - sbdLeft).toFixed(
        1
      )}" height="480" rx="6" fill="none" stroke="${strokeMain}" stroke-width="1.6" />`
    );
    parts.push(
      `<text x="${((sbdLeft + sbdRight) / 2).toFixed(1)}" y="132" text-anchor="middle" font-size="13" font-weight="800" fill="${textInk}">7. SỐ BÁO DANH</text>`
    );

    SBD_X.forEach((nx, colIdx) => {
      const cx = nx * CANONICAL_W;
      const boxW = 24;
      const preDigit = preFillSbdBubbles && page.sbd6 ? page.sbd6[colIdx] : '';
      parts.push(
        `<rect x="${(cx - boxW / 2).toFixed(
          1
        )}" y="148" width="${boxW}" height="32" fill="#ffffff" stroke="${strokeMain}" stroke-width="1.2" />`
      );
      if (preDigit) {
        parts.push(
          `<text x="${cx.toFixed(1)}" y="170" text-anchor="middle" font-size="16" font-weight="800" fill="#0f172a">${preDigit}</text>`
        );
      }

      IDENTITY_Y.forEach((ny, rowIdx) => {
        const cy = ny * CANONICAL_H;
        const isFilled = preDigit === String(rowIdx);
        parts.push(
          `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10.2" fill="${
            isFilled ? bubbleFillDark : '#ffffff'
          }" stroke="${strokeMain}" stroke-width="1.3" />`
        );
        parts.push(
          `<text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(
            1
          )}" text-anchor="middle" font-size="11" font-weight="700" fill="${
            isFilled ? '#ffffff' : textInk
          }">${rowIdx}</text>`
        );
      });
    });

    // 8. Mã đề thi (EXAM_CODE_X x IDENTITY_Y) — Only pre-filled if page.examCode is explicitly specified!
    const codeLeft = EXAM_CODE_X[0] * CANONICAL_W - 22;
    const codeRight = EXAM_CODE_X[EXAM_CODE_X.length - 1] * CANONICAL_W + 18;
    parts.push(
      `<rect x="${codeLeft.toFixed(1)}" y="110" width="${(codeRight - codeLeft).toFixed(
        1
      )}" height="480" rx="6" fill="none" stroke="${strokeMain}" stroke-width="1.6" />`
    );
    parts.push(
      `<text x="${((codeLeft + codeRight) / 2).toFixed(1)}" y="132" text-anchor="middle" font-size="13" font-weight="800" fill="${textInk}">8. MÃ ĐỀ</text>`
    );

    EXAM_CODE_X.forEach((nx, colIdx) => {
      const cx = nx * CANONICAL_W;
      const boxW = 24;
      const preDigit = page.examCode ? page.examCode[colIdx] : '';
      parts.push(
        `<rect x="${(cx - boxW / 2).toFixed(
          1
        )}" y="148" width="${boxW}" height="32" fill="#ffffff" stroke="${strokeMain}" stroke-width="1.2" />`
      );
      if (preDigit) {
        parts.push(
          `<text x="${cx.toFixed(1)}" y="170" text-anchor="middle" font-size="16" font-weight="800" fill="#0f172a">${preDigit}</text>`
        );
      }

      IDENTITY_Y.forEach((ny, rowIdx) => {
        const cy = ny * CANONICAL_H;
        const isFilled = preDigit === String(rowIdx);
        parts.push(
          `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="10.2" fill="${
            isFilled ? bubbleFillDark : '#ffffff'
          }" stroke="${strokeMain}" stroke-width="1.3" />`
        );
        parts.push(
          `<text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(
            1
          )}" text-anchor="middle" font-size="11" font-weight="700" fill="${
            isFilled ? '#ffffff' : textInk
          }">${rowIdx}</text>`
        );
      });
    });

    // PHẦN I: 40 câu MCQ
    parts.push(
      `<rect x="78" y="622" width="1244" height="32" rx="4" fill="${fillTint}" stroke="${strokeMain}" stroke-width="1.4" />`
    );
    parts.push(
      `<text x="94" y="643" font-size="15" font-weight="800" fill="${textInk}">PHẦN I. Câu trắc nghiệm nhiều phương án lựa chọn (Thí sinh trả lời từ câu 1 đến câu 40)</text>`
    );

    const optLabels = ['A', 'B', 'C', 'D'];
    BLOCK_COLS_X.forEach((cols, bIdx) => {
      const boxX = cols[0] * CANONICAL_W - 58;
      const boxW = (cols[3] - cols[0]) * CANONICAL_W + 84;
      parts.push(
        `<rect x="${boxX.toFixed(1)}" y="664" width="${boxW.toFixed(
          1
        )}" height="378" rx="6" fill="none" stroke="${strokeMain}" stroke-width="1.4" />`
      );
      cols.forEach((nx, oi) => {
        parts.push(
          `<text x="${(nx * CANONICAL_W).toFixed(
            1
          )}" y="688" text-anchor="middle" font-size="14" font-weight="800" fill="${textInk}">${
            optLabels[oi]
          }</text>`
        );
      });

      PART1_Y.forEach((ny, rIdx) => {
        const qNum = bIdx * 10 + rIdx + 1;
        const cy = ny * CANONICAL_H;
        parts.push(
          `<text x="${(cols[0] * CANONICAL_W - 34).toFixed(1)}" y="${(cy + 5).toFixed(
            1
          )}" text-anchor="end" font-size="14" font-weight="800" fill="${textInk}">${qNum}</text>`
        );
        cols.forEach((nx, oi) => {
          const cx = nx * CANONICAL_W;
          parts.push(
            `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(
              1
            )}" r="10.5" fill="#ffffff" stroke="${strokeMain}" stroke-width="1.35" />`
          );
          parts.push(
            `<text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(
              1
            )}" text-anchor="middle" font-size="11" font-weight="700" fill="${textInk}">${
              optLabels[oi]
            }</text>`
          );
        });
      });
    });

    // PHẦN II: 8 câu Đúng/Sai
    parts.push(
      `<rect x="78" y="1062" width="1244" height="32" rx="4" fill="${fillTint}" stroke="${strokeMain}" stroke-width="1.4" />`
    );
    parts.push(
      `<text x="94" y="1083" font-size="15" font-weight="800" fill="${textInk}">PHẦN II. Câu trắc nghiệm đúng sai (Thí sinh trả lời từ câu 1 đến câu 8, mỗi ý chọn Đúng hoặc Sai)</text>`
    );

    const subLabels = ['a)', 'b)', 'c)', 'd)'];
    BLOCK_COLS_X.forEach((cols, bIdx) => {
      const boxX = cols[0] * CANONICAL_W - 58;
      const boxW = (cols[3] - cols[0]) * CANONICAL_W + 84;
      parts.push(
        `<rect x="${boxX.toFixed(1)}" y="1104" width="${boxW.toFixed(
          1
        )}" height="210" rx="6" fill="none" stroke="${strokeMain}" stroke-width="1.4" />`
      );
      const midX = ((cols[1] + cols[2]) / 2) * CANONICAL_W;
      parts.push(
        `<line x1="${midX.toFixed(1)}" y1="1104" x2="${midX.toFixed(
          1
        )}" y2="1314" stroke="${strokeSoft}" stroke-width="1" />`
      );

      for (let pair = 0; pair < 2; pair++) {
        const qNum = bIdx * 2 + pair + 1;
        const cTrueX = cols[pair * 2] * CANONICAL_W;
        const cFalseX = cols[pair * 2 + 1] * CANONICAL_W;
        parts.push(
          `<text x="${((cTrueX + cFalseX) / 2).toFixed(
            1
          )}" y="1128" text-anchor="middle" font-size="14" font-weight="800" fill="${textInk}">Câu ${qNum}</text>`
        );
        parts.push(
          `<text x="${cTrueX.toFixed(1)}" y="1158" text-anchor="middle" font-size="12" font-weight="700" fill="${textInk}">Đúng</text>`
        );
        parts.push(
          `<text x="${cFalseX.toFixed(1)}" y="1158" text-anchor="middle" font-size="12" font-weight="700" fill="${textInk}">Sai</text>`
        );
      }

      PART2_Y.forEach((ny, sIdx) => {
        const cy = ny * CANONICAL_H;
        parts.push(
          `<text x="${(cols[0] * CANONICAL_W - 34).toFixed(1)}" y="${(cy + 5).toFixed(
            1
          )}" text-anchor="end" font-size="14" font-weight="800" fill="${textInk}">${subLabels[sIdx]}</text>`
        );
        cols.forEach((nx, ci) => {
          const cx = nx * CANONICAL_W;
          const lbl = ci % 2 === 0 ? 'Đ' : 'S';
          parts.push(
            `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(
              1
            )}" r="10.5" fill="#ffffff" stroke="${strokeMain}" stroke-width="1.35" />`
          );
          parts.push(
            `<text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(
              1
            )}" text-anchor="middle" font-size="11" font-weight="700" fill="${textInk}">${lbl}</text>`
          );
        });
      });
    });

    // PHẦN III: 6 câu Trả lời ngắn
    parts.push(
      `<rect x="78" y="1334" width="1244" height="32" rx="4" fill="${fillTint}" stroke="${strokeMain}" stroke-width="1.4" />`
    );
    parts.push(
      `<text x="94" y="1355" font-size="15" font-weight="800" fill="${textInk}">PHẦN III. Câu trắc nghiệm trả lời ngắn (Thí sinh tô từ trái sang phải, kể cả dấu '-' hoặc dấu ',')</text>`
    );

    PART3_COLS_X.forEach((cols, qIdx) => {
      const boxX = cols[0] * CANONICAL_W - 26;
      const boxW = (cols[3] - cols[0]) * CANONICAL_W + 52;
      parts.push(
        `<rect x="${boxX.toFixed(1)}" y="1376" width="${boxW.toFixed(
          1
        )}" height="492" rx="6" fill="none" stroke="${strokeMain}" stroke-width="1.4" />`
      );
      parts.push(
        `<text x="${(boxX + boxW / 2).toFixed(
          1
        )}" y="1398" text-anchor="middle" font-size="14" font-weight="800" fill="${textInk}">Câu ${qIdx + 1}</text>`
      );

      cols.forEach(nx => {
        const cx = nx * CANONICAL_W;
        parts.push(
          `<rect x="${(cx - 13).toFixed(
            1
          )}" y="1410" width="26" height="34" fill="#ffffff" stroke="${strokeMain}" stroke-width="1.2" />`
        );
      });

      PART3_Y.forEach((ny, rIdx) => {
        const cy = ny * CANONICAL_H;
        const ch = PART3_ROW_CHARS[rIdx];
        cols.forEach((nx, cIdx) => {
          if (rIdx === 0 && cIdx !== 0) return;
          if (rIdx === 1 && (cIdx === 0 || cIdx === 3)) return;
          const cx = nx * CANONICAL_W;
          parts.push(
            `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(
              1
            )}" r="10.2" fill="#ffffff" stroke="${strokeMain}" stroke-width="1.3" />`
          );
          parts.push(
            `<text x="${cx.toFixed(1)}" y="${(cy + 4).toFixed(
              1
            )}" text-anchor="middle" font-size="11" font-weight="700" fill="${textInk}">${ch}</text>`
          );
        });
      });
    });

    parts.push('</svg>');
    return parts.join('');
  };

  const buildPrintableDocumentHtml = (): string => {
    const pagesHtml = pagesData
      .map(
        (page, idx) =>
          `<div class="a4-sheet ${idx < pagesData.length - 1 ? 'page-break' : ''}">${buildSheetSvgMarkup(page)}</div>`
      )
      .join('\n');

    return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="utf-8" />
<title>Phiếu TLL TN 2025 - ${examTitle}</title>
<style>
  @page { size: A4 portrait; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #ffffff; }
  .a4-sheet {
    width: 210mm;
    height: 297mm;
    margin: 0 auto;
    overflow: hidden;
    page-break-inside: avoid;
  }
  .page-break { page-break-after: always; }
</style>
</head>
<body>
${pagesHtml}
</body>
</html>`;
  };

  const handlePrintViaIframe = () => {
    if (pagesData.length === 0) return;
    setIsGeneratingPrint(true);
    try {
      const html = buildPrintableDocumentHtml();
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);

      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (!doc) throw new Error('Không khởi tạo được khung in.');
      doc.open();
      doc.write(html);
      doc.close();

      setTimeout(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } finally {
          setTimeout(() => {
            if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
            setIsGeneratingPrint(false);
          }, 1500);
        }
      }, 350);
    } catch (err: any) {
      setIsGeneratingPrint(false);
      setFeedback({ type: 'error', text: err?.message || 'Lỗi khi chuẩn bị trang in.' });
    }
  };

  const handleDownloadPrintableHtml = () => {
    if (pagesData.length === 0) return;
    const html = buildPrintableDocumentHtml();
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeTitle = (quiz.title || 'Phieu_2025').replace(/[^\w\s-]/g, '').replace(/\s+/g, '_');
    a.download = `Phieu_To_2025_${safeTitle}.html`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const previewPage = pagesData[0] || {
    key: 'sample',
    studentName: '',
    className: '',
    studentCode: '',
    sbd6: '',
    examCode: '',
  };

  return (
    <div className="fixed inset-0 z-[2100] bg-slate-900/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-6xl max-h-[94vh] flex flex-col overflow-hidden shadow-xl">
        {/* Header with primary Print/Download buttons always accessible */}
        <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 bg-white">
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 truncate">
              In Phiếu Tô Chuẩn 2025 & Trộn Mã Đề — {quiz.title}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Điền sẵn tên, mã số HS & mã QR chấm bài; giữ trống mục Mã đề để học sinh tự tô theo đề phát.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {activeTab === 'print' && (
              <>
                <button
                  onClick={handlePrintViaIframe}
                  disabled={isGeneratingPrint || pagesData.length === 0}
                  className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-45"
                >
                  {isGeneratingPrint ? <Loader2 size={14} className="animate-spin" /> : <Printer size={14} />}
                  In ngay ({pagesData.length} trang)
                </button>
                <button
                  onClick={handleDownloadPrintableHtml}
                  disabled={pagesData.length === 0}
                  className="px-3.5 py-2 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-45"
                >
                  <Download size={14} />
                  Tải A4 (.html)
                </button>
              </>
            )}
            <button
              onClick={onClose}
              className="p-2 rounded-lg border border-slate-200 text-slate-500 hover:text-slate-900 hover:bg-slate-50 shrink-0 cursor-pointer"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Sub-navigation */}
        <div className="px-6 py-2.5 border-b border-slate-200 bg-slate-50 flex items-center gap-2">
          <button
            onClick={() => setActiveTab('print')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 whitespace-nowrap cursor-pointer ${
              activeTab === 'print'
                ? 'bg-slate-900 text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Printer size={14} />
            In Phiếu Tô A4
          </button>
          <button
            onClick={() => setActiveTab('variants')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 whitespace-nowrap cursor-pointer ${
              activeTab === 'variants'
                ? 'bg-slate-900 text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Shuffle size={14} />
            Trộn Mã Đề ({variants.length})
          </button>
        </div>

        {feedback && (
          <div
            className={`mx-6 mt-4 px-4 py-2.5 rounded-xl border text-xs font-medium flex items-center justify-between ${
              feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-800'
            }`}
          >
            <span>{feedback.text}</span>
            <button onClick={() => setFeedback(null)} className="ml-3 text-current opacity-70 hover:opacity-100">
              <X size={14} />
            </button>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {activeTab === 'print' ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              {/* Left Settings */}
              <div className="lg:col-span-5 space-y-4">
                <div className="border border-slate-200 rounded-xl p-4 space-y-3 bg-white">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                    Thông tin tiêu đề phiếu
                  </h3>
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Đơn vị / Trường</label>
                      <input
                        type="text"
                        value={schoolName}
                        onChange={e => setSchoolName(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">Kỳ thi / Tên đề</label>
                      <input
                        type="text"
                        value={examTitle}
                        onChange={e => setExamTitle(e.target.value)}
                        className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                      />
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Môn thi</label>
                        <input
                          type="text"
                          value={subjectName}
                          onChange={e => setSubjectName(e.target.value)}
                          className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Ngày thi</label>
                        <input
                          type="text"
                          value={examDate}
                          onChange={e => setExamDate(e.target.value)}
                          className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Màu phiếu</label>
                        <select
                          value={inkMode}
                          onChange={e => setInkMode(e.target.value as 'red' | 'mono')}
                          className="w-full px-2 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                        >
                          <option value="red">Đỏ chuẩn</option>
                          <option value="mono">Đen trắng</option>
                        </select>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Chế độ phát phiếu */}
                <div className="border border-slate-200 rounded-xl p-4 space-y-3 bg-white">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                    Chế độ in phiếu & Danh sách học sinh
                  </h3>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      onClick={() => setPrintMode('class')}
                      className={`px-2.5 py-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                        printMode === 'class'
                          ? 'bg-blue-50 border-blue-500 text-blue-700'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Users size={13} />
                      Theo lớp
                    </button>
                    <button
                      onClick={() => setPrintMode('paste')}
                      className={`px-2.5 py-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                        printMode === 'paste'
                          ? 'bg-blue-50 border-blue-500 text-blue-700'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <ClipboardList size={13} />
                      Dán DS
                    </button>
                    <button
                      onClick={() => setPrintMode('blank')}
                      className={`px-2.5 py-2 rounded-lg border text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                        printMode === 'blank'
                          ? 'bg-blue-50 border-blue-500 text-blue-700'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <FileText size={13} />
                      Phiếu trắng
                    </button>
                  </div>

                  {printMode === 'blank' ? (
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Số trang A4 in ra</label>
                        <input
                          type="number"
                          min={1}
                          max={40}
                          value={blankCopies}
                          onChange={e => setBlankCopies(Math.max(1, Number(e.target.value) || 1))}
                          className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">Mục 8. Mã đề</label>
                        <select
                          value={selectedBlankExamCode}
                          onChange={e => setSelectedBlankExamCode(e.target.value)}
                          className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white tabular-nums"
                        >
                          <option value="000">Để trống (HS tự tô)</option>
                          {variants.map(v => (
                            <option key={v.code} value={v.code}>
                              Tô sẵn Mã {v.code}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {printMode === 'class' ? (
                        <>
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Chọn lớp ({classListWithCounts.filter(c => c.count > 0).length} lớp có học sinh)
                            </label>
                            <select
                              value={selectedClassId}
                              onChange={e => {
                                setSelectedClassId(e.target.value);
                                setExcludedStudentIds({});
                              }}
                              className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white font-medium"
                            >
                              {classListWithCounts.map(({ classRoom, count }) => (
                                <option key={classRoom.id} value={classRoom.id}>
                                  {classRoom.name} ({classRoom.academicYear}) — {count} HS
                                </option>
                              ))}
                            </select>
                          </div>

                          {classStudents.length === 0 ? (
                            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
                              <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                              <div>
                                Lớp này hiện có <b>0 học sinh</b>. Hãy chọn lớp khác có học sinh ở danh sách trên, hoặc chuyển sang tab <b>Dán DS</b> để dán nhanh danh sách từ Excel.
                              </div>
                            </div>
                          ) : (
                            <div className="border border-slate-200 rounded-xl overflow-hidden">
                              <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-[11px] gap-2">
                                <span className="font-semibold text-slate-700 tabular-nums">
                                  Đã chọn {selectedClassStudents.length}/{classStudents.length} học sinh
                                </span>
                                <div className="flex items-center gap-2">
                                  {classStudents.some(st => !st.sbd) && onStudentsUpdated && (
                                    <button
                                      type="button"
                                      disabled={isAssigningSbd}
                                      onClick={async () => {
                                        setIsAssigningSbd(true);
                                        try {
                                          const targetIds = classStudents.filter(s => !s.sbd).map(s => s.id);
                                          const { updatedCount, updatedUsers } = await assignRandomSbdForStudents(students, {
                                            targetIds,
                                            overwriteExisting: false,
                                          });
                                          onStudentsUpdated(updatedUsers);
                                          setFeedback({
                                            type: 'success',
                                            text: `Đã cấp SBD ngẫu nhiên cho ${updatedCount} học sinh chưa có SBD.`,
                                          });
                                        } catch (err: any) {
                                          setFeedback({
                                            type: 'error',
                                            text: err?.message || 'Không thể cấp SBD.',
                                          });
                                        } finally {
                                          setIsAssigningSbd(false);
                                        }
                                      }}
                                      className="text-emerald-700 hover:underline font-bold cursor-pointer disabled:opacity-50"
                                    >
                                      {isAssigningSbd ? 'Đang cấp SBD...' : 'Cấp SBD còn thiếu'}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setExcludedStudentIds({})}
                                    className="text-blue-600 hover:underline font-semibold cursor-pointer"
                                  >
                                    Chọn hết
                                  </button>
                                  <span className="text-slate-300">|</span>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const next: Record<string, boolean> = {};
                                      classStudents.forEach(s => {
                                        next[s.id] = true;
                                      });
                                      setExcludedStudentIds(next);
                                    }}
                                    className="text-slate-500 hover:underline cursor-pointer"
                                  >
                                    Bỏ chọn
                                  </button>
                                </div>
                              </div>
                              <div className="max-h-36 overflow-y-auto divide-y divide-slate-100">
                                {classStudents.map((st, i) => {
                                  const checked = !excludedStudentIds[st.id];
                                  return (
                                    <label
                                      key={st.id}
                                      className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50 cursor-pointer"
                                    >
                                      <span className="flex items-center gap-2 min-w-0">
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={() =>
                                            setExcludedStudentIds(prev => ({
                                              ...prev,
                                              [st.id]: !prev[st.id],
                                            }))
                                          }
                                          className="rounded border-slate-300"
                                        />
                                        <span className="text-slate-400 w-5 tabular-nums">{i + 1}.</span>
                                        <span className="truncate font-medium text-slate-800">{st.fullName}</span>
                                      </span>
                                      <span className="font-mono text-[11px] text-slate-500 shrink-0 tabular-nums">
                                        {st.sbd ? `SBD ${st.sbd}` : st.studentCode || '—'}
                                      </span>
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="space-y-2">
                          <div className="grid grid-cols-3 gap-2 items-center">
                            <label className="text-[11px] font-semibold text-slate-600">Tên lớp in:</label>
                            <input
                              type="text"
                              value={pasteClassLabel}
                              onChange={e => setPasteClassLabel(e.target.value)}
                              className="col-span-2 px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg"
                              placeholder="VD: 12A1"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                              Dán mỗi dòng 1 học sinh (Mã HS + Họ tên):
                            </label>
                            <textarea
                              rows={4}
                              value={pasteListText}
                              onChange={e => setPasteListText(e.target.value)}
                              placeholder={`HS01A02\tNguyễn Văn An\nHS02A02\tTrần Thị Bình`}
                              className="w-full px-3 py-2 text-xs font-mono border border-slate-200 rounded-lg focus:outline-none focus:border-blue-500"
                            />
                          </div>
                        </div>
                      )}

                      {/* Student ID & Exam code behavior on printed sheet */}
                      <div className="border-t border-slate-200 pt-3 space-y-2.5">
                        <div className="text-xs text-slate-700 bg-blue-50/70 border border-blue-200 rounded-lg px-3 py-2 flex items-center justify-between">
                          <span className="flex items-center gap-1.5 font-medium">
                            <QrCode size={14} className="text-blue-600 shrink-0" />
                            Điền sẵn Tên, Mã HS & QR chấm bài
                          </span>
                          <span className="font-bold text-blue-800 tabular-nums">{pagesData.length} trang</span>
                        </div>

                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Mục 8. Mã đề trên phiếu in lớp
                          </label>
                          <select
                            value={classExamCodeMode}
                            onChange={e =>
                              setClassExamCodeMode(e.target.value as 'blank' | 'distribute' | 'fixed')
                            }
                            className="w-full px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                          >
                            <option value="blank">Để trống để học sinh tự tô Mã đề (Khuyên dùng)</option>
                            {variants.length > 0 && (
                              <option value="distribute">
                                Chia sẵn xen kẽ {variants.length} mã đề đã trộn
                              </option>
                            )}
                            <option value="fixed">Tô sẵn cố định 1 mã đề...</option>
                          </select>
                          {classExamCodeMode === 'fixed' && (
                            <select
                              value={fixedClassExamCode}
                              onChange={e => setFixedClassExamCode(e.target.value)}
                              className="mt-1.5 w-full px-2.5 py-1.5 text-xs border border-slate-200 rounded-lg bg-white tabular-nums"
                            >
                              <option value="000">Chưa chọn mã</option>
                              {variants.map(v => (
                                <option key={v.code} value={v.code}>
                                  Mã đề {v.code}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>

                        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={preFillSbdBubbles}
                            onChange={e => setPreFillSbdBubbles(e.target.checked)}
                            className="rounded border-slate-300"
                          />
                          Tô sẵn ô số trong mục 7. Số báo danh (theo phần số của Mã HS)
                        </label>
                      </div>
                    </div>
                  )}
                </div>

                {/* Action buttons */}
                <div className="flex flex-col sm:flex-row gap-2.5">
                  <button
                    onClick={handlePrintViaIframe}
                    disabled={isGeneratingPrint || pagesData.length === 0}
                    className="flex-1 px-4 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-45 cursor-pointer"
                  >
                    {isGeneratingPrint ? <Loader2 size={15} className="animate-spin" /> : <Printer size={15} />}
                    In ngay ({pagesData.length} trang A4)
                  </button>
                  <button
                    onClick={handleDownloadPrintableHtml}
                    disabled={pagesData.length === 0}
                    className="px-4 py-3 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-45 cursor-pointer whitespace-nowrap"
                  >
                    <Download size={15} />
                    Tải file in A4 (.html)
                  </button>
                </div>
              </div>

              {/* Right Live A4 Preview */}
              <div className="lg:col-span-7 border border-slate-200 rounded-xl bg-slate-100 p-4 flex flex-col items-center">
                <div className="w-full flex flex-wrap items-center justify-between gap-2 mb-3 text-xs text-slate-600">
                  <span className="font-semibold">
                    Xem trước trang {pagesData.length > 0 ? 1 : 0}/{pagesData.length} (Khổ A4 210×297mm)
                  </span>
                  {previewPage.studentName && (
                    <span className="font-mono text-[11px] bg-white px-2.5 py-1 rounded-md border border-slate-200">
                      {previewPage.studentCode} — {previewPage.studentName}
                      {previewPage.examCode ? ` • Mã đề ${previewPage.examCode}` : ' • Mã đề: HS tự tô'}
                    </span>
                  )}
                </div>
                <div
                  className="w-full max-w-[440px] aspect-[1400/1980] bg-white border border-slate-300 shadow-sm overflow-hidden"
                  dangerouslySetInnerHTML={{ __html: buildSheetSvgMarkup(previewPage) }}
                />
              </div>
            </div>
          ) : (
            /* TAB 2: TRỘN MÃ ĐỀ */
            <div className="space-y-5">
              <div className="border border-slate-200 rounded-xl p-4 bg-white space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-end gap-4">
                  <div className="w-full sm:w-40">
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">Số lượng mã đề</label>
                    <input
                      type="number"
                      min={1}
                      max={12}
                      value={variantCountInput}
                      onChange={e => handleVariantCountChange(Number(e.target.value) || 1)}
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg tabular-nums"
                    />
                  </div>
                  <div className="flex-1">
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      Danh sách mã đề (3 chữ số, cách nhau dấu phẩy)
                    </label>
                    <input
                      type="text"
                      value={customCodesInput}
                      onChange={e => setCustomCodesInput(e.target.value)}
                      placeholder="001, 002, 003, 004"
                      className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg font-mono"
                    />
                  </div>
                  <button
                    onClick={handleCreateAndSaveVariants}
                    disabled={isSavingVariants}
                    className="px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold flex items-center gap-2 whitespace-nowrap cursor-pointer disabled:opacity-50"
                  >
                    {isSavingVariants ? <Loader2 size={14} className="animate-spin" /> : <Shuffle size={14} />}
                    Tạo & Lưu Mã Đề Trộn
                  </button>
                </div>
                <p className="text-xs text-slate-500">
                  Hệ thống giữ nguyên cấu trúc 3 phần GDPT 2025, xáo thứ tự câu trong từng phần và xáo phương án A, B, C, D của câu Phần I. Khi chấm bài giấy, đáp án sẽ được quy đổi về đúng ID câu gốc để cộng dồn vào Phân tích CTT.
                </p>
              </div>

              {/* Danh sách mã đề đã lưu */}
              <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
                <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase text-slate-700">
                    Danh sách Mã đề đã lưu ({variants.length})
                  </h4>
                  {variants.length > 0 && (
                    <button
                      onClick={handleExportAnswerKeyExcel}
                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <FileSpreadsheet size={13} />
                      Xuất Bảng Đáp Án (.xlsx)
                    </button>
                  )}
                </div>

                {variants.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    Đề thi này chưa có mã đề trộn. Nếu không trộn mã đề, phiếu chấm mặc định sử dụng thứ tự câu gốc (Mã đề trống / 000).
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {variants.map(v => (
                      <div key={v.code} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          <span className="px-3 py-1 bg-slate-900 text-white rounded-lg text-xs font-mono font-bold tabular-nums">
                            Mã {v.code}
                          </span>
                          <div className="text-xs text-slate-600">
                            <span className="font-semibold text-slate-800">{v.questionOrder.length} câu hỏi</span>
                            <span className="mx-2 text-slate-300">•</span>
                            <span>Tạo lúc {new Date(v.createdAt).toLocaleString('vi-VN')}</span>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => handleDownloadVariantWord(v)}
                            disabled={exportingCode === v.code}
                            className="px-3 py-1.5 bg-blue-50 hover:bg-blue-600 hover:text-white text-blue-700 border border-blue-200 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            {exportingCode === v.code ? (
                              <Loader2 size={13} className="animate-spin" />
                            ) : (
                              <Download size={13} />
                            )}
                            Tải Đề Word (.docx)
                          </button>
                          <button
                            onClick={() => handleDeleteVariant(v.code)}
                            disabled={isSavingVariants}
                            className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg border border-transparent hover:border-red-200 cursor-pointer"
                            title="Xóa mã đề này"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-500">
          <span className="flex items-center gap-1.5">
            <CheckCircle2 size={14} className="text-emerald-600" />
            Hoạt động 100% nội bộ trình duyệt — không cần API Key.
          </span>
          <button
            onClick={onClose}
            className="px-4 py-1.5 bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 rounded-lg font-semibold cursor-pointer"
          >
            Đóng
          </button>
        </div>
      </div>
    </div>
  );
}
