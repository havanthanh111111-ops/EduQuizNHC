import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { ClassRoom, LiveReviewSession } from '../../types';
import { Check, Copy, Loader2, QrCode, Radio, Smartphone, Users, X } from 'lucide-react';

interface PlickersRemoteModalProps {
  liveSession: LiveReviewSession | null;
  quizTitle: string;
  currentQuestionIndex: number;
  classes: ClassRoom[];
  defaultClassId: string;
  answersCount: number;
  classStudentCount: number;
  onStartRemoteSession: (classId: string) => Promise<void>;
  onOpenScannerHere: () => void;
  onClose: () => void;
}

export default function PlickersRemoteModal({
  liveSession,
  quizTitle,
  currentQuestionIndex,
  classes,
  defaultClassId,
  answersCount,
  classStudentCount,
  onStartRemoteSession,
  onOpenScannerHere,
  onClose,
}: PlickersRemoteModalProps) {
  const [selectedClassId, setSelectedClassId] = useState<string>(
    defaultClassId || classes[0]?.id || ''
  );
  const [isStarting, setIsStarting] = useState<boolean>(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState<boolean>(false);
  const [error, setError] = useState<string>('');

  const activeClassId = liveSession?.targetClassIds?.[0] || selectedClassId;

  const remoteUrl = liveSession
    ? `${window.location.origin}${window.location.pathname}?plickers_session=${encodeURIComponent(liveSession.id)}${activeClassId ? `&class=${encodeURIComponent(activeClassId)}` : ''}`
    : '';

  useEffect(() => {
    if (!remoteUrl) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(remoteUrl, {
      width: 300,
      margin: 2,
      color: { dark: '#0f172a', light: '#ffffff' },
    })
      .then(url => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [remoteUrl]);

  const handleStart = async () => {
    if (!selectedClassId && classes.length > 0) {
      setError('Vui lòng chọn lớp học cần quét thẻ.');
      return;
    }
    setError('');
    setIsStarting(true);
    try {
      await onStartRemoteSession(selectedClassId);
    } catch (err: any) {
      setError(err?.message || 'Không thể tạo phiên đồng bộ. Vui lòng thử lại.');
    } finally {
      setIsStarting(false);
    }
  };

  const handleCopyLink = async () => {
    if (!remoteUrl) return;
    try {
      await navigator.clipboard.writeText(remoteUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Fallback hidden textarea copy
      const ta = document.createElement('textarea');
      ta.value = remoteUrl;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand('copy');
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2000);
      } catch {
        // ignore
      }
      ta.remove();
    }
  };

  return (
    <div className="fixed inset-0 z-[2220] bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-slate-900 border border-slate-700 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl text-white">
        {/* Header */}
        <div className="px-5 py-4 bg-slate-950 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center">
              <Smartphone size={18} className="text-emerald-300" />
            </div>
            <div>
              <h3 className="text-sm font-bold">Kết nối Điện thoại quét thẻ</h3>
              <p className="text-[11px] text-slate-400">
                Laptop chiếu TV • Điện thoại cầm đi quét tự đồng bộ 2 chiều
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 cursor-pointer"
            title="Đóng"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {!liveSession ? (
            <>
              <div className="bg-slate-950/70 border border-slate-800 rounded-xl p-3.5 text-xs text-slate-300 space-y-1.5">
                <div className="font-bold text-white">Đề đang mở: {quizTitle}</div>
                <p className="text-slate-400 leading-relaxed">
                  Tạo phiên đồng bộ riêng cho Plickers (không tự khóa giờ). Khi Laptop chuyển câu, điện thoại tự nhảy theo và gửi đáp án về biểu đồ trên TV ngay lập tức.
                </p>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-slate-300 block">Chọn lớp quét thẻ</label>
                <select
                  value={selectedClassId}
                  onChange={e => setSelectedClassId(e.target.value)}
                  className="w-full px-3 py-2.5 bg-slate-800 border border-slate-700 rounded-xl text-sm text-white font-semibold"
                >
                  {classes.length === 0 && <option value="">Dùng theo số thẻ (#01..#80)</option>}
                  {classes.map(c => (
                    <option key={c.id} value={c.id}>
                      Lớp {c.name}
                    </option>
                  ))}
                </select>
              </div>

              {error && (
                <div className="text-xs text-rose-300 bg-rose-950/60 border border-rose-700 rounded-xl px-3 py-2">
                  {error}
                </div>
              )}

              <button
                onClick={handleStart}
                disabled={isStarting}
                className="w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-sm font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                {isStarting ? <Loader2 size={16} className="animate-spin" /> : <QrCode size={16} />}
                <span>{isStarting ? 'Đang tạo mã kết nối...' : 'Tạo phiên & Hiện mã QR'}</span>
              </button>

              <button
                onClick={() => {
                  onClose();
                  onOpenScannerHere();
                }}
                className="w-full py-2 bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 rounded-xl text-xs font-semibold cursor-pointer"
              >
                Chỉ quét trực tiếp trên thiết bị này
              </button>
            </>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 bg-emerald-950/60 border border-emerald-700/80 rounded-xl px-3.5 py-2.5 text-xs">
                <div className="flex items-center gap-2 font-bold text-emerald-300">
                  <Radio size={14} className="animate-pulse" />
                  <span>
                    Đang đồng bộ: {liveSession.targetClassNames.join(', ')} • Câu {currentQuestionIndex + 1}
                  </span>
                </div>
                <div className="flex items-center gap-1 text-slate-200 font-bold shrink-0">
                  <Users size={13} />
                  <span>
                    {answersCount}
                    {classStudentCount > 0 ? `/${classStudentCount}` : ''}
                  </span>
                </div>
              </div>

              <div className="flex flex-col items-center justify-center bg-white rounded-2xl p-4">
                {qrDataUrl ? (
                  <img
                    src={qrDataUrl}
                    alt="Mã QR kết nối điện thoại quét thẻ"
                    className="w-56 h-56 object-contain"
                  />
                ) : (
                  <div className="w-56 h-56 flex items-center justify-center text-slate-500 text-xs">
                    Đang tạo mã QR...
                  </div>
                )}
                <p className="mt-2 text-[11px] font-semibold text-slate-600 text-center">
                  Mở camera điện thoại quét mã QR này để vào thẳng máy quét thẻ
                </p>
              </div>

              <div className="text-[11px] text-slate-400 space-y-1 bg-slate-950/70 border border-slate-800 rounded-xl p-3">
                <div>1. Điện thoại mở link (đăng nhập giáo viên 1 lần đầu nếu chưa đăng nhập).</div>
                <div>2. Điện thoại sẽ <strong>tự nhảy sang Câu mới</strong> mỗi khi Laptop chuyển câu.</div>
                <div>3. Bấm <strong>Thống kê kết quả</strong> trên Laptop để chiếu biểu đồ A/B/C/D lên TV.</div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={handleCopyLink}
                  className="flex-1 py-2.5 bg-slate-800 hover:bg-slate-700 border border-slate-600 text-white rounded-xl text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {copied ? <Check size={14} className="text-emerald-400" /> : <Copy size={14} />}
                  <span>{copied ? 'Đã sao chép link!' : 'Sao chép link gửi Zalo'}</span>
                </button>
                <button
                  onClick={onClose}
                  className="px-4 py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold cursor-pointer"
                >
                  Xong
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
