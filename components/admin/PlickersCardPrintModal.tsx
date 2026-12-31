import React, { useEffect, useMemo, useState } from 'react';
import { ClassRoom, User } from '../../types';
import {
  MAX_PLICKERS_CARDS,
  generatePlickersCardSvg,
  getStudentsForPlickersClass,
} from '../../services/plickersEngine';
import { Download, Printer, QrCode, Users, X } from 'lucide-react';

interface PlickersCardPrintModalProps {
  classes: ClassRoom[];
  students: User[];
  initialClassId?: string;
  onClose: () => void;
}

type LayoutPerPage = 1 | 2 | 4;

interface CardPrintEntry {
  cardNumber: number;
  studentName?: string;
  studentCode?: string;
  className?: string;
}

export default function PlickersCardPrintModal({
  classes,
  students,
  initialClassId,
  onClose,
}: PlickersCardPrintModalProps) {
  const [mode, setMode] = useState<'class' | 'blank'>(
    classes.length > 0 ? 'class' : 'blank'
  );
  const [selectedClassId, setSelectedClassId] = useState<string>(
    initialClassId || classes[0]?.id || ''
  );
  const [userManuallyPickedBlank, setUserManuallyPickedBlank] = useState<boolean>(false);
  useEffect(() => {
    if (!selectedClassId && classes.length > 0) {
      setSelectedClassId(initialClassId || classes[0].id);
      if (!userManuallyPickedBlank) setMode('class');
    }
  }, [classes, initialClassId, selectedClassId, userManuallyPickedBlank]);
  const [blankCount, setBlankCount] = useState<number>(40);
  const [layout, setLayout] = useState<LayoutPerPage>(2);
  const [showNamesOnCards, setShowNamesOnCards] = useState<boolean>(true);
  const [isPrinting, setIsPrinting] = useState<boolean>(false);

  const selectedClass = useMemo(
    () => classes.find(c => c.id === selectedClassId) || null,
    [classes, selectedClassId]
  );

  const cardEntries: CardPrintEntry[] = useMemo(() => {
    if (mode === 'class' && selectedClassId) {
      const slots = getStudentsForPlickersClass(students, selectedClassId, classes);
      if (slots.length > 0) {
        return slots.map(slot => ({
          cardNumber: slot.cardNumber,
          studentName: showNamesOnCards ? slot.student.fullName : undefined,
          studentCode: slot.student.studentCode,
          className: showNamesOnCards ? slot.student.className || selectedClass?.name : undefined,
        }));
      }
    }
    const safeCount = Math.max(1, Math.min(MAX_PLICKERS_CARDS, blankCount));
    return Array.from({ length: safeCount }, (_, i) => ({ cardNumber: i + 1 }));
  }, [mode, selectedClassId, students, classes, selectedClass, showNamesOnCards, blankCount]);

  const classStudentCount = useMemo(() => {
    if (!selectedClassId) return 0;
    return getStudentsForPlickersClass(students, selectedClassId, classes).length;
  }, [students, selectedClassId, classes]);

  const buildPrintableHtml = (): string => {
    const pageGroups: CardPrintEntry[][] = [];
    for (let i = 0; i < cardEntries.length; i += layout) {
      pageGroups.push(cardEntries.slice(i, i + layout));
    }

    const svgSize = layout === 1 ? 680 : layout === 2 ? 470 : 340;
    const isLandscape = layout === 2;
    const pageSizeCss = isLandscape ? 'A4 landscape' : 'A4 portrait';
    const gridStyle =
      layout === 1
        ? 'display:flex;align-items:center;justify-content:center;height:100%;'
        : layout === 2
          ? 'display:grid;grid-template-columns:1fr 1fr;gap:8mm;align-items:center;justify-items:center;height:100%;'
          : 'display:grid;grid-template-columns:1fr 1fr;grid-template-rows:1fr 1fr;gap:6mm;align-items:center;justify-items:center;height:100%;';

    const cardWidth = layout === 1 ? '180mm' : layout === 2 ? '132mm' : '91mm';

    const pagesHtml = pageGroups
      .map(group => {
        const cardsHtml = group
          .map(entry => {
            const svg = generatePlickersCardSvg(entry.cardNumber, {
              studentName: entry.studentName,
              studentCode: entry.studentCode,
              className: entry.className,
              sizePx: svgSize,
            });
            return `<div class="card-slot" style="width:${cardWidth};">
              <div class="svg-wrap">${svg}</div>
            </div>`;
          })
          .join('');
        return `<section class="sheet" style="${gridStyle}">${cardsHtml}</section>`;
      })
      .join('\n');

    const titleText =
      mode === 'class' && selectedClass
        ? `Bo The Plickers - Lop ${selectedClass.name}`
        : `Bo The Plickers (${cardEntries.length} the)`;

    return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>${titleText}</title>
  <style>
    @page { size: ${pageSizeCss}; margin: 8mm; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #f1f5f9; font-family: Arial, sans-serif; }
    .toolbar {
      position: sticky; top: 0; z-index: 10; background: #0f172a; color: #fff;
      padding: 10px 18px; display: flex; align-items: center; justify-content: space-between;
      font-size: 13px;
    }
    .toolbar button {
      background: #10b981; color: #fff; border: 0; padding: 8px 16px; border-radius: 8px;
      font-weight: 700; cursor: pointer;
    }
    .sheet {
      background: #fff;
      width: ${isLandscape ? '281mm' : '194mm'};
      height: ${isLandscape ? '194mm' : '281mm'};
      margin: 10mm auto;
      padding: 4mm;
      page-break-after: always;
      break-after: page;
    }
    .sheet:last-child { page-break-after: auto; break-after: auto; }
    .card-slot {
      border: 1px dashed #cbd5e1;
      padding: 2mm;
      border-radius: 2mm;
      background: #fff;
    }
    .svg-wrap svg { width: 100% !important; height: auto !important; display: block; }
    @media print {
      body { background: #fff; }
      .toolbar { display: none !important; }
      .sheet { margin: 0; padding: 0; width: 100%; height: 100%; }
    }
  </style>
</head>
<body>
  <div class="toolbar">
    <span><strong>${titleText}</strong> • ${cardEntries.length} thẻ (${layout} thẻ/trang A4) • In giấy thường, không ép bóng lóa</span>
    <button onclick="window.print()">In ngay (Ctrl+P)</button>
  </div>
  ${pagesHtml}
</body>
</html>`;
  };

  const handlePrint = () => {
    setIsPrinting(true);
    try {
      const html = buildPrintableHtml();
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);

      const doc = iframe.contentDocument || iframe.contentWindow?.document;
      if (!doc) {
        iframe.remove();
        setIsPrinting(false);
        return;
      }
      doc.open();
      doc.write(html);
      doc.close();

      window.setTimeout(() => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } finally {
          window.setTimeout(() => {
            iframe.remove();
            setIsPrinting(false);
          }, 1200);
        }
      }, 250);
    } catch {
      setIsPrinting(false);
    }
  };

  const handleDownloadHtml = () => {
    const html = buildPrintableHtml();
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const slug =
      mode === 'class' && selectedClass
        ? `Lop_${selectedClass.name.replace(/\s+/g, '_')}`
        : `${cardEntries.length}_The`;
    a.href = url;
    a.download = `The_Plickers_${slug}.html`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const previewCards = cardEntries.slice(0, 12);

  return (
    <div className="fixed inset-0 z-[2200] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 bg-slate-900 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center">
              <QrCode size={20} className="text-emerald-300" />
            </div>
            <div>
              <h3 className="text-base font-bold">In bộ thẻ giơ tay (kiểu Plickers Cards)</h3>
              <p className="text-xs text-slate-300">
                Mỗi học sinh giữ 1 thẻ vuông riêng — xoay cạnh <strong>A / B / C / D</strong> lên trên để chọn đáp án
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
            title="Đóng"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 lg:grid-cols-12 gap-5 bg-slate-50">
          {/* Controls */}
          <div className="lg:col-span-4 space-y-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="text-xs font-bold uppercase text-slate-500">1. Danh sách thẻ</div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => {
                    setUserManuallyPickedBlank(false);
                    setMode('class');
                  }}
                  className={`py-2 px-3 rounded-lg text-xs font-bold border transition cursor-pointer ${
                    mode === 'class'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Theo lớp học
                </button>
                <button
                  onClick={() => {
                    setUserManuallyPickedBlank(true);
                    setMode('blank');
                  }}
                  className={`py-2 px-3 rounded-lg text-xs font-bold border transition cursor-pointer ${
                    mode === 'blank'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  Thẻ số dùng chung
                </button>
              </div>

              {mode === 'class' ? (
                <div className="space-y-2.5">
                  <label className="block text-xs font-semibold text-slate-700">Chọn lớp</label>
                  <select
                    value={selectedClassId}
                    onChange={e => setSelectedClassId(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs bg-white text-slate-900"
                  >
                    {classes.length === 0 && <option value="">Chưa có lớp nào</option>}
                    {classes.map(c => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
                    <Users size={13} />
                    <span>
                      {classStudentCount > 0
                        ? `Tìm thấy ${classStudentCount} HS (đánh số #01 → #${String(classStudentCount).padStart(2, '0')} sắp xếp tự nhiên theo MAHS, khớp bảng lớp & Excel)`
                        : 'Lớp này chưa có HS — tạm hiển thị bộ thẻ trống'}
                    </span>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={showNamesOnCards}
                      onChange={e => setShowNamesOnCards(e.target.checked)}
                      className="rounded border-slate-300 text-emerald-600"
                    />
                    <span>In tên học sinh ở mép dưới thẻ</span>
                  </label>
                </div>
              ) : (
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-700">Số lượng thẻ in</label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {[20, 40, 60, 80].map(cnt => (
                      <button
                        key={cnt}
                        onClick={() => setBlankCount(cnt)}
                        className={`py-1.5 rounded-lg text-xs font-bold border cursor-pointer ${
                          blankCount === cnt
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {cnt}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Dùng chung cho nhiều lớp: chỉ cần phát đúng số thứ tự #01, #02... khớp danh sách tên lớp.
                  </p>
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2.5">
              <div className="text-xs font-bold uppercase text-slate-500">2. Kích thước in A4</div>
              {(
                [
                  { v: 2, label: '2 thẻ / trang A4 (khổ A5)', desc: 'Khuyến nghị lớp 30–45 HS, quét rõ 4–6 m' },
                  { v: 1, label: '1 thẻ / trang A4 (siêu lớn)', desc: 'Quét cực xa 6–9 m ở cuối lớp sâu' },
                  { v: 4, label: '4 thẻ / trang A4 (tiết kiệm)', desc: 'Dùng cho nhóm nhỏ / gần camera 1–3 m' },
                ] as const
              ).map(opt => (
                <button
                  key={opt.v}
                  onClick={() => setLayout(opt.v)}
                  className={`w-full text-left p-2.5 rounded-lg border transition cursor-pointer ${
                    layout === opt.v
                      ? 'border-emerald-600 bg-emerald-50 text-emerald-950'
                      : 'border-slate-200 bg-white hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <div className="text-xs font-bold">{opt.label}</div>
                  <div className="text-[11px] text-slate-500">{opt.desc}</div>
                </button>
              ))}
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3.5 text-[11px] text-amber-900 space-y-1">
              <div className="font-bold">Mẹo in &amp; sử dụng rõ nhất:</div>
              <div>• In giấy trắng nhám (không cán màng bóng để tránh lóa đèn lớp).</div>
              <div>• Dặn học sinh cầm mép trắng ngoài, không che viền đen đậm của ô vuông.</div>
              <div>• Chữ cái <strong>A / B / C / D</strong> nằm ở 4 cạnh: xoay đáp án muốn chọn lên <strong>PHÍA TRÊN</strong>.</div>
            </div>
          </div>

          {/* Live Vector Preview */}
          <div className="lg:col-span-8 flex flex-col gap-3">
            <div className="flex items-center justify-between text-xs text-slate-600">
              <span className="font-semibold">
                Xem trước ({cardEntries.length} thẻ • {Math.ceil(cardEntries.length / layout)} trang A4)
              </span>
              {cardEntries.length > previewCards.length && (
                <span className="text-slate-500">Đang hiển thị {previewCards.length} thẻ đầu</span>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-white border border-slate-200 rounded-xl p-4">
              {previewCards.map(entry => {
                const svg = generatePlickersCardSvg(entry.cardNumber, {
                  studentName: entry.studentName,
                  studentCode: entry.studentCode,
                  className: entry.className,
                  sizePx: 220,
                });
                return (
                  <div
                    key={entry.cardNumber}
                    className="border border-dashed border-slate-300 rounded-lg p-1.5 bg-white flex flex-col items-center"
                  >
                    <div
                      className="w-full aspect-square"
                      dangerouslySetInnerHTML={{ __html: svg }}
                    />
                    <div className="mt-1 text-[10px] font-semibold text-slate-500 truncate max-w-full">
                      #{String(entry.cardNumber).padStart(2, '0')}
                      {entry.studentName ? ` • ${entry.studentName}` : ''}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-white flex flex-wrap items-center justify-between gap-2.5 shrink-0">
          <button
            onClick={handleDownloadHtml}
            className="px-4 py-2 border border-slate-300 hover:bg-slate-50 text-slate-800 rounded-xl text-xs font-bold flex items-center gap-2 cursor-pointer"
          >
            <Download size={15} />
            <span>Tải file HTML in sẵn</span>
          </button>
          <div className="flex items-center gap-2.5">
            <button
              onClick={onClose}
              className="px-4 py-2 border border-slate-200 hover:bg-slate-50 text-slate-700 rounded-xl text-xs font-semibold cursor-pointer"
            >
              Đóng
            </button>
            <button
              onClick={handlePrint}
              disabled={isPrinting}
              className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold flex items-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Printer size={15} />
              <span>{isPrinting ? 'Đang mở hộp thoại in...' : `In ngay (${Math.ceil(cardEntries.length / layout)} trang A4)`}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
