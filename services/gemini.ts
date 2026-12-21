
import { GoogleGenAI, Type } from "@google/genai";
import { Question, Grade, QuestionLevel, SubQuestion, QuestionType } from "../types";
import { v4 as uuidv4 } from 'uuid';
import { normalizeFullText, autoWrapLatex, cleanSharedContextBody } from './vietnameseFixer';

export const cleanJsonString = (str: string): string => {
    if (!str) return "[]";
    let text = str.trim();
    // Gỡ bỏ markdown code fences
    text = text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

    // Tìm vị trí mở mảng [ hoặc mở đối tượng {
    const firstBracket = text.indexOf('[');
    const firstBrace = text.indexOf('{');
    let startIdx = -1;
    let endIdx = -1;

    if (firstBracket !== -1 && (firstBrace === -1 || firstBracket < firstBrace)) {
        startIdx = firstBracket;
        endIdx = text.lastIndexOf(']');
    } else if (firstBrace !== -1) {
        startIdx = firstBrace;
        endIdx = text.lastIndexOf('}');
    }

    if (startIdx !== -1 && endIdx !== -1 && endIdx >= startIdx) {
        return text.substring(startIdx, endIdx + 1);
    }

    if (startIdx !== -1) {
        return text.substring(startIdx);
    }

    return text;
};

export const safeJsonParse = (str: string, fallback: any = []): any => {
    if (!str) return fallback;
    const cleaned = cleanJsonString(str);
    
    // 1. Thử parse trực tiếp
    try {
        return JSON.parse(cleaned);
    } catch (primaryErr) {}

    // 2. Thử sửa lỗi Escape không hợp lệ (thường gặp trong công thức toán LaTeX \vec, \alpha, \frac...)
    try {
        // Thay thế các escape không hợp lệ (không phải \", \\, \/, \b, \f, \n, \r, \t, \uXXXX)
        const sanitizedEscapes = cleaned.replace(/\\([^"\\\/bfnrtu]|u[0-9a-fA-F]{0,3}[^0-9a-fA-F])/g, (match, p1) => {
            return '\\\\' + p1;
        });
        return JSON.parse(sanitizedEscapes);
    } catch (escapeErr) {}

    // 3. Sửa lỗi mảng JSON bị cắt ngang (Truncated JSON / Unterminated string ở cuối)
    try {
        if (cleaned.startsWith('[')) {
            // Tìm dấu đóng ngoặc nhọn '}' cuối cùng của object hoàn chỉnh
            let lastValidBrace = -1;
            let inString = false;
            let isEscaped = false;

            for (let i = 0; i < cleaned.length; i++) {
                const char = cleaned[i];
                if (isEscaped) {
                    isEscaped = false;
                    continue;
                }
                if (char === '\\') {
                    isEscaped = true;
                    continue;
                }
                if (char === '"') {
                    inString = !inString;
                    continue;
                }
                if (!inString && char === '}') {
                    lastValidBrace = i;
                }
            }

            if (lastValidBrace !== -1) {
                const repaired = cleaned.substring(0, lastValidBrace + 1) + ']';
                return JSON.parse(repaired);
            }
        } else if (cleaned.startsWith('{')) {
            const repaired = cleaned.replace(/,\s*$/, '') + '}';
            return JSON.parse(repaired);
        }
    } catch (repairErr) {}

    // 4. Fallback trích xuất từng object câu hỏi riêng lẻ { ... } bằng thuật toán quét token
    try {
        const extracted: any[] = [];
        let depth = 0;
        let startIdx = -1;
        let inString = false;
        let isEscaped = false;

        for (let i = 0; i < cleaned.length; i++) {
            const char = cleaned[i];
            if (isEscaped) {
                isEscaped = false;
                continue;
            }
            if (char === '\\') {
                isEscaped = true;
                continue;
            }
            if (char === '"') {
                inString = !inString;
                continue;
            }
            if (!inString) {
                if (char === '{') {
                    if (depth === 0) startIdx = i;
                    depth++;
                } else if (char === '}') {
                    depth--;
                    if (depth === 0 && startIdx !== -1) {
                        const objStr = cleaned.substring(startIdx, i + 1);
                        try {
                            extracted.push(JSON.parse(objStr));
                        } catch {
                            // Thử sanitize escapes cho từng object
                            try {
                                const sanitized = objStr.replace(/\\([^"\\\/bfnrtu]|u[0-9a-fA-F]{0,3}[^0-9a-fA-F])/g, '\\\\$1');
                                extracted.push(JSON.parse(sanitized));
                            } catch {}
                        }
                        startIdx = -1;
                    }
                }
            }
        }

        if (extracted.length > 0) {
            return extracted;
        }
    } catch (tokenErr) {}

    console.warn("safeJsonParse: Không thể khôi phục JSON, trả về fallback");
    return fallback;
};

const removeVietnameseAccents = (str: string): string => {
    return str
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D');
};

export const normalizeLevel = (val: any): QuestionLevel | undefined => {
    if (val === undefined || val === null || val === '') return undefined;
    const raw = String(val).trim().toUpperCase();
    const clean = removeVietnameseAccents(raw).replace(/[^A-Z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
    const compact = clean.replace(/\s+/g, '');

    // 1. Mức 4: Vận dụng cao (VDC / High Apply / Expert / Advance)
    if (
        clean === 'VDC' || 
        compact === 'VDC' ||
        clean === '4' || 
        clean === 'MUC 4' || 
        compact === 'MUC4' ||
        clean === 'LEVEL 4' || 
        compact === 'LEVEL4' ||
        clean === 'LV 4' || 
        clean === 'LV4' ||
        clean === 'L4' ||
        clean.includes('VAN DUNG CAO') || 
        compact.includes('VANDUNGCAO') ||
        clean.includes('VD CAO') || 
        compact.includes('VDCAO') ||
        clean.includes('HIGH APPLY') ||
        compact.includes('HIGHAPPLY') ||
        clean.includes('HIGHER APPLY') ||
        compact.includes('HIGHERAPPLY') ||
        clean.includes('HIGH APPLICATION') ||
        compact.includes('HIGHAPPLICATION') ||
        clean.includes('HIGHER APPLICATION') ||
        (clean.includes('HIGH') && (clean.includes('APPLY') || clean.includes('APP'))) ||
        clean.includes('VERY HARD') || 
        compact.includes('VERYHARD') ||
        clean.includes('VHARD') ||
        clean.includes('V HARD') ||
        clean.includes('ADVANCED') || 
        clean.includes('ADVANCE') || 
        clean.includes('EXPERT') || 
        clean.includes('CREATIVE') ||
        clean.includes('CREATING') ||
        clean.includes('EVALUATE') ||
        clean.includes('EVALUATING')
    ) {
        return 'VDC';
    }

    // 2. Mức 3: Vận dụng (VD / Apply / Application / Hard)
    if (
        clean === 'VD' || 
        compact === 'VD' ||
        clean === '3' || 
        clean === 'MUC 3' || 
        compact === 'MUC3' ||
        clean === 'LEVEL 3' || 
        compact === 'LEVEL3' ||
        clean === 'LV 3' || 
        clean === 'LV3' ||
        clean === 'L3' ||
        clean.includes('VAN DUNG') || 
        compact.includes('VANDUNG') ||
        clean.includes('APPLY') || 
        compact.includes('APPLY') ||
        clean.includes('APPLICATION') || 
        compact.includes('APPLICATION') ||
        clean.includes('APPLYING') ||
        clean.includes('ANALYZE') ||
        clean.includes('ANALYZING') ||
        clean.includes('ANALYSIS') ||
        clean.includes('HARD') || 
        clean.includes('DIFFICULT')
    ) {
        return 'VD';
    }

    // 3. Mức 2: Thông hiểu / Hiểu (H / TH / Understand / Understanding / Medium)
    if (
        clean === 'H' || 
        clean === 'TH' || 
        compact === 'TH' ||
        clean === '2' || 
        clean === 'MUC 2' || 
        compact === 'MUC2' ||
        clean === 'LEVEL 2' || 
        compact === 'LEVEL2' ||
        clean === 'LV 2' || 
        clean === 'LV2' ||
        clean === 'L2' ||
        clean.includes('THONG HIEU') || 
        compact.includes('THONGHIEU') ||
        clean.includes('HIEU') || 
        clean.includes('UNDERSTAND') || 
        compact.includes('UNDERSTAND') ||
        clean.includes('COMPREHEND') || 
        clean.includes('COMPREHENSION') || 
        clean.includes('MEDIUM') || 
        clean.includes('MED') ||
        clean.includes('MODERATE') || 
        clean.includes('INTERMEDIATE') ||
        clean.includes('AVERAGE')
    ) {
        return 'H';
    }

    // 4. Mức 1: Nhận biết / Biết (B / NB / Know / Knowledge / Remember / Easy)
    if (
        clean === 'B' || 
        clean === 'NB' || 
        compact === 'NB' ||
        clean === '1' || 
        clean === 'MUC 1' || 
        compact === 'MUC1' ||
        clean === 'LEVEL 1' || 
        compact === 'LEVEL1' ||
        clean === 'LV 1' || 
        clean === 'LV1' ||
        clean === 'L1' ||
        clean.includes('NHAN BIET') || 
        compact.includes('NHANBIET') ||
        clean.includes('BIET') || 
        clean.includes('KNOW') || 
        compact.includes('KNOW') ||
        clean.includes('REMEMBER') || 
        compact.includes('REMEMBER') ||
        clean.includes('RECOGN') || 
        clean.includes('RECALL') ||
        clean.includes('EASY') || 
        clean.includes('EZ') ||
        clean.includes('BASIC') || 
        clean.includes('ELEMENTARY') ||
        clean.includes('BEGINNER') ||
        clean.includes('SIMPLE')
    ) {
        return 'B';
    }

    return undefined;
};

export const extractLevelFromText = (text: string): { cleanText: string; level?: QuestionLevel } => {
    if (!text) return { cleanText: "" };
    let cleanText = text;
    let level: QuestionLevel | undefined = undefined;

    // Pattern: [B], (B), <B>, 【B】, [NB], [H], [TH], [VD], [VDC], [Nhận biết], [Thông hiểu], [Vận dụng], [Vận dụng cao], [Biết], [Hiểu], [Mức 1], [Mức 2], [Mức 3], [Mức 4]
    const levelRegex = /(?:\[|\(|\<|【|\{)\s*(VDC|VD\s*CAO|VẬN\s*DỤNG\s*CAO|VAN\s*DUNG\s*CAO|VD|VẬN\s*DỤNG|VAN\s*DUNG|TH|THÔNG\s*HIỂU|THONG\s*HIEU|H|HIỂU|HIEU|NB|NHẬN\s*BIẾT|NHAN\s*BIET|B|BIẾT|BIET|MỨC\s*[1-4]|MUC\s*[1-4]|LEVEL\s*[1-4])\s*(?:\]|\)|\>|】|\})/i;
    
    const match = cleanText.match(levelRegex);
    if (match) {
        level = normalizeLevel(match[1]);
        cleanText = cleanText.replace(match[0], "").trim();
    }
    return { cleanText, level };
};

const stripOptionLabel = (text: string): string => {
    if (!text) return "";
    // Chuẩn hóa dấu tiếng Việt và LaTeX trước
    let cleaned = normalizeFullText(text.trim());
    // Chỉ xóa nhãn đáp án thực sự (VD: "A. ", "B) ", "*A. ", "a) ", "1. ", "A.$...")
    // Không xóa ký tự đơn đứng trước dấu cách như "0 $^\circ C$", "5 m/s", "A và B"
    const labelRegex = /^(?:\*?[A-D][.)/:]\s+|\*?[A-D]\.(?=\$)|\*?[a-d][.)/:]\s+|\*?[1-9][.)]\s+)/;
    
    while (labelRegex.test(cleaned)) {
        cleaned = cleaned.replace(labelRegex, "").trim();
    }
    return cleaned;
};

const EXTRACTION_INSTRUCTION = `Bạn là Trợ Lý Chuyên Gia Chuyển Đổi & Bóc Tách Đề Thi Chuẩn Quốc Gia (Toán, Lý, Hóa, Sinh,...) cho hệ thống EduQuiz.
NHIỆM VỤ: Đọc toàn bộ đề thi và chuyển 100% tất cả câu hỏi thành mảng JSON chuẩn (tuyệt đối không bỏ sót câu nào, bóc tách đủ Phần I, II, III).

QUY TẮC 3 DẠNG CÂU HỎI (GDPT 2018 / 2025):
1. 'mcq': Trắc nghiệm 4 lựa chọn (A, B, C, D). 'options': mảng 4 chuỗi đã xóa nhãn "A.", "B.", "C.", "D.". 'correctAnswer': nội dung phương án đúng (không kèm nhãn A, B, C, D). 'points': 0.25.
2. 'group-tf': Trắc nghiệm Đúng/Sai. 'subQuestions': đúng 4 ý a, b, c, d với 'text' (đã xóa nhãn "a)", "b)") và 'correctAnswer' ("True" hoặc "False"), 'level' từng ý ("B" | "H" | "VD" | "VDC"). 'points': 1.0.
3. 'short': Trả lời ngắn. 'options': null, 'correctAnswer': giá trị số hoặc kết quả ngắn gọn (VD: "12.5", "-4", "$2\\pi$"). 'points': 0.25.

QUY TẮC BẮT BUỘC VỀ 'text' VÀ 'context' (ĐẶC BIỆT LÀ CÂU ĐÚNG/SAI):
1. TUYỆT ĐỐI KHÔNG tách đề bài của 1 câu Đúng/Sai (group-tf) làm lời dẫn 'context':
   - Với mọi câu hỏi đứng riêng (đặc biệt là 'group-tf'), toàn bộ đoạn văn mở đầu, hiện tượng, số liệu ban đầu và câu kết nối ("Xét các phát biểu sau:", "Cho các mệnh đề sau:") BẮT BUỘC phải nằm chung trong trường 'text'.
   - Trường 'context' của câu đó BẮT BUỘC phải là null (hoặc rỗng).
   - SAI: context="Mặt Trời tỏa năng lượng...", text="Xét các phát biểu sau:" -> TUYỆT ĐỐI KHÔNG LÀM VẬY.
   - ĐÚNG: context=null, text="Mặt Trời tỏa năng lượng...\\nXét các phát biểu sau:".
2. CHỈ dùng trường 'context' khi trong đề có 1 đoạn thông tin, bài đọc, bảng số liệu dùng chung cho TỪ 2 CÂU HỎI RIÊNG BIỆT TRỞ LÊN (VD: "Dùng thông tin sau để trả lời câu 5, 6, 7"). Khi đó mới đặt đoạn chung vào 'context' của các câu đó và để 'text' là câu hỏi riêng của từng câu.

MỨC ĐỘ, CÔNG THỨC & ẢNH NHÚNG:
- 'level': "B" (NB - Nhận biết), "H" (TH - Thông hiểu), "VD" (Vận dụng), "VDC" (Vận dụng cao). Nếu đề có nhãn [NB]/[B], [TH]/[H], [VD], [VDC] thì trích xuất rồi xóa nhãn khỏi 'text'; nếu chưa có thì tự phân loại.
- LaTeX: Mọi công thức, ký hiệu toán/lý/hóa, số đo kèm đơn vị (VD: $\\Delta\\Phi$, $\\Omega$, $x^2$, $10^{-3}$, $12{,}5\\text{ m/s}$) BẮT BUỘC đặt trong cặp dấu $...$.
- Ảnh nhúng (nếu văn bản có thẻ dạng [[DOCX_IMG_N]]): BẮT BUỘC giữ chính xác thẻ [[DOCX_IMG_N]] đưa vào trường 'imageUrl' của đúng câu hỏi đó và xóa thẻ khỏi 'text' (nếu câu có nhiều ảnh hoặc ảnh trong lời giải thì giữ thẻ còn lại đúng vị trí). Tuyệt đối KHÔNG tự bịa URL hay Base64.
`;

const normalizeHtmlBreaks = (raw: string): string => {
    if (!raw || typeof raw !== 'string') return raw || '';
    return raw
        .replace(/<br\s*\/?>\r?\n/gi, '\n')
        .replace(/\r?\n<br\s*\/?>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n');
};

/**
 * Chuẩn hóa & kiểm tra tính hợp lệ của chuỗi imageUrl:
 * - Chấp nhận URL http(s)://, đường dẫn nội bộ /assets/..., thẻ [[DOCX_IMG_N]], hoặc DataURL base64 hợp lệ
 * - Tự động bổ sung prefix data:image/...;base64, nếu nhận được chuỗi raw base64 từ JSON import
 * - Loại bỏ chuỗi rác/placeholder do AI bịa ra ("Hình 1", "image1.png", "...", example.com, base64 cắt cụt)
 */
export const sanitizeImageUrl = (raw: any): string | undefined => {
    if (typeof raw !== 'string') return undefined;
    let val = raw.trim();
    if (!val) return undefined;

    // Trích xuất URL nếu bị bọc trong Markdown ![...](url) hoặc thẻ <img src="url">
    const mdMatch = val.match(/^!\[[^\]]*\]\(([^)]+)\)$/);
    if (mdMatch && mdMatch[1]) {
        val = mdMatch[1].trim();
    } else {
        const htmlMatch = val.match(/^<img[^>]+src=["']([^"']+)["']/i);
        if (htmlMatch && htmlMatch[1]) {
            val = htmlMatch[1].trim();
        }
    }

    const lower = val.toLowerCase();
    if (
        lower === 'null' ||
        lower === 'undefined' ||
        lower === 'none' ||
        lower === 'n/a' ||
        lower === 'không có' ||
        lower === 'khong co' ||
        val.includes('...')
    ) {
        return undefined;
    }

    // Chuẩn hóa token DOCX bị AI biến dạng nhẹ ([DOCX_IMG_1], DOCX_IMG_1...)
    const tokenMatch = val.match(/^\[{0,2}\s*DOCX[_\s-]IMG[_\s-]*0*(\d+)\s*\]{0,2}$/i);
    if (tokenMatch) {
        return `[[DOCX_IMG_${parseInt(tokenMatch[1], 10)}]]`;
    }

    // Chấp nhận URL web thật (trừ example.com/placeholder)
    if (/^https?:\/\/[^\s"'<>]+$/i.test(val)) {
        if (/^https?:\/\/(?:www\.)?example\.com\b/i.test(val)) return undefined;
        return val;
    }

    // Chấp nhận đường dẫn nội bộ hợp lệ (VD: /assets/...)
    if (/^\/assets\/[^\s"'<>]+$/i.test(val)) {
        return val;
    }

    // Chuẩn hóa Data URL base64 (loại bỏ xuống dòng/khoảng trắng thừa)
    if (/^data:image\//i.test(val)) {
        const commaIdx = val.indexOf(',');
        if (commaIdx === -1) return undefined;
        const header = val.slice(0, commaIdx + 1).replace(/\s+/g, '');
        const payload = val.slice(commaIdx + 1).replace(/\s+/g, '');
        if (!/;base64,$/i.test(header)) {
            return payload.length >= 16 ? `${header}${payload}` : undefined;
        }
        if (payload.length < 32 || !/^[A-Za-z0-9+/=_-]+$/.test(payload)) {
            return undefined;
        }
        return `${header}${payload}`;
    }

    // Tự động nhận diện raw Base64 (từ JSON của Skill Gemini hoặc tool ngoài) không kèm prefix data:image/...
    const compactB64 = val.replace(/\s+/g, '');
    if (compactB64.length >= 48 && /^[A-Za-z0-9+/=]+$/.test(compactB64)) {
        if (compactB64.startsWith('iVBORw0KGgo')) return `data:image/png;base64,${compactB64}`;
        if (compactB64.startsWith('/9j/')) return `data:image/jpeg;base64,${compactB64}`;
        if (compactB64.startsWith('R0lGOD')) return `data:image/gif;base64,${compactB64}`;
        if (compactB64.startsWith('UklGR')) return `data:image/webp;base64,${compactB64}`;
        if (compactB64.startsWith('Qk')) return `data:image/bmp;base64,${compactB64}`;
    }

    return undefined;
};

/**
 * Xóa bỏ các token [[DOCX_IMG_N]] còn sót lại khi đề không có ảnh hợp lệ để tránh lộ token thô hoặc gãy thẻ ảnh
 */
export const stripUnresolvedDocxTokens = (qs: Question[]): Question[] => {
    const tokenPattern = /\[{1,2}\s*DOCX[_\s-]IMG[_\s-]*\d+\s*\]{1,2}/gi;
    const cleanField = (val?: string) =>
        val ? val.replace(tokenPattern, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : val;

    return qs.map((q) => ({
        ...q,
        imageUrl: q.imageUrl && !tokenPattern.test(q.imageUrl) ? q.imageUrl : undefined,
        text: cleanField(q.text) || '',
        context: q.context ? cleanField(q.context) || undefined : undefined,
        solution: q.solution ? cleanField(q.solution) || undefined : undefined,
        options: q.options?.map((o) => cleanField(o) || ''),
        subQuestions: q.subQuestions?.map((sq) => ({ ...sq, text: cleanField(sq.text) || '' })),
    }));
};

const processAIQuestions = (rawData: any[]): Question[] => {
    // Đếm số lần mỗi context xuất hiện để phát hiện trường hợp AI tách nhầm đề bài câu đơn/Đúng-Sai vào context
    const contextCounts = new Map<string, number>();
    rawData.forEach((item: any) => {
        const rawCtx = item?.context ?? item?.loi_dan ?? item?.dan_nhap ?? item?.doan_van ?? item?.bai_doc ?? item?.common_data ?? item?.shared_context ?? item?.shared_text ?? item?.sharedContext;
        if (typeof rawCtx === 'string') {
            const norm = normalizeHtmlBreaks(rawCtx).trim();
            if (norm && norm.toLowerCase() !== 'null' && norm.toLowerCase() !== 'undefined') {
                contextCounts.set(norm, (contextCounts.get(norm) || 0) + 1);
            }
        }
    });

    return rawData.map((item: any) => {
        const type = item.type?.toLowerCase() || 'mcq';
        const strippedOptions = item.options ? item.options.map((opt: string) => autoWrapLatex(stripOptionLabel(normalizeHtmlBreaks(opt)))) : (type === 'mcq' ? [] : undefined);
        let finalCorrectAnswer = item.correctAnswer ? autoWrapLatex(normalizeHtmlBreaks(String(item.correctAnswer))) : item.correctAnswer;

        // Xử lý trích xuất level từ mọi trường hoặc từ text câu hỏi
        const rawLevel = item.level ?? item.muc_do ?? item.mucdo ?? item.mucDo ?? item.do_kho ?? item.dokho ?? item.doKho ?? item.difficulty ?? item.bloom ?? item.bloomLevel ?? item.level_code ?? item.cognitiveLevel ?? item.cognitive_level ?? item.rank ?? item.phan_loai;
        let extractedMain = extractLevelFromText(normalizeHtmlBreaks(item.text || ""));
        let finalLevel = normalizeLevel(rawLevel) || extractedMain.level;
        let cleanedText = autoWrapLatex(extractedMain.cleanText);

        // Xử lý dữ liệu dùng chung / lời dẫn chung
        const rawContext = item.context ?? item.loi_dan ?? item.dan_nhap ?? item.doan_van ?? item.bai_doc ?? item.common_data ?? item.shared_context ?? item.shared_text ?? item.sharedContext;
        let finalContext: string | undefined = undefined;
        if (typeof rawContext === 'string') {
            const trimmed = normalizeHtmlBreaks(rawContext).trim();
            if (trimmed && trimmed.toLowerCase() !== 'null' && trimmed.toLowerCase() !== 'undefined') {
                finalContext = autoWrapLatex(trimmed.replace(/\\\(|\\\)/g, '$').replace(/\\\[|\\\]/g, '$$'));
                // Nếu chỉ 1 câu dùng đoạn context này (đặc biệt là câu Đúng/Sai bị tách đề bài vào context),
                // gộp ngược vào 'text' và xóa 'context' theo đúng quy tắc Skill EduQuiz
                const shareCount = contextCounts.get(trimmed) || 0;
                const looksLikeGroupTfConnector = type === 'group-tf' && (
                    cleanedText.length < 80 ||
                    /^(?:xét|cho|trong)\s+(?:các\s+)?(?:phát biểu|mệnh đề|nhận định|kết luận|ý)/i.test(cleanedText.trim())
                );
                if (shareCount <= 1 && (type === 'group-tf' || looksLikeGroupTfConnector)) {
                    cleanedText = cleanedText ? `${finalContext}\n${cleanedText}` : finalContext;
                    finalContext = undefined;
                }
            }
        }

        if (type === 'mcq' && item.correctAnswer && item.options) {
            let ansText = normalizeHtmlBreaks(String(item.correctAnswer)).trim();
            const matchLabel = ansText.match(/^(?:(?:Đáp án|Chọn|Câu\s*\d+)[:\s]*([A-D])[\.\)\s]*|([A-D])[\.\)\s]*)$/i);
            
            if (matchLabel) {
                const label = (matchLabel[1] || matchLabel[2]).toUpperCase();
                const index = label.charCodeAt(0) - 65;
                if (item.options[index]) {
                    finalCorrectAnswer = autoWrapLatex(stripOptionLabel(normalizeHtmlBreaks(item.options[index])));
                }
            } else {
                finalCorrectAnswer = autoWrapLatex(stripOptionLabel(ansText));
            }
        }

        // Đảm bảo correctAnswer của MCQ luôn khớp với một trong các options sau khi đã strip
        if (type === 'mcq' && strippedOptions && finalCorrectAnswer) {
            const cleanAns = stripOptionLabel(finalCorrectAnswer);
            const exactMatch = strippedOptions.find((opt: string) => stripOptionLabel(opt) === cleanAns);
            if (exactMatch) {
                finalCorrectAnswer = exactMatch;
            } else {
                const fuzzyMatch = strippedOptions.find((opt: string) => {
                    const cleanOpt = stripOptionLabel(opt);
                    return cleanOpt.includes(cleanAns) || cleanAns.includes(cleanOpt);
                });
                if (fuzzyMatch) finalCorrectAnswer = fuzzyMatch;
            }
        }

        if (type === 'short') {
            finalCorrectAnswer = autoWrapLatex(normalizeHtmlBreaks(item.correctAnswer?.toString() || "").trim());
        }

        return {
            ...item,
            type,
            id: item.id || uuidv4(),
            chapterName: item.chapterName ? String(item.chapterName).trim() : undefined,
            chapterId: item.chapterId ? String(item.chapterId).trim() : undefined,
            context: finalContext,
            text: cleanedText,
            level: finalLevel,
            points: item.points || (type === 'group-tf' ? 1.0 : 0.25),
            options: strippedOptions,
            correctAnswer: finalCorrectAnswer,
            imageUrl: sanitizeImageUrl(item.imageUrl ?? item.image_url ?? item.image ?? item.img ?? item.imgUrl ?? item.img_url ?? item.imageBase64 ?? item.image_base64 ?? item.sBase64 ?? item.sbase64 ?? item.base64),
            solution: item.solution ? autoWrapLatex(normalizeHtmlBreaks(String(item.solution))) : undefined,
            subQuestions: item.subQuestions ? item.subQuestions.map((sq: any) => {
                const sqRawLevel = sq.level ?? sq.muc_do ?? sq.mucdo ?? sq.mucDo ?? sq.do_kho ?? sq.dokho ?? sq.doKho ?? sq.difficulty ?? sq.bloom ?? sq.bloomLevel ?? sq.level_code ?? sq.cognitiveLevel;
                const sqExtract = extractLevelFromText(normalizeHtmlBreaks(sq.text || ""));
                return { 
                    ...sq, 
                    id: uuidv4(),
                    text: autoWrapLatex(stripOptionLabel(sqExtract.cleanText)),
                    level: normalizeLevel(sqRawLevel) || sqExtract.level,
                    correctAnswer: (sq.correctAnswer === 'True' || sq.correctAnswer === 'Đúng' || sq.correctAnswer === 'Đ' || sq.correctAnswer === 'T' || sq.correctAnswer === 'true' || sq.correctAnswer === '1') ? 'True' : 'False'
                };
            }) : undefined
        };
    });
};

export const getAIKey = (): string => {
    let key = '';

    // 1. Literal replacement by Vite define
    try {
        if (process.env.GEMINI_API_KEY) key = process.env.GEMINI_API_KEY;
        else if (process.env.API_KEY) key = process.env.API_KEY;
    } catch {
        // Ignore in environments where process is not replaced
    }

    // 2. Vite import.meta.env
    if (!key && typeof import.meta !== 'undefined' && (import.meta as any).env) {
        key = (import.meta as any).env.VITE_GEMINI_API_KEY || (import.meta as any).env.VITE_API_KEY || '';
    }

    // 3. Fallback: window or localStorage
    if (!key && typeof window !== 'undefined') {
        try {
            key = (window as any).GEMINI_API_KEY || 
                  localStorage.getItem('gemini_api_key') || 
                  localStorage.getItem('GEMINI_API_KEY') || 
                  '';
        } catch {
            // Ignore security/localStorage restrictions
        }
    }

    if (key && (key === 'undefined' || key === 'null' || key === '""')) {
        return '';
    }

    return key ? key.trim() : '';
};

export const FALLBACK_MODELS = [
    'gemini-helium',
    'gemini-3.5-flash-lite',
    'gemini-flash-latest'
];

const errorString = (err: any): string => {
    if (!err) return '';
    if (typeof err === 'string') return err;
    const parts: string[] = [];
    if (err.message) parts.push(String(err.message));
    if (err.status) parts.push(String(err.status));
    if (err.code) parts.push(String(err.code));
    if (parts.length > 0) return parts.join(' ');
    try { return JSON.stringify(err); } catch { return String(err); }
};

export const formatAIError = (error: any): string => {
    if (!error) return "Đã xảy ra lỗi kết nối AI không xác định.";
    const raw = errorString(error);
    
    if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || raw.includes('quota') || raw.includes('Quota exceeded') || raw.includes('limit: 20')) {
        return "Tài khoản Gemini API đã chạm giới hạn lượt gọi (429 / Quota Exceeded của gói miễn phí). Vui lòng đợi 30–60 giây rồi thử lại, hoặc dùng tính năng dán JSON từ Skill ngoài (tốn 0 lượt API).";
    }
    if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
        return "Máy chủ AI của Google hiện đang quá tải tạm thời (503). Vui lòng thử lại sau giây lát.";
    }
    if (raw.includes('API key') || raw.includes('API_KEY') || raw.includes('UNAUTHENTICATED') || raw.includes('PERMISSION_DENIED') || raw.includes('401') || raw.includes('403')) {
        return "Khóa API Gemini chưa hợp lệ hoặc chưa được cấp quyền. Vui lòng kiểm tra lại GEMINI_API_KEY.";
    }
    if (raw.includes('timeout') || raw.includes('timed out') || raw.includes('TIMEOUT') || raw.includes('Quá thời gian phản hồi')) {
        return "Quá thời gian phản hồi từ máy chủ AI (Timeout). Hãy thử chọn chế độ ⚡ Chỉ Đ/A hoặc chia nhỏ file đề hơn.";
    }
    return raw;
};

// Nhận diện lỗi không thể phục hồi bằng cách đổi model với cùng một API Key
export const isFatalAIError = (err: any): boolean => {
    if (!err) return false;
    const raw = errorString(err);
    return raw.includes('429') || 
           raw.includes('RESOURCE_EXHAUSTED') || 
           raw.includes('quota') || 
           raw.includes('Quota exceeded') || 
           raw.includes('limit: 20') ||
           raw.includes('API key') || 
           raw.includes('API_KEY') || 
           raw.includes('UNAUTHENTICATED') ||
           raw.includes('PERMISSION_DENIED') ||
           raw.includes('401') ||
           raw.includes('403');
};

export const callAIWithFallback = async (
    requestFn: (model: string) => Promise<any>,
    onStatusUpdate?: (status: string) => void,
    timeoutMs: number = 45000
): Promise<any> => {
    let lastError: any = null;
    for (let i = 0; i < FALLBACK_MODELS.length; i++) {
        const model = FALLBACK_MODELS[i];
        try {
            if (onStatusUpdate) {
                onStatusUpdate(`Đang kết nối AI (${model})...`);
            }
            
            // Timeout bảo vệ cho từng model: không để request treo vô hạn
            const timeoutPromise = new Promise((_, reject) => {
                setTimeout(() => {
                    reject(new Error(`Quá thời gian phản hồi từ mô hình ${model} (${Math.round(timeoutMs / 1000)} giây)`));
                }, timeoutMs);
            });

            return await Promise.race([requestFn(model), timeoutPromise]);
        } catch (err: any) {
            lastError = err;
            console.warn(`Thử model ${model} thất bại:`, err?.message || err);

            // NGUYÊN NHÂN LỚN NHẤT GÂY TREO LÂU MÀ KHÔNG BÁO:
            // Khi API Key đã bị 429 Quota Exceeded hoặc sai Key, gọi 3 model tiếp theo
            // với CÙNG MỘT KEY chắc chắn sẽ lại bị 429, làm tăng thời gian chờ gấp 4 lần!
            // Dừng ngay lập tức và ném lỗi rõ ràng cho người dùng biết!
            if (isFatalAIError(err)) {
                throw new Error(formatAIError(err));
            }
        }
    }
    throw new Error(formatAIError(lastError));
};

const getAIClient = (): GoogleGenAI => {
    const key = getAIKey();
    if (!key) {
        throw new Error("Chưa có API key Google Gemini. Vui lòng kiểm tra lại cấu hình GEMINI_API_KEY trong hệ thống.");
    }
    return new GoogleGenAI({ apiKey: key });
};

export const generateQuizFromPrompt = async (
    config: any,
    onProgress?: (status: string, percent?: number) => void
): Promise<Question[]> => {
    const ai = getAIClient();
    
    let matrixPrompt = "";
    if (config.matrix) {
        matrixPrompt = `
MA TRẬN ĐỘ KHÓ (PHÂN BỔ THEO % TỔNG SỐ CÂU):
- Nhận biết (B): ${config.matrix.easy}% 
- Thông hiểu (H): ${config.matrix.medium}%
- Vận dụng (VD): ${config.matrix.hard}%
- Vận dụng cao (VDC): ${config.matrix.vhard}%
Hãy phân bổ độ khó cho các câu hỏi sao cho tỉ lệ các mức độ sát với ma trận này nhất có thể.
`;
    }

    // Trường hợp 1: Có đính kèm file PDF
    if (config.pdfBase64) {
        if (onProgress) onProgress("Đang phân tích tệp tài liệu PDF và trích xuất câu hỏi...", 20);

        const prompt = `Bạn là chuyên gia soạn đề thi THPT quốc gia Việt Nam môn Toán/Lý/Hóa.
NGUỒN DỮ LIỆU: Hãy đọc kỹ file PDF được cung cấp. BẮT BUỘC chỉ được lấy dữ liệu, ý tưởng hoặc trích xuất trực tiếp các câu hỏi từ nội dung trong file PDF này để soạn đề.

YÊU CẦU CHI TIẾT:
- Chủ đề: ${config.topic || 'Dựa theo tài liệu PDF'}.
- Khối lớp: ${config.grade || '12'}.
- Cấu trúc đề: ${config.part1Count || 0} câu trắc nghiệm 4 lựa chọn (MCQ), ${config.part2Count || 0} câu Đúng/Sai (Group-TF), ${config.part3Count || 0} câu trả lời ngắn (Short).
${matrixPrompt}

QUY TẮC KỸ THUẬT:
1. LaTeX: Mọi biểu thức, công thức toán/lý/hóa BẮT BUỘC nằm trong $...$.
2. Solution: Lời giải chi tiết sư phạm cho từng câu.
3. GROUP-TF: subQuestions có chính xác 4 ý (a, b, c, d), solution giải thích từng ý.
4. Options: Không chèn nhãn "A.", "B.", "C.", "D." vào text options.
5. Trả về mảng JSON theo schema đã chỉ định.`;

        try {
            const contents = {
                parts: [
                    { inlineData: { mimeType: "application/pdf", data: config.pdfBase64 } },
                    { text: prompt }
                ]
            };

            const response = await callAIWithFallback((model) => 
                ai.models.generateContent({
                    model,
                    contents: contents,
                    config: {
                        responseMimeType: "application/json",
                        responseSchema: {
                            type: Type.ARRAY,
                            items: {
                                type: Type.OBJECT,
                                properties: {
                                    type: { type: Type.STRING },
                                    text: { type: Type.STRING },
                                    context: { type: Type.STRING, nullable: true },
                                    level: { type: Type.STRING, nullable: true },
                                    points: { type: Type.NUMBER },
                                    options: { type: Type.ARRAY, items: { type: Type.STRING }, nullable: true },
                                    correctAnswer: { type: Type.STRING, nullable: true },
                                    solution: { type: Type.STRING },
                                    subQuestions: {
                                        type: Type.ARRAY,
                                        nullable: true,
                                        items: {
                                            type: Type.OBJECT,
                                            properties: {
                                                text: { type: Type.STRING },
                                                correctAnswer: { type: Type.STRING },
                                                level: { type: Type.STRING, nullable: true }
                                            },
                                            required: ["text", "correctAnswer"]
                                        }
                                    }
                                },
                                required: ["type", "text", "points", "solution"]
                            }
                        }
                    }
                }),
                (status) => onProgress?.(status, 50)
            );

            if (onProgress) onProgress("Đang chuẩn hóa và xử lý câu hỏi...", 90);
            const textOutput = response.text || "[]";
            const rawData = safeJsonParse(textOutput, []);
            return processAIQuestions(Array.isArray(rawData) ? rawData : []);
        } catch (error: any) {
            throw new Error("AI không thể tạo đề từ PDF: " + formatAIError(error));
        }
    }

    // Trường hợp 2: Soạn đề mới qua Prompt
    // TỐI ƯU HÓA ĐẶC BIỆT: Nếu số câu lớn hoặc nhiều phần (P1, P2, P3), sinh tuần tự theo từng phần
    // Giúp: Tránh tràn token (token cutoff), giảm 3-5 lần thời gian chờ, không bị timeout, và có tiến trình trực quan!
    const p1 = Number(config.part1Count) || 0;
    const p2 = Number(config.part2Count) || 0;
    const p3 = Number(config.part3Count) || 0;
    const totalQs = p1 + p2 + p3;

    if (totalQs === 0) {
        throw new Error("Vui lòng cấu hình số lượng câu hỏi cần tạo lớn hơn 0.");
    }

    const allGenerated: Question[] = [];

    // Bước 1: Soạn Phần I (Trắc nghiệm 4 lựa chọn)
    if (p1 > 0) {
        if (onProgress) onProgress(`Bước 1/3: Đang soạn Phần I (${p1} câu trắc nghiệm 4 lựa chọn)...`, 15);
        
        const mcqPrompt = `Bạn là chuyên gia khảo thí THPT quốc gia môn Vật lý/Toán/Hóa theo chương trình GDPT 2018.
HÃY SOẠN ĐÚNG ${p1} CÂU HỎI TRẮC NGHIỆM 4 LỰA CHỌN (PHẦN I):
- Chủ đề: ${config.topic}
- Khối lớp: ${config.grade || '12'}
${matrixPrompt}

YÊU CẦU:
1. Mọi công thức LaTeX BẮT BUỘC nằm trong $...$.
2. Mỗi câu có đúng 4 phương án (options) không kèm nhãn A, B, C, D.
3. 'correctAnswer' là nội dung chính xác của phương án đúng.
4. 'solution': Lời giải chi tiết, rõ ràng từng bước.
5. 'points': 0.25 cho mỗi câu.
6. 'type': "mcq".
7. 'level': "B" (Nhận biết), "H" (Thông hiểu), "VD" (Vận dụng), hoặc "VDC" (Vận dụng cao).`;

        try {
            const resp = await callAIWithFallback((model) =>
                ai.models.generateContent({
                    model,
                    contents: mcqPrompt,
                    config: {
                        responseMimeType: "application/json",
                        responseSchema: {
                            type: Type.ARRAY,
                            items: {
                                type: Type.OBJECT,
                                properties: {
                                    type: { type: Type.STRING },
                                    text: { type: Type.STRING },
                                    level: { type: Type.STRING, nullable: true },
                                    points: { type: Type.NUMBER },
                                    options: { type: Type.ARRAY, items: { type: Type.STRING } },
                                    correctAnswer: { type: Type.STRING },
                                    solution: { type: Type.STRING }
                                },
                                required: ["type", "text", "options", "correctAnswer", "solution", "points"]
                            }
                        }
                    }
                }),
                (st) => onProgress?.(`Phần I: ${st}`, 25)
            );
            const raw = safeJsonParse(resp.text || "[]", []);
            const processed = processAIQuestions(Array.isArray(raw) ? raw : []).map(q => ({
                ...q,
                type: 'mcq' as const,
                points: q.points || 0.25
            }));
            allGenerated.push(...processed);
        } catch (err: any) {
            throw new Error(`Lỗi khi tạo Phần I (${p1} câu trắc nghiệm): ${formatAIError(err)}`);
        }
    }

    // Bước 2: Soạn Phần II (Trắc nghiệm Đúng/Sai)
    if (p2 > 0) {
        if (onProgress) onProgress(`Bước 2/3: Đang soạn Phần II (${p2} câu Đúng/Sai, mỗi câu 4 ý a-d)...`, 50);

        const tfPrompt = `Bạn là chuyên gia khảo thí THPT quốc gia môn Vật lý/Toán/Hóa theo GDPT 2018.
HÃY SOẠN ĐÚNG ${p2} CÂU HỎI TRẮC NGHIỆM ĐÚNG/SAI (PHẦN II):
- Chủ đề: ${config.topic}
- Khối lớp: ${config.grade || '12'}
${matrixPrompt}

YÊU CẦU ĐẶC BIỆT CHO PHẦN II:
1. Mọi công thức LaTeX BẮT BUỘC nằm trong $...$.
2. 'text': Phần dẫn chung (bối cảnh thí nghiệm, bài toán thực tiễn).
3. 'subQuestions': BẮT BUỘC có đúng 4 ý a, b, c, d. Mỗi ý có 'text' và 'correctAnswer' ("True" hoặc "False").
4. 'solution': Lời giải chi tiết giải thích rõ lý do từng ý a, b, c, d là Đúng hay Sai.
5. 'points': 1.0 cho mỗi câu.
6. 'type': "group-tf".`;

        try {
            const resp = await callAIWithFallback((model) =>
                ai.models.generateContent({
                    model,
                    contents: tfPrompt,
                    config: {
                        responseMimeType: "application/json",
                        responseSchema: {
                            type: Type.ARRAY,
                            items: {
                                type: Type.OBJECT,
                                properties: {
                                    type: { type: Type.STRING },
                                    text: { type: Type.STRING },
                                    level: { type: Type.STRING, nullable: true },
                                    points: { type: Type.NUMBER },
                                    solution: { type: Type.STRING },
                                    subQuestions: {
                                        type: Type.ARRAY,
                                        items: {
                                            type: Type.OBJECT,
                                            properties: {
                                                text: { type: Type.STRING },
                                                correctAnswer: { type: Type.STRING },
                                                level: { type: Type.STRING, nullable: true }
                                            },
                                            required: ["text", "correctAnswer"]
                                        }
                                    }
                                },
                                required: ["type", "text", "subQuestions", "solution", "points"]
                            }
                        }
                    }
                }),
                (st) => onProgress?.(`Phần II: ${st}`, 65)
            );
            const raw = safeJsonParse(resp.text || "[]", []);
            const processed = processAIQuestions(Array.isArray(raw) ? raw : []).map(q => ({
                ...q,
                type: 'group-tf' as const,
                points: q.points || 1.0
            }));
            allGenerated.push(...processed);
        } catch (err: any) {
            throw new Error(`Lỗi khi tạo Phần II (${p2} câu Đúng/Sai): ${formatAIError(err)}`);
        }
    }

    // Bước 3: Soạn Phần III (Trả lời ngắn)
    if (p3 > 0) {
        if (onProgress) onProgress(`Bước 3/3: Đang soạn Phần III (${p3} câu trả lời ngắn)...`, 80);

        const shortPrompt = `Bạn là chuyên gia khảo thí THPT quốc gia môn Vật lý/Toán/Hóa theo GDPT 2018.
HÃY SOẠN ĐÚNG ${p3} CÂU HỎI TRẢ LỜI NGẮN (PHẦN III):
- Chủ đề: ${config.topic}
- Khối lớp: ${config.grade || '12'}
${matrixPrompt}

YÊU CẦU:
1. Mọi công thức LaTeX BẮT BUỘC nằm trong $...$.
2. 'correctAnswer': Giá trị số hoặc biểu thức ngắn học sinh cần điền (VD: "12", "3.5", "-4").
3. 'solution': Các bước tính toán và biện luận chi tiết.
4. 'points': 0.25 cho mỗi câu.
5. 'type': "short".`;

        try {
            const resp = await callAIWithFallback((model) =>
                ai.models.generateContent({
                    model,
                    contents: shortPrompt,
                    config: {
                        responseMimeType: "application/json",
                        responseSchema: {
                            type: Type.ARRAY,
                            items: {
                                type: Type.OBJECT,
                                properties: {
                                    type: { type: Type.STRING },
                                    text: { type: Type.STRING },
                                    level: { type: Type.STRING, nullable: true },
                                    points: { type: Type.NUMBER },
                                    correctAnswer: { type: Type.STRING },
                                    solution: { type: Type.STRING }
                                },
                                required: ["type", "text", "correctAnswer", "solution", "points"]
                            }
                        }
                    }
                }),
                (st) => onProgress?.(`Phần III: ${st}`, 90)
            );
            const raw = safeJsonParse(resp.text || "[]", []);
            const processed = processAIQuestions(Array.isArray(raw) ? raw : []).map(q => ({
                ...q,
                type: 'short' as const,
                points: q.points || 0.25
            }));
            allGenerated.push(...processed);
        } catch (err: any) {
            throw new Error(`Lỗi khi tạo Phần III (${p3} câu trả lời ngắn): ${formatAIError(err)}`);
        }
    }

    if (onProgress) onProgress("Đang hoàn thiện đề thi và chuẩn hóa công thức...", 98);
    return allGenerated;
};

export const parseQuestionsFromPDF = async (base64Data: string, includeSolutions: boolean = true): Promise<Question[]> => {
  const ai = getAIClient();
  
  const modeInstruction = includeSolutions 
    ? `YÊU CẦU BÓC TÁCH ĐẦY ĐỦ (KÈM LỜI GIẢI CHI TIẾT):\n- Quét kỹ TOÀN BỘ tất cả các trang của tài liệu PDF từ trang đầu đến trang cuối cùng.\n- BẮT BUỘC TRÍCH XUẤT 100% ĐẦY ĐỦ TẤT CẢ các câu hỏi có trong tài liệu (ví dụ có 28 câu, 40 câu hay 50 câu thì phải trả về đủ 100% trong mảng JSON, tuyệt đối không được dừng lại giữa chừng hay chỉ bóc tách 8-9 câu).\n- Viết lời giải chi tiết, rõ ràng cho từng câu hỏi / từng ý Đúng-Sai.`
    : `YÊU CẦU BÓC TÁCH NHANH (CHỈ ĐÁP ÁN - KHÔNG GIẢI CHI TIẾT):\n- Quét kỹ TOÀN BỘ tất cả các trang của tài liệu PDF từ trang đầu đến trang cuối cùng.\n- BẮT BUỘC TRÍCH XUẤT 100% ĐẦY ĐỦ TẤT CẢ các câu hỏi có trong tài liệu (ví dụ 28, 40 hay 50 câu tuyệt đối không bỏ sót câu nào).\n- BẮT BUỘC ĐỂ TRƯỜNG 'solution': "" (để chuỗi rỗng), KHÔNG viết lời giải chi tiết để tiết kiệm tối đa dung lượng token và bóc tách siêu tốc trọn vẹn 100% đề thi.`;

  try {
    const response = await callAIWithFallback((model) => 
      ai.models.generateContent({
        model,
        contents: {
            parts: [
                { inlineData: { mimeType: "application/pdf", data: base64Data } },
                { text: `${EXTRACTION_INSTRUCTION}\n\n${modeInstruction}` }
            ]
        },
        config: { 
          responseMimeType: "application/json",
          maxOutputTokens: 32768,
          responseSchema: {
              type: Type.ARRAY,
              items: {
                  type: Type.OBJECT,
                  properties: {
                      type: { type: Type.STRING },
                      text: { type: Type.STRING },
                      context: { type: Type.STRING, nullable: true },
                      level: { type: Type.STRING, nullable: true },
                      points: { type: Type.NUMBER },
                      options: { type: Type.ARRAY, items: { type: Type.STRING }, nullable: true },
                      correctAnswer: { type: Type.STRING, nullable: true },
                      solution: { type: Type.STRING },
                      subQuestions: {
                          type: Type.ARRAY,
                          nullable: true,
                          items: {
                              type: Type.OBJECT,
                              properties: {
                                  text: { type: Type.STRING },
                                  correctAnswer: { type: Type.STRING },
                                  level: { type: Type.STRING, nullable: true }
                              },
                              required: ["text", "correctAnswer"]
                          }
                      }
                  },
                  required: ["type", "text"]
              }
          }
        }
      })
    , undefined, 120000);

    const textOutput = response.text || "[]";
    const rawData = safeJsonParse(textOutput, []);
    
    return processAIQuestions(Array.isArray(rawData) ? rawData : []);
  } catch (error: any) {
    throw new Error("Lỗi đọc PDF: " + formatAIError(error));
  }
};

export const parseQuestionsFromJSON = (input: string | any): { questions: Question[]; quizTitle?: string; grade?: Grade; category?: string; durationMinutes?: number } => {
    let parsed: any;
    if (typeof input === 'string') {
        try {
            parsed = safeJsonParse(input, null);
            if (!parsed) {
                throw new Error("Dữ liệu JSON không hợp lệ");
            }
        } catch (e: any) {
            throw new Error("Cấu trúc file hoặc chuỗi JSON không hợp lệ. Vui lòng kiểm tra lại cú pháp JSON!");
        }
    } else {
        parsed = input;
    }

    let rawQuestions: any[] = [];
    let quizTitle: string | undefined;
    let grade: Grade | undefined;
    let category: string | undefined;
    let durationMinutes: number | undefined;

    if (Array.isArray(parsed)) {
        rawQuestions = parsed;
    } else if (parsed && typeof parsed === 'object') {
        const infoObj = parsed.exam_info || parsed.info || parsed.metadata || parsed;
        
        if (infoObj.title || infoObj.quizTitle || infoObj.name || parsed.title || parsed.quizTitle || parsed.name) {
            quizTitle = infoObj.title || infoObj.quizTitle || infoObj.name || parsed.title || parsed.quizTitle || parsed.name;
        }
        if (infoObj.grade || parsed.grade) grade = String(infoObj.grade || parsed.grade) as Grade;
        if (infoObj.category || infoObj.subject || parsed.category || parsed.subject) category = infoObj.category || infoObj.subject || parsed.category || parsed.subject;
        
        const rawDur = infoObj.durationMinutes || infoObj.duration || infoObj.timeLimit || parsed.durationMinutes || parsed.duration || parsed.timeLimit;
        if (rawDur) {
            if (typeof rawDur === 'number') {
                durationMinutes = rawDur;
            } else if (typeof rawDur === 'string') {
                const match = rawDur.match(/\d+/);
                if (match) durationMinutes = parseInt(match[0], 10);
            }
        }

        // Extract questions from parts array or root questions arrays
        if (Array.isArray(parsed.parts)) {
            parsed.parts.forEach((part: any) => {
                if (Array.isArray(part.questions)) {
                    rawQuestions.push(...part.questions);
                } else if (Array.isArray(part.data)) {
                    rawQuestions.push(...part.data);
                } else if (Array.isArray(part.items)) {
                    rawQuestions.push(...part.items);
                }
            });
        }
        
        if (rawQuestions.length === 0) {
            if (Array.isArray(parsed.questions)) {
                rawQuestions = parsed.questions;
            } else if (Array.isArray(parsed.data)) {
                rawQuestions = parsed.data;
            } else if (Array.isArray(parsed.items)) {
                rawQuestions = parsed.items;
            } else if (parsed.quiz && Array.isArray(parsed.quiz.questions)) {
                rawQuestions = parsed.quiz.questions;
            } else {
                const possibleArray = Object.values(parsed).find(val => Array.isArray(val));
                if (possibleArray) {
                    rawQuestions = possibleArray as any[];
                }
            }
        }
    }

    if (!rawQuestions || rawQuestions.length === 0) {
        throw new Error("Không tìm thấy danh sách câu hỏi hợp lệ trong dữ liệu JSON!");
    }

    const normalizedRaw = rawQuestions.map((q: any) => {
        let typeStr = (q.type || q.qtype || q.questionType || q.question_type || '').toLowerCase().trim();
        let type = 'mcq';
        if (typeStr === 'mc' || typeStr === 'part1' || typeStr.includes('mcq') || typeStr.includes('trac_nghiem') || typeStr.includes('multiple')) {
            type = 'mcq';
        } else if (typeStr === 'tf' || typeStr === 'part2' || typeStr.includes('group') || typeStr.includes('dung_sai') || typeStr.includes('true_false')) {
            type = 'group-tf';
        } else if (typeStr === 'sa' || typeStr === 'part3' || typeStr.includes('short') || typeStr.includes('ngan') || typeStr.includes('tra_loi')) {
            type = 'short';
        } else {
            if (q.subQuestions || q.sub_questions || q.statements || q.y_con) {
                type = 'group-tf';
            } else if (q.options || q.choices || q.phuong_an) {
                type = 'mcq';
            } else {
                type = 'short';
            }
        }

        // Raw options: can be Array or Object (e.g. { "A": "...", "B": "..." })
        const rawOptions = q.options || q.choices || q.phuong_an || q.dap_an_lua_chon || q.answers;
        let optionsObj: Record<string, any> | null = null;
        let rawOptionsArray: any[] | null = null;

        if (Array.isArray(rawOptions)) {
            rawOptionsArray = rawOptions;
        } else if (rawOptions && typeof rawOptions === 'object') {
            optionsObj = rawOptions;
            rawOptionsArray = Object.values(rawOptions);
        }

        let subQuestions = q.subQuestions || q.sub_questions || q.statements || q.y_con;
        
        // Trường hợp câu hỏi Đúng/Sai (TF) mà danh sách mệnh đề nằm trong q.options
        if (type === 'group-tf' && !subQuestions && rawOptionsArray && Array.isArray(rawOptionsArray)) {
            subQuestions = rawOptionsArray;
        }

        if (Array.isArray(subQuestions)) {
            subQuestions = subQuestions.map((sq: any) => {
                let ans = sq.correctAnswer ?? sq.answer ?? sq.dap_an ?? sq.isTrue ?? sq.isCorrect ?? sq.correct ?? sq.correct_answer;
                if (ans === true || ans === 'True' || ans === 'true' || ans === 'Đ' || ans === 'Đúng' || ans === '1') {
                    ans = 'True';
                } else {
                    ans = 'False';
                }
                const sqText = sq.text || sq.content || sq.noi_dung || sq.question || '';
                const sqRawLevel = sq.level ?? sq.muc_do ?? sq.mucdo ?? sq.mucDo ?? sq.do_kho ?? sq.dokho ?? sq.doKho ?? sq.difficulty ?? sq.bloom ?? sq.bloomLevel ?? sq.level_code ?? sq.cognitiveLevel ?? sq.cognitive_level ?? sq.rank ?? sq.phan_loai ?? sq.phanLoai ?? sq.tier ?? sq.grade_level;
                const sqLevel = normalizeLevel(sqRawLevel);
                return {
                    text: sqText.replace(/\\\(|\\\)/g, '$').replace(/\\\[|\\\]/g, '$$'),
                    correctAnswer: ans,
                    level: sqLevel
                };
            });
        }

        let rawCorrectVal = q.correct_answer ?? q.correctAnswer ?? q.answer ?? q.correct ?? q.dap_an_dung ?? q.dap_an ?? q.correctOptionIndex ?? q.correct_option_index ?? q.correctIndex ?? q.correct_index ?? q.answerIndex;

        let options: string[] | undefined = undefined;
        let correctAnswer = '';

        if (type === 'mcq' && rawOptionsArray) {
            options = rawOptionsArray.map((opt: any) => {
                const str = typeof opt === 'string' ? opt : (opt.text || opt.content || opt.label || String(opt));
                return str.replace(/\\\(|\\\)/g, '$').replace(/\\\[|\\\]/g, '$$');
            });

            // 1. Tìm trong thuộc tính isCorrect của option object
            const correctObj = rawOptionsArray.find((opt: any) => typeof opt === 'object' && (opt.isCorrect === true || opt.is_correct === true || opt.correct === true));
            if (correctObj) {
                const str = typeof correctObj === 'string' ? correctObj : (correctObj.text || correctObj.content || correctObj.label || String(correctObj));
                correctAnswer = str.replace(/\\\(|\\\)/g, '$').replace(/\\\[|\\\]/g, '$$');
            } else if (rawCorrectVal !== undefined && rawCorrectVal !== null && rawCorrectVal !== '') {
                // 2. Nếu optionsObj dạng { "A": "...", "B": "..." } và rawCorrectVal = "A" hay "D"
                if (optionsObj && typeof rawCorrectVal === 'string' && optionsObj[rawCorrectVal.trim()] !== undefined) {
                    const matchedVal = optionsObj[rawCorrectVal.trim()];
                    const str = typeof matchedVal === 'string' ? matchedVal : (matchedVal.text || matchedVal.content || String(matchedVal));
                    correctAnswer = str.replace(/\\\(|\\\)/g, '$').replace(/\\\[|\\\]/g, '$$');
                } else if (typeof rawCorrectVal === 'number') {
                    if (rawCorrectVal >= 0 && rawCorrectVal < options.length) {
                        correctAnswer = options[rawCorrectVal];
                    } else {
                        correctAnswer = String(rawCorrectVal);
                    }
                } else if (typeof rawCorrectVal === 'string') {
                    const trimmed = rawCorrectVal.trim();
                    if (/^\d+$/.test(trimmed)) {
                        const idx = parseInt(trimmed, 10);
                        if (idx >= 0 && idx < options.length) {
                            correctAnswer = options[idx];
                        } else {
                            correctAnswer = trimmed;
                        }
                    } else if (/^[A-Da-d][\.\:\s]*$/.test(trimmed)) {
                        const letter = trimmed.charAt(0).toUpperCase();
                        const idx = letter.charCodeAt(0) - 65;
                        if (idx >= 0 && idx < options.length) {
                            correctAnswer = options[idx];
                        } else {
                            correctAnswer = trimmed;
                        }
                    } else {
                        correctAnswer = trimmed;
                    }
                }
            }
        } else {
            if (rawCorrectVal !== undefined && rawCorrectVal !== null) {
                correctAnswer = String(rawCorrectVal).trim();
            }
        }

        // Question context & text:
        const contextStr = normalizeHtmlBreaks(q.context || q.loi_dan || q.dan_nhap || q.doan_van || q.bai_doc || '');
        const mainTextStr = normalizeHtmlBreaks(q.text || q.question || q.content || q.cau_hoi || q.title || '');

        const rawSolution = normalizeHtmlBreaks(q.solution || q.explanation || q.loi_giai || q.huong_dan_giai || q.guide || '');
        const rawLevel = q.level ?? q.muc_do ?? q.mucdo ?? q.mucDo ?? q.do_kho ?? q.dokho ?? q.doKho ?? q.difficulty ?? q.bloom ?? q.bloomLevel ?? q.level_code ?? q.cognitiveLevel ?? q.cognitive_level ?? q.rank ?? q.phan_loai ?? q.phanLoai ?? q.tier ?? q.grade_level;

        // Trích xuất chương học và ảnh đính kèm từ file JSON nếu có
        const rawChapterName = q.chapterName || q.chapter || q.chuong || q.ten_chuong || q.tenChuong || q.chapter_name || q.quizCategory || q.category;
        const rawChapterId = q.chapterId || q.chapter_id;
        const rawImageCandidate = q.imageUrl ?? q.image_url ?? q.image ?? q.img ?? q.imgUrl ?? q.img_url ?? q.imageBase64 ?? q.image_base64 ?? q.sBase64 ?? q.sbase64 ?? q.base64;

        return {
            ...q,
            type,
            level: normalizeLevel(rawLevel),
            chapterName: rawChapterName ? String(rawChapterName).trim() : undefined,
            chapterId: rawChapterId ? String(rawChapterId).trim() : undefined,
            imageUrl: sanitizeImageUrl(rawImageCandidate),
            context: contextStr ? contextStr.replace(/\\\(|\\\)/g, '$').replace(/\\\[|\\\]/g, '$$') : undefined,
            text: mainTextStr.replace(/\\\(|\\\)/g, '$').replace(/\\\[|\\\]/g, '$$'),
            options: type === 'mcq' ? options : undefined,
            correctAnswer: typeof correctAnswer === 'string' ? normalizeHtmlBreaks(correctAnswer).replace(/\\\(|\\\)/g, '$').replace(/\\\[|\\\]/g, '$$') : String(correctAnswer),
            solution: rawSolution.replace(/\\\(|\\\)/g, '$').replace(/\\\[|\\\]/g, '$$'),
            points: q.points || q.score || q.diem || (type === 'group-tf' ? 1.0 : 0.25),
            subQuestions: type === 'group-tf' ? subQuestions : undefined
        };
    });

    const questions = processAIQuestions(normalizedRaw);

    return {
        questions,
        quizTitle,
        grade,
        category,
        durationMinutes
    };
};

/**
 * Tách văn bản đề thi thành các lô (batch) hợp lý nhằm giảm tối đa số lượt gọi API
 * mà vẫn đảm bảo đủ token đầu ra cho toàn bộ câu hỏi.
 */
export const splitTextIntoBatches = (rawText: string, targetBatchSize: number = 25): string[] => {
    const text = rawText.trim();
    if (!text) return [];

    // Đếm nhanh số câu hỏi trong toàn bộ văn bản: nếu vừa 1 lô thì gửi 1 lần duy nhất
    // (tránh cắt vụn PHẦN I, II, III thành 3-5 request riêng làm tốn quota gấp bội)
    const allQMatches = text.match(/(?:^|\n)(?:Câu|CÂU|Bài|BÀI|Question|QUESTION)\s*\d+[\.\:\-\/\s]/g);
    if (allQMatches && allQMatches.length <= targetBatchSize && text.length <= 16000) {
        return [text];
    }

    // Nếu dài hơn targetBatchSize, ưu tiên tách đều theo ranh giới câu hỏi trên toàn văn bản
    const byQuestions = splitSingleSectionByQuestions(text, targetBatchSize);
    if (byQuestions.length > 1) {
        return byQuestions;
    }

    // Dự phòng nếu có nhiều PHẦN dài
    const partPattern = /(?:^|\n)(?=(?:PHẦN|Phần|PART|Part|CHỦ ĐỀ|Chủ đề)\s+(?:[I|V|X\d]+|\d+)[:.\s])/;
    const rawParts = text.split(partPattern).map(p => p.trim()).filter(Boolean);

    if (rawParts.length >= 2 && rawParts.length <= 10) {
        const allBatches: string[] = [];
        for (const part of rawParts) {
            const subBatches = splitSingleSectionByQuestions(part, targetBatchSize);
            allBatches.push(...subBatches);
        }
        if (allBatches.length > 0) return allBatches;
    }

    return [text];
};

const splitSingleSectionByQuestions = (sectionText: string, targetBatchSize: number = 14): string[] => {
    const text = sectionText.trim();
    if (!text) return [];

    // Nhận diện ranh giới câu hỏi: "Câu 1:", "Câu 1.", "Bài 1:", "Question 1:"
    const qBoundaryRegex = /(?:^|\n)(?=(?:Câu|CÂU|Bài|BÀI|Question|QUESTION)\s*\d+[\.\:\-\/\s])/;
    const rawItems = text.split(qBoundaryRegex).map(item => item.trim()).filter(Boolean);

    // Nếu nhận diện được từ 3 câu hỏi trở lên
    if (rawItems.length >= 3) {
        const batches: string[] = [];
        for (let i = 0; i < rawItems.length; i += targetBatchSize) {
            const batchQuestions = rawItems.slice(i, i + targetBatchSize);
            batches.push(batchQuestions.join('\n\n'));
        }
        return batches;
    }

    // Thử tách theo mẫu số thứ tự: 1., 2., 3. ở đầu dòng
    const numBoundaryRegex = /(?:^|\n)(?=\d+[\.\:\)]\s+[A-ZÀ-Ỹa-z])/;
    const numItems = text.split(numBoundaryRegex).map(item => item.trim()).filter(Boolean);
    if (numItems.length >= 4) {
        const batches: string[] = [];
        for (let i = 0; i < numItems.length; i += targetBatchSize) {
            const batchQuestions = numItems.slice(i, i + targetBatchSize);
            batches.push(batchQuestions.join('\n\n'));
        }
        return batches;
    }

    // Nếu văn bản dài mà không có đánh số rõ ràng (> 4500 ký tự), chia theo đoạn
    if (text.length > 4500) {
        const paragraphs = text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
        const batches: string[] = [];
        let current = '';
        for (const p of paragraphs) {
            if (current.length + p.length > 3000 && current.length > 0) {
                batches.push(current);
                current = p;
            } else {
                current = current ? current + '\n\n' + p : p;
            }
        }
        if (current) batches.push(current);
        return batches.length > 0 ? batches : [text];
    }

    return [text];
};

export const parseQuestionsFromText = async (rawText: string, includeSolutions: boolean = true): Promise<Question[]> => {
    const ai = getAIClient();
    const batchSize = includeSolutions ? 20 : 32;
    const batches = splitTextIntoBatches(rawText, batchSize);

    // Schema chung cho từng lô bóc tách
    const batchSchema = {
        type: Type.ARRAY,
        items: {
            type: Type.OBJECT,
            properties: {
                type: { type: Type.STRING },
                text: { type: Type.STRING },
                context: { type: Type.STRING, nullable: true },
                level: { type: Type.STRING, nullable: true },
                points: { type: Type.NUMBER },
                options: { type: Type.ARRAY, items: { type: Type.STRING }, nullable: true },
                correctAnswer: { type: Type.STRING, nullable: true },
                imageUrl: { type: Type.STRING, nullable: true },
                solution: { type: Type.STRING },
                subQuestions: {
                    type: Type.ARRAY,
                    nullable: true,
                    items: {
                        type: Type.OBJECT,
                        properties: {
                            text: { type: Type.STRING },
                            correctAnswer: { type: Type.STRING },
                            level: { type: Type.STRING, nullable: true }
                        },
                        required: ["text", "correctAnswer"]
                    }
                }
            },
            required: ["type", "text"]
        }
    };

    const modeInstruction = includeSolutions 
        ? `BẮT BUỘC TRÍCH XUẤT 100% TẤT CẢ CÁC CÂU HỎI KÈM LỜI GIẢI CHI TIẾT (solution).`
        : `CHẾ ĐỘ BÓC TÁCH NHANH (CHỈ ĐÁP ÁN - KHÔNG GIẢI CHI TIẾT): BẮT BUỘC TRÍCH XUẤT 100% TẤT CẢ CÁC CÂU HỎI. Để trường 'solution': "" (chuỗi rỗng), KHÔNG viết lời giải để tăng tốc tối đa.`;

    const processSingleBatchWithRetry = async (batchText: string, batchIndex: number, totalBatches: number): Promise<any[]> => {
        const prompt = `${EXTRACTION_INSTRUCTION}

${modeInstruction}

${totalBatches > 1 ? `[ĐOẠN TRÍCH XUẤT ${batchIndex + 1}/${totalBatches}] - BẮT BUỘC TRÍCH XUẤT 100% TẤT CẢ CÁC CÂU HỎI TRONG ĐOẠN NÀY:\n` : 'NỘI DUNG ĐỀ THI CẦN TRÍCH XUẤT:\n'}${batchText}`;

        let lastErr: any = null;
        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                const response = await callAIWithFallback((model) => 
                    ai.models.generateContent({
                        model,
                        contents: prompt,
                        config: {
                            responseMimeType: "application/json",
                            maxOutputTokens: 32768,
                            responseSchema: batchSchema
                        }
                    })
                , undefined, 90000);

                const textOutput = response.text || "[]";
                const parsed = safeJsonParse(textOutput, []);
                return Array.isArray(parsed) ? parsed : [];
            } catch (err: any) {
                lastErr = err;
                console.warn(`Lô ${batchIndex + 1} thử lần ${attempt} thất bại:`, err);
                // Nếu là lỗi hết quota / key sai thì dừng ngay, không retry đốt thêm lượt
                if (isFatalAIError(err)) {
                    throw err;
                }
                if (attempt < 2) {
                    await new Promise(res => setTimeout(res, 800));
                }
            }
        }
        throw lastErr;
    };

    try {
        if (batches.length <= 1) {
            const rawData = await processSingleBatchWithRetry(batches[0] || rawText, 0, 1);
            return processAIQuestions(rawData);
        }

        // Xử lý tuần tự có khoảng nghỉ 250ms để ngăn chặn triệt để 429 Rate Limit
        const allRawItems: any[] = [];
        for (let i = 0; i < batches.length; i++) {
            if (i > 0) {
                await new Promise(res => setTimeout(res, 250));
            }
            try {
                const res = await processSingleBatchWithRetry(batches[i], i, batches.length);
                if (Array.isArray(res)) {
                    allRawItems.push(...res);
                }
            } catch (batchErr: any) {
                console.error(`Lỗi lô ${i + 1}/${batches.length}:`, batchErr);
                if (isFatalAIError(batchErr)) {
                    if (allRawItems.length === 0) throw batchErr;
                    break;
                }
                if (allRawItems.length === 0 && i === batches.length - 1) {
                    throw batchErr;
                }
            }
        }

        if (allRawItems.length === 0) {
            throw new Error("Không thể bóc tách câu hỏi từ văn bản. Vui lòng kiểm tra lại văn bản đầu vào.");
        }

        return processAIQuestions(allRawItems);
    } catch (error: any) {
        throw new Error("Lỗi bóc tách văn bản: " + formatAIError(error));
    }
};

/**
 * AI tự động đọc nội dung câu hỏi và gán vào Chương học phù hợp nhất
 * Hỗ trợ chia nhỏ lô câu hỏi (chunks) để xử lý nhanh và tránh lỗi quá tải
 */
export const autoCategorizeChaptersWithAI = async (
    questions: Question[],
    chapters: { id: string; name: string }[]
): Promise<{ id: string; chapterId?: string; chapterName: string }[]> => {
    if (!questions || questions.length === 0 || !chapters || chapters.length === 0) {
        return [];
    }
    const ai = getAIClient();
    
    const chapterListText = chapters.map((c, idx) => `${idx + 1}. [Mã: "${c.id}"] - Tên chương: "${c.name}"`).join('\n');
    
    // Chia câu hỏi thành các lô nhỏ tối đa 25 câu/lô và xử lý tuần tự để tránh nghẽn rate limit
    const CHUNK_SIZE = 25;
    const chunks: Question[][] = [];
    for (let i = 0; i < questions.length; i += CHUNK_SIZE) {
        chunks.push(questions.slice(i, i + CHUNK_SIZE));
    }

    const processChunk = async (chunkQuestions: Question[]) => {
        const questionsPayload = chunkQuestions.map((q, idx) => ({
            id: q.id,
            index: idx + 1,
            text: (q.text || '').slice(0, 300)
        }));

        const prompt = `Bạn là chuyên gia giáo dục và giáo viên Vật lý THPT giàu kinh nghiệm theo chương trình GDPT 2018.
DƯỚI ĐÂY LÀ DANH SÁCH CÁC CHƯƠNG HỌC:
${chapterListText}

DƯỚI ĐÂY LÀ DANH SÁCH CÂU HỎI CẦN PHÂN LOẠI:
${JSON.stringify(questionsPayload, null, 2)}

NHIỆM VỤ:
1. Đọc kỹ nội dung kiến thức, công thức và chủ đề của từng câu hỏi.
2. Xác định câu hỏi đó thuộc CHƯƠNG HỌC nào phù hợp nhất trong danh sách các chương trên.
3. Chỉ chọn chính xác tên chương và mã chương có trong danh sách trên.
4. Trả về mảng JSON thuần túy (không kèm giải thích):
[
  { "id": "id_câu_hỏi", "chapterId": "mã_chương", "chapterName": "tên_chương_chính_xác" }
]
`;

        const response = await callAIWithFallback((model) => 
            ai.models.generateContent({
                model,
                contents: prompt,
                config: {
                    responseMimeType: "application/json",
                    responseSchema: {
                        type: Type.ARRAY,
                        items: {
                            type: Type.OBJECT,
                            properties: {
                                id: { type: Type.STRING },
                                chapterId: { type: Type.STRING },
                                chapterName: { type: Type.STRING }
                            },
                            required: ["id", "chapterName"]
                        }
                    }
                }
            })
        );

        const textOutput = response.text || "[]";
        const result = safeJsonParse(textOutput, []);
        return Array.isArray(result) ? result : [];
    };

    try {
        const chunkResults: any[] = [];
        for (const chunk of chunks) {
            const res = await processChunk(chunk);
            chunkResults.push(res);
        }
        return chunkResults.flat();
    } catch (err: any) {
        console.error("Lỗi AI phân loại chương:", err);
        throw new Error("Không thể phân loại chương bằng AI: " + formatAIError(err));
    }
};

/**
 * AI tự động tạo bổ sung câu hỏi cho một Chương và Mức độ cụ thể khi Ngân hàng câu hỏi bị thiếu
 */
export const generateMissingQuestionsForChapter = async (
    grade: string,
    chapterName: string,
    level: 'B' | 'H' | 'VD' | 'VDC',
    count: number,
    existingSampleTexts: string[] = [],
    questionType: QuestionType = 'mcq'
): Promise<Question[]> => {
    if (count <= 0) return [];
    const ai = getAIClient();

    const levelTextMap: Record<string, string> = {
        'B': 'Nhận biết (dễ, kiểm tra định nghĩa, công thức cơ bản)',
        'H': 'Thông hiểu (trung bình, giải thích hiện tượng, biến đổi công thức đơn giản)',
        'VD': 'Vận dụng (bài tập tính toán, áp dụng công thức 1-2 bước)',
        'VDC': 'Vận dụng cao (bài toán thực tiễn, phân tích đồ thị, bài toán tổng hợp nhiều bước)'
    };

    const levelName = levelTextMap[level] || 'Thông hiểu';

    let typePromptDesc = '';
    let jsonFormatDesc = '';

    if (questionType === 'group-tf') {
        typePromptDesc = `Dạng câu hỏi: Trắc nghiệm Đúng / Sai (Phần II cấu trúc Bộ GD&ĐT 2025/2018).
Mỗi câu hỏi có 1 phần dẫn chung (text) và đúng 4 ý con a, b, c, d (subQuestions), mỗi ý chỉ định correctAnswer là 'True' hoặc 'False'.`;
        jsonFormatDesc = `[
  {
    "type": "group-tf",
    "text": "Lời dẫn hoặc bối cảnh thí nghiệm/bài toán...",
    "level": "${level}",
    "subQuestions": [
      { "text": "Ý a...", "correctAnswer": "True" },
      { "text": "Ý b...", "correctAnswer": "False" },
      { "text": "Ý c...", "correctAnswer": "True" },
      { "text": "Ý d...", "correctAnswer": "False" }
    ],
    "solution": "Lời giải chi tiết từng ý a, b, c, d...",
    "chapterName": "${chapterName}"
  }
]`;
    } else if (questionType === 'short') {
        typePromptDesc = `Dạng câu hỏi: Trắc nghiệm Trả lời ngắn (Phần III cấu trúc Bộ GD&ĐT 2025/2018).
Học sinh phải điền đáp án số hoặc kết quả ngắn gọn vào ô (correctAnswer là giá trị số, ví dụ "15" hoặc "2.5" hoặc "-4").`;
        jsonFormatDesc = `[
  {
    "type": "short",
    "text": "Nội dung bài toán yêu cầu tìm giá trị đại lượng...",
    "level": "${level}",
    "correctAnswer": "12.5",
    "solution": "Lời giải chi tiết các bước tính toán...",
    "chapterName": "${chapterName}"
  }
]`;
    } else {
        typePromptDesc = `Dạng câu hỏi: Trắc nghiệm 4 lựa chọn A, B, C, D (Phần I cấu trúc Bộ GD&ĐT).
Có đúng 4 phương án A, B, C, D, chỉ có duy nhất 1 phương án đúng.`;
        jsonFormatDesc = `[
  {
    "type": "mcq",
    "text": "Nội dung câu hỏi...",
    "level": "${level}",
    "options": ["A. ...", "B. ...", "C. ...", "D. ..."],
    "correctAnswer": "A",
    "solution": "Lời giải chi tiết...",
    "chapterName": "${chapterName}"
  }
]`;
    }

    const prompt = `Bạn là giáo viên chuyên gia Vật lý THPT Việt Nam theo chương trình GDPT 2018.
HÃY SOẠN ĐÚNG ${count} CÂU HỎI VẬT LÝ VỚI YÊU CẦU:
- Khối lớp: Lớp ${grade}
- Chương kiến thức: ${chapterName}
- ${typePromptDesc}
- Mức độ nhận thức: ${levelName} (Mã: "${level}")
- Yêu cầu kỹ thuật:
  1. Sử dụng ký hiệu công thức LaTeX chuẩn đặt trong dấu $...$ (VD: $v = \\omega A$, $\\lambda = \\frac{v}{f}$).
  2. Có đáp án chính xác rõ ràng và lời giải chi tiết, chuẩn xác về mặt khoa học.
  3. Tránh trùng lặp với các câu hỏi sau: ${JSON.stringify(existingSampleTexts.slice(0, 5))}

TRẢ VỀ MẢNG JSON CẤU TRÚC:
${jsonFormatDesc}`;

    try {
        const response = await callAIWithFallback((model) => 
            ai.models.generateContent({
                model,
                contents: prompt,
                config: {
                    responseMimeType: "application/json"
                }
            })
        );

        const textOutput = response.text || "[]";
        const rawData = safeJsonParse(textOutput, []);
        const processed = processAIQuestions(Array.isArray(rawData) ? rawData : []);
        return processed.map(q => ({
            ...q,
            type: questionType,
            chapterName: chapterName,
            level: level,
            quizGrade: grade as Grade
        }));
    } catch (err: any) {
        console.error("Lỗi AI sinh bù câu hỏi cho ma trận:", err);
        throw new Error("Không thể soạn bù bằng AI: " + formatAIError(err));
    }
};

/**
 * AI tự động quét và phân loại mức độ nhận thức (B, H, VD, VDC) cho danh sách câu hỏi chưa phân loại
 */
export const autoClassifyLevelsWithAI = async (
    questions: Question[],
    grade?: string
): Promise<{ id: string; level: QuestionLevel; subQuestions?: { id?: string; level: QuestionLevel }[] }[]> => {
    if (!questions || questions.length === 0) return [];
    const ai = getAIClient();

    const CHUNK_SIZE = 25;
    const chunks: Question[][] = [];
    for (let i = 0; i < questions.length; i += CHUNK_SIZE) {
        chunks.push(questions.slice(i, i + CHUNK_SIZE));
    }

    const processChunk = async (chunkQuestions: Question[]) => {
        const questionsPayload = chunkQuestions.map((q, idx) => ({
            id: q.id,
            index: idx + 1,
            type: q.type,
            text: q.text,
            options: q.options,
            correctAnswer: q.correctAnswer,
            subQuestions: q.subQuestions?.map(sq => ({ id: sq.id, text: sq.text, correctAnswer: sq.correctAnswer }))
        }));

        const prompt = `Bạn là chuyên gia khảo thí và giáo viên Vật lý/KHTN THPT giàu kinh nghiệm theo chương trình GDPT 2018 ${grade ? `(Khối ${grade})` : ''}.
NHIỆM VỤ: Đọc kỹ từng câu hỏi và phân loại chính xác MỨC ĐỘ NHẬN THỨC (level: "B" | "H" | "VD" | "VDC").

QUY TẮC ĐÁNH GIÁ MỨC ĐỘ:
1. "B" (Biết / Nhận biết): Nhận diện định nghĩa, khái niệm, công thức, đơn vị, định luật trực tiếp; bài toán áp dụng công thức 1 bước không cần biến đổi.
2. "H" (Hiểu / Thông hiểu): Hiểu bản chất vật lý/khoa học, giải thích hiện tượng, đọc đồ thị/bảng số liệu đơn giản, tính toán 1-2 bước cơ bản.
3. "VD" (Vận dụng): Tổng hợp kiến thức, liên hệ thực tiễn, tính toán nhiều bước, biến đổi công thức trung bình.
4. "VDC" (Vận dụng cao): Bài toán cực trị, đồ thị biến thiên phức tạp, bài toán phân hóa điểm 9-10, tích hợp liên chương hoặc tình huống thực nghiệm sáng tạo.

ĐỐI VỚI CÂU HỎI ĐÚNG/SAI (group-tf):
- Phân loại mức độ cho câu hỏi chung ('level').
- BẮT BUỘC phân loại mức độ cho từng ý con (a, b, c, d) trong mảng 'subQuestions' ("B", "H", "VD", "VDC").

DANH SÁCH CÂU HỎI CẦN PHÂN MỨC ĐỘ:
${JSON.stringify(questionsPayload, null, 2)}

TRẢ VỀ MẢNG JSON THUẦN TÚY:
[
  {
    "id": "id_câu_hỏi",
    "level": "B" | "H" | "VD" | "VDC",
    "subQuestions": [
      { "id": "id_ý_con", "level": "B" | "H" | "VD" | "VDC" }
    ]
  }
]`;

        const response = await callAIWithFallback((model) => 
            ai.models.generateContent({
                model,
                contents: prompt,
                config: {
                    responseMimeType: "application/json",
                    responseSchema: {
                        type: Type.ARRAY,
                        items: {
                            type: Type.OBJECT,
                            properties: {
                                id: { type: Type.STRING },
                                level: { type: Type.STRING },
                                subQuestions: {
                                    type: Type.ARRAY,
                                    nullable: true,
                                    items: {
                                        type: Type.OBJECT,
                                        properties: {
                                            id: { type: Type.STRING },
                                            level: { type: Type.STRING }
                                        },
                                        required: ["level"]
                                    }
                                }
                            },
                            required: ["id", "level"]
                        }
                    }
                }
            })
        );

        const textOutput = response.text || "[]";
        const result = safeJsonParse(textOutput, []);
        return Array.isArray(result) ? result.map((item: any) => ({
            id: item.id,
            level: normalizeLevel(item.level) || 'H',
            subQuestions: Array.isArray(item.subQuestions) ? item.subQuestions.map((sq: any) => ({
                id: sq.id,
                level: normalizeLevel(sq.level) || 'H'
            })) : undefined
        })) : [];
    };

    try {
        const chunkResults: any[] = [];
        for (const chunk of chunks) {
            const res = await processChunk(chunk);
            chunkResults.push(res);
        }
        return chunkResults.flat();
    } catch (err: any) {
        console.error("Lỗi AI phân mức độ:", err);
        throw new Error("Không thể phân loại mức độ bằng AI: " + formatAIError(err));
    }
};

/**
 * AI tự động tạo lời giải chi tiết (chuẩn sư phạm, định dạng LaTeX $...$) cho một câu hỏi
 */
export const generateSolutionForQuestionWithAI = async (
    question: Question,
    grade?: string
): Promise<string> => {
    const ai = getAIClient();

    let questionDetail = '';
    if (question.type === 'mcq') {
        const optionsText = (question.options || []).map((opt, i) => `${String.fromCharCode(65 + i)}. ${opt}`).join('\n');
        questionDetail = `Dạng: Trắc nghiệm 4 lựa chọn (MCQ)
Nội dung câu hỏi: ${question.text}
${optionsText}
Đáp án đúng đã chọn: ${question.correctAnswer || '(Chưa có đáp án cụ thể)'}`;
    } else if (question.type === 'group-tf') {
        const subText = (question.subQuestions || []).map((sq, i) => `${String.fromCharCode(97 + i)}) ${sq.text} [Đáp án: ${sq.correctAnswer === 'True' ? 'ĐÚNG' : 'SAI'}]`).join('\n');
        questionDetail = `Dạng: Trắc nghiệm Đúng/Sai (Group-TF)
Lời dẫn chung: ${question.text}
Các ý mệnh đề:
${subText}`;
    } else {
        questionDetail = `Dạng: Trả lời ngắn (Short answer)
Nội dung câu hỏi: ${question.text}
Đáp số đúng: ${question.correctAnswer || '(Chưa có)'}`;
    }

    const prompt = `Bạn là giáo viên Vật lý/KHTN THPT giàu kinh nghiệm sư phạm ${grade ? `(Lớp ${grade})` : ''}.
NHIỆM VỤ: Hãy viết HƯỚNG DẪN GIẢI CHI TIẾT, CHUẨN XÁC, DỄ HIỂU cho câu hỏi sau.

THÔNG TIN CÂU HỎI:
${questionDetail}

QUY TẮC BẮT BUỘC KHI TRÌNH BÀY LỜI GIẢI:
1. Mọi công thức, ký hiệu toán học/vật lý, đại lượng, đơn vị BẮT BUỘC phải đặt trong cặp dấu $...$ (Ví dụ: $v = \\omega A$, $T = 2\\pi\\sqrt{\\frac{m}{k}}$, $g = 10\\text{ m/s}^2$).
2. Trình bày rõ ràng, mạch lạc các bước: Phương pháp giải / Phân tích hiện tượng -> Công thức áp dụng -> Biến đổi và thay số -> Kết luận đáp án.
3. Đối với câu trắc nghiệm Đúng/Sai (Group-TF): BẮT BUỘC giải thích chi tiết cho từng ý a), b), c), d) theo mẫu:
   a) [Đúng/Sai]: Vì [Giải thích chi tiết có công thức LaTeX]
   b) [Đúng/Sai]: Vì [Giải thích chi tiết có công thức LaTeX]
   c) [Đúng/Sai]: Vì [Giải thích chi tiết có công thức LaTeX]
   d) [Đúng/Sai]: Vì [Giải thích chi tiết có công thức LaTeX]
4. Đối với câu trắc nghiệm 4 lựa chọn (MCQ): Nêu rõ lập luận dẫn đến đáp án đúng.
5. Chỉ trả về nội dung văn bản lời giải trực tiếp (bằng tiếng Việt), không kèm lời mở đầu/kết thúc xã giao, không bọc trong dấu nháy JSON.`;

    try {
        const response = await callAIWithFallback((model) =>
            ai.models.generateContent({
                model,
                contents: prompt
            })
        );
        return (response.text || "").trim();
    } catch (err: any) {
        console.error("Lỗi AI tạo lời giải:", err);
        throw new Error("Không thể tạo lời giải bằng AI: " + formatAIError(err));
    }
};

/**
 * AI tự động giải hàng loạt cho danh sách các câu hỏi chưa có lời giải
 */
export const batchGenerateSolutionsWithAI = async (
    questions: Question[],
    grade?: string
): Promise<{ id: string; solution: string }[]> => {
    if (!questions || questions.length === 0) return [];
    const ai = getAIClient();

    const CHUNK_SIZE = 6;
    const chunks: Question[][] = [];
    for (let i = 0; i < questions.length; i += CHUNK_SIZE) {
        chunks.push(questions.slice(i, i + CHUNK_SIZE));
    }

    const processChunk = async (chunkQuestions: Question[]) => {
        const questionsPayload = chunkQuestions.map((q, idx) => ({
            id: q.id,
            index: idx + 1,
            type: q.type,
            text: q.text,
            options: q.options,
            correctAnswer: q.correctAnswer,
            subQuestions: q.subQuestions?.map(sq => ({ id: sq.id, text: sq.text, correctAnswer: sq.correctAnswer }))
        }));

        const prompt = `Bạn là giáo viên chuyên gia Vật lý THPT Việt Nam ${grade ? `(Lớp ${grade})` : ''}.
NHIỆM VỤ: Viết lời giải chi tiết chuẩn sư phạm (với công thức LaTeX nằm trong $...$) cho từng câu hỏi sau.

YÊU CẦU:
1. Mọi công thức, ký hiệu toán/lý phải đặt trong cặp dấu $...$.
2. Với câu trắc nghiệm Đúng/Sai: Giải thích chi tiết cho từng ý a), b), c), d).
3. Với câu trắc nghiệm MCQ: Giải thích vì sao đáp án đúng được chọn.
4. Với câu trả lời ngắn: Nêu công thức, thế số và ra kết quả.

DANH SÁCH CÂU HỎI CẦN GIẢI:
${JSON.stringify(questionsPayload, null, 2)}

TRẢ VỀ MẢNG JSON:
[
  {
    "id": "id_câu_hỏi",
    "solution": "Nội dung lời giải chi tiết..."
  }
]`;

        const response = await callAIWithFallback((model) =>
            ai.models.generateContent({
                model,
                contents: prompt,
                config: {
                    responseMimeType: "application/json",
                    responseSchema: {
                        type: Type.ARRAY,
                        items: {
                            type: Type.OBJECT,
                            properties: {
                                id: { type: Type.STRING },
                                solution: { type: Type.STRING }
                            },
                            required: ["id", "solution"]
                        }
                    }
                }
            })
        );

        const textOutput = response.text || "[]";
        const result = JSON.parse(cleanJsonString(textOutput));
        return Array.isArray(result) ? result : [];
    };

    try {
        const chunkResults = await Promise.all(chunks.map(chunk => processChunk(chunk)));
        return chunkResults.flat();
    } catch (err: any) {
        console.error("Lỗi AI giải hàng loạt:", err);
        throw new Error("Không thể giải hàng loạt bằng AI: " + formatAIError(err));
    }
};

