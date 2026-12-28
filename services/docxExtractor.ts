import JSZip from 'jszip';
import { Question } from '../types';
import { uploadQuizImageWithResult } from './storage';

export interface ExtractedDocxImage {
  token: string;
  fileName: string;
  mimeType: string;
  blob: Blob;
}

export interface DocxExtractResult {
  text: string;
  images: ExtractedDocxImage[];
  skippedUnsupportedCount: number;
}

const SUPPORTED_IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
};

const getAttrByLocalName = (el: Element, localNames: string[]): string => {
  for (let i = 0; i < el.attributes.length; i++) {
    const attr = el.attributes[i];
    const name = (attr.localName || attr.name.split(':').pop() || '').toLowerCase();
    if (localNames.includes(name) && attr.value) {
      return attr.value.trim();
    }
  }
  return '';
};

const normalizeRelTarget = (target: string): string => {
  let clean = target.trim().replace(/\\/g, '/');
  if (clean.startsWith('/')) {
    clean = clean.slice(1);
  }
  if (!clean.startsWith('word/')) {
    clean = `word/${clean.replace(/^\.\//, '')}`;
  }
  // Rút gọn ../ nếu có
  const parts: string[] = [];
  for (const part of clean.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
};

/**
 * Trích xuất văn bản, công thức và toàn bộ hình ảnh nhúng từ file Word (.docx).
 * Mỗi hình ảnh được đánh dấu bằng token [[DOCX_IMG_N]] đúng vị trí xuất hiện trong tài liệu.
 */
export async function extractDocxWithImages(arrayBuffer: ArrayBuffer): Promise<DocxExtractResult> {
  const zip = await JSZip.loadAsync(arrayBuffer);

  const docXmlFile = zip.file('word/document.xml');
  if (!docXmlFile) {
    throw new Error('File không đúng cấu trúc Word .docx hợp lệ (thiếu word/document.xml)');
  }

  const parser = new DOMParser();

  // 1. Đọc file quan hệ để ánh xạ rId -> đường dẫn ảnh trong word/media/...
  const relsMap = new Map<string, string>();
  const relsFile = zip.file('word/_rels/document.xml.rels');
  if (relsFile) {
    try {
      const relsXml = await relsFile.async('string');
      const relsDoc = parser.parseFromString(relsXml, 'application/xml');
      const relNodes = relsDoc.getElementsByTagName('*');
      for (let i = 0; i < relNodes.length; i++) {
        const node = relNodes[i];
        if ((node.localName || '').toLowerCase() !== 'relationship') continue;
        const targetMode = (node.getAttribute('TargetMode') || '').toLowerCase();
        if (targetMode === 'external') continue;
        const id = node.getAttribute('Id') || '';
        const target = node.getAttribute('Target') || '';
        if (id && target) {
          relsMap.set(id, normalizeRelTarget(target));
        }
      }
    } catch (e) {
      console.warn('Không đọc được word/_rels/document.xml.rels:', e);
    }
  }

  // 2. Phân tích word/document.xml
  const xmlContent = await docXmlFile.async('string');
  const xmlDoc = parser.parseFromString(xmlContent, 'application/xml');
  const parseError = xmlDoc.getElementsByTagName('parsererror');
  if (parseError.length > 0) {
    throw new Error('Không thể phân tích nội dung XML của file Word');
  }

  const images: ExtractedDocxImage[] = [];
  const pathToToken = new Map<string, string>();
  const skippedPaths = new Set<string>();
  let skippedUnsupportedCount = 0;

  // Tìm file trong zip (hỗ trợ cả trường hợp khác hoa/thường)
  const findZipFile = (targetPath: string) => {
    const direct = zip.file(targetPath);
    if (direct) return direct;
    const lower = targetPath.toLowerCase();
    const matchedKey = Object.keys(zip.files).find(k => k.toLowerCase() === lower);
    return matchedKey ? zip.file(matchedKey) : null;
  };

const validateAndNormalizeImageBlob = async (
  rawBlob: Blob,
  mimeType: string,
  fileName: string
): Promise<{ blob: Blob; mimeType: string; fileName: string } | null> => {
  if (typeof window === 'undefined' || typeof Image === 'undefined') {
    return { blob: rawBlob, mimeType, fileName };
  }

  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(rawBlob);
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      if (w <= 0 || h <= 0) {
        URL.revokeObjectURL(objectUrl);
        resolve(null);
        return;
      }

      // Chuyển SVG/BMP sang PNG chuẩn để trình duyệt và kho lưu trữ hiển thị ổn định 100%
      if (mimeType === 'image/svg+xml' || mimeType === 'image/bmp') {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, w, h);
            ctx.drawImage(img, 0, 0, w, h);
            canvas.toBlob((pngBlob) => {
              URL.revokeObjectURL(objectUrl);
              if (pngBlob && pngBlob.size > 0) {
                const pngName = fileName.replace(/\.[^.]+$/, '.png');
                resolve({ blob: pngBlob, mimeType: 'image/png', fileName: pngName });
              } else {
                resolve({ blob: rawBlob, mimeType, fileName });
              }
            }, 'image/png');
            return;
          }
        } catch {
          // Fallback giữ blob gốc nếu canvas bị chặn
        }
      }

      URL.revokeObjectURL(objectUrl);
      resolve({ blob: rawBlob, mimeType, fileName });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(null);
    };
    img.src = objectUrl;
  });
};

  const resolveImageToken = async (rId: string): Promise<string | null> => {
    if (!rId) return null;
    const targetPath = relsMap.get(rId);
    if (!targetPath) return null;

    const existingToken = pathToToken.get(targetPath);
    if (existingToken) return existingToken;
    if (skippedPaths.has(targetPath)) return null;

    const ext = (targetPath.split('.').pop() || '').toLowerCase();
    const mimeType = SUPPORTED_IMAGE_MIME[ext];
    if (!mimeType) {
      skippedPaths.add(targetPath);
      skippedUnsupportedCount++;
      return null;
    }

    const mediaFile = findZipFile(targetPath);
    if (!mediaFile) return null;

    const ab = await mediaFile.async('arraybuffer');
    const rawBlob = new Blob([ab], { type: mimeType });
    const rawFileName = targetPath.split('/').pop() || `docx_image_${images.length + 1}.${ext}`;
    const validated = await validateAndNormalizeImageBlob(rawBlob, mimeType, rawFileName);
    if (!validated) {
      skippedPaths.add(targetPath);
      skippedUnsupportedCount++;
      return null;
    }

    const token = `[[DOCX_IMG_${images.length + 1}]]`;
    pathToToken.set(targetPath, token);
    images.push({
      token,
      fileName: validated.fileName,
      mimeType: validated.mimeType,
      blob: validated.blob,
    });
    return token;
  };

  const isInsideFallback = (el: Element): boolean => {
    let curr: Node | null = el.parentNode;
    while (curr && curr.nodeType === 1) {
      const local = ((curr as Element).localName || '').toLowerCase();
      if (local === 'fallback') return true;
      curr = curr.parentNode;
    }
    return false;
  };

  const visitedParagraphs = new WeakSet<Element>();
  const paragraphs = xmlDoc.getElementsByTagNameNS('*', 'p');
  const lines: string[] = [];

  const walkParagraphNode = async (node: Node): Promise<string> => {
    if (node.nodeType !== 1) return '';
    const el = node as Element;
    const local = (el.localName || el.nodeName.split(':').pop() || '').toLowerCase();

    // Với mc:AlternateContent: ưu tiên mc:Choice, chỉ lấy ảnh từ mc:Fallback nếu mc:Choice không có ảnh nào
    if (local === 'alternatecontent') {
      let choiceOut = '';
      let fallbackEl: Element | null = null;
      for (let i = 0; i < el.childNodes.length; i++) {
        const child = el.childNodes[i];
        if (child.nodeType !== 1) continue;
        const cLocal = ((child as Element).localName || (child as Element).nodeName.split(':').pop() || '').toLowerCase();
        if (cLocal === 'choice') {
          for (let j = 0; j < child.childNodes.length; j++) {
            choiceOut += await walkParagraphNode(child.childNodes[j]);
          }
        } else if (cLocal === 'fallback') {
          fallbackEl = child as Element;
        }
      }
      if (!/\[\[DOCX_IMG_\d+\]\]/.test(choiceOut) && fallbackEl) {
        let fbOut = '';
        for (let j = 0; j < fallbackEl.childNodes.length; j++) {
          fbOut += await walkParagraphNode(fallbackEl.childNodes[j]);
        }
        if (/\[\[DOCX_IMG_\d+\]\]/.test(fbOut)) {
          return choiceOut ? `${choiceOut}\n${fbOut}` : fbOut;
        }
      }
      return choiceOut;
    }

    // Bỏ qua mc:Fallback đứng riêng lẻ để không nhân đôi ảnh/chữ đã có trong mc:Choice
    if (local === 'fallback') return '';

    if (local === 'p') {
      visitedParagraphs.add(el);
    }

    if (local === 't') {
      return el.textContent || '';
    }
    if (local === 'tab') {
      return '   ';
    }
    if (local === 'br' || local === 'cr') {
      return '\n';
    }
    if (local === 'blip') {
      const rId = getAttrByLocalName(el, ['embed', 'link']);
      const token = await resolveImageToken(rId);
      return token ? `\n${token}\n` : '';
    }
    if (local === 'imagedata') {
      const rId = getAttrByLocalName(el, ['id', 'href']);
      const token = await resolveImageToken(rId);
      return token ? `\n${token}\n` : '';
    }

    let out = '';
    for (let i = 0; i < el.childNodes.length; i++) {
      out += await walkParagraphNode(el.childNodes[i]);
    }
    if (local === 'p' && out.trim()) {
      out += '\n';
    }
    return out;
  };

  for (let i = 0; i < paragraphs.length; i++) {
    const p = paragraphs[i];
    if (visitedParagraphs.has(p) || isInsideFallback(p)) continue;

    const rawPara = await walkParagraphNode(p);
    const trimmed = rawPara
      .split('\n')
      .map(line => line.trim())
      .filter(Boolean)
      .join('\n');

    if (trimmed) {
      lines.push(trimmed);
    }
  }

  return {
    text: lines.join('\n'),
    images,
    skippedUnsupportedCount,
  };
}

/**
 * Hàm tương thích cũ: chỉ trả về chuỗi văn bản từ file Word (.docx)
 */
export async function extractTextFromDocx(arrayBuffer: ArrayBuffer): Promise<string> {
  const result = await extractDocxWithImages(arrayBuffer);
  return result.text;
}

const DOCX_TOKEN_REGEX = /\[\[DOCX_IMG_\d+\]\]/g;
const LOOSE_DOCX_TOKEN_REGEX = /\[{1,2}\s*DOCX[_\s-]IMG[_\s-]*0*(\d+)\s*\]{1,2}|\bDOCX_IMG_0*(\d+)\b/gi;

const normalizeDocxTokensInString = (val: string): string => {
  if (!val) return '';
  return val.replace(LOOSE_DOCX_TOKEN_REGEX, (_m, n1, n2) => `[[DOCX_IMG_${parseInt(n1 || n2, 10)}]]`);
};

const cleanTokenWhitespace = (val: string): string => {
  return val
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

const extractTokenSnippetMap = (rawDocxText: string): Map<string, { qNumber?: number; snippet: string }> => {
  const map = new Map<string, { qNumber?: number; snippet: string }>();
  const regex = /\[\[DOCX_IMG_\d+\]\]/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(rawDocxText)) !== null) {
    const token = match[0];
    if (map.has(token)) continue;
    const before = rawDocxText.slice(Math.max(0, match.index - 800), match.index);
    const qMatches = [...before.matchAll(/(?:^|\n)\s*(?:Câu|CÂU|Bài|BÀI|Question|QUESTION)\s*(\d+)[\.\:\-\/\s]/g)];
    const lastQ = qMatches.length > 0 ? parseInt(qMatches[qMatches.length - 1][1], 10) : undefined;
    const snippetSource = before
      .replace(/\[\[DOCX_IMG_\d+\]\]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const snippet = snippetSource.slice(-45).toLowerCase();
    map.set(token, { qNumber: lastQ, snippet });
  }
  return map;
};

/**
 * Tải các ảnh nhúng từ DOCX lên kho lưu trữ (Supabase / ImgBB / Base64 theo cấu hình app)
 * và tự động gắn link ảnh thật vào đúng các câu hỏi đã bóc tách.
 */
export async function attachDocxImagesToQuestions(
  questions: Question[],
  rawDocxText: string,
  images: ExtractedDocxImage[]
): Promise<{ questions: Question[]; attachedCount: number; failedCount: number }> {
  if (!images || images.length === 0 || !questions || questions.length === 0) {
    return { questions, attachedCount: 0, failedCount: 0 };
  }

  // 1. Tải ảnh song song theo từng nhóm nhỏ (3 ảnh/lượt)
  const tokenToUrl = new Map<string, string>();
  let failedCount = 0;
  const CONCURRENCY = 3;

  for (let i = 0; i < images.length; i += CONCURRENCY) {
    const batch = images.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (img) => {
        try {
          const file = new File([img.blob], img.fileName, { type: img.mimeType });
          const res = await uploadQuizImageWithResult(file);
          if (res?.url) {
            tokenToUrl.set(img.token, res.url);
          } else {
            failedCount++;
          }
        } catch (err) {
          console.error(`Lỗi tải ảnh ${img.fileName}:`, err);
          failedCount++;
        }
      })
    );
  }

  if (tokenToUrl.size === 0) {
    // Dọn sạch token nếu không upload được ảnh nào để không hiển thị chuỗi thô
    const cleaned = questions.map(q => ({
      ...q,
      imageUrl: q.imageUrl && !/\[\[DOCX_IMG_\d+\]\]/.test(q.imageUrl) ? q.imageUrl : undefined,
      text: cleanTokenWhitespace((q.text || '').replace(DOCX_TOKEN_REGEX, '')),
      context: q.context ? cleanTokenWhitespace(q.context.replace(DOCX_TOKEN_REGEX, '')) : q.context,
      solution: q.solution ? cleanTokenWhitespace(q.solution.replace(DOCX_TOKEN_REGEX, '')) : q.solution,
    }));
    return { questions: cleaned, attachedCount: 0, failedCount };
  }

  const usedTokens = new Set<string>();

  const replaceFieldTokens = (
    rawVal: string | undefined,
    currentImageUrl: string | undefined,
    altLabel: string,
    allowPromoteToMain: boolean
  ): { value: string | undefined; promotedUrl?: string } => {
    if (!rawVal) return { value: rawVal };
    let nextImageUrl = currentImageUrl;
    const normalizedVal = normalizeDocxTokensInString(rawVal);
    const replaced = normalizedVal.replace(DOCX_TOKEN_REGEX, (token) => {
      const url = tokenToUrl.get(token);
      if (!url) return '';
      usedTokens.add(token);
      if (allowPromoteToMain && !nextImageUrl) {
        nextImageUrl = url;
        return '';
      }
      return `\n![${altLabel}](${url})\n`;
    });
    const cleaned = cleanTokenWhitespace(replaced);
    return {
      value: cleaned || undefined,
      promotedUrl: nextImageUrl !== currentImageUrl ? nextImageUrl : undefined,
    };
  };

  // 2. Thay thế trực tiếp các token [[DOCX_IMG_N]] mà AI giữ lại
  const updatedQuestions: Question[] = questions.map((q) => {
    let imageUrl = q.imageUrl ? normalizeDocxTokensInString(q.imageUrl.trim()) : undefined;

    if (imageUrl) {
      const tokenMatch = imageUrl.match(/\[\[DOCX_IMG_\d+\]\]/);
      if (tokenMatch) {
        const mapped = tokenToUrl.get(tokenMatch[0]);
        if (mapped) {
          usedTokens.add(tokenMatch[0]);
          imageUrl = mapped;
        } else {
          imageUrl = undefined;
        }
      } else if (imageUrl.toLowerCase() === 'null' || imageUrl.toLowerCase() === 'undefined') {
        imageUrl = undefined;
      }
    }

    const textRes = replaceFieldTokens(q.text, imageUrl, 'Hình minh họa', true);
    if (textRes.promotedUrl) imageUrl = textRes.promotedUrl;

    const ctxRes = replaceFieldTokens(q.context, imageUrl, 'Hình minh họa', true);
    if (ctxRes.promotedUrl) imageUrl = ctxRes.promotedUrl;

    const solRes = replaceFieldTokens(q.solution, imageUrl, 'Hình lời giải', false);

    const subQuestions = q.subQuestions?.map((sq) => {
      const sqRes = replaceFieldTokens(sq.text, imageUrl, 'Hình minh họa', true);
      if (sqRes.promotedUrl) imageUrl = sqRes.promotedUrl;
      return { ...sq, text: sqRes.value || '' };
    });

    const options = q.options?.map((opt) => cleanTokenWhitespace(normalizeDocxTokensInString(opt).replace(DOCX_TOKEN_REGEX, '')));

    return {
      ...q,
      imageUrl,
      text: textRes.value || '',
      context: ctxRes.value,
      solution: solRes.value,
      subQuestions,
      options,
    };
  });

  // 3. Dự phòng thông minh: nếu AI làm rơi token nào, tự khớp theo đoạn chữ lân cận hoặc số thứ tự câu
  const unusedImages = images.filter(img => tokenToUrl.has(img.token) && !usedTokens.has(img.token));
  if (unusedImages.length > 0) {
    const tokenLocMap = extractTokenSnippetMap(rawDocxText);

    unusedImages.forEach((img) => {
      const url = tokenToUrl.get(img.token);
      if (!url) return;
      const loc = tokenLocMap.get(img.token);

      let targetIdx = -1;

      // Thử khớp theo đoạn chữ ngay trước ảnh trong tài liệu gốc
      if (loc?.snippet && loc.snippet.length >= 12) {
        const probe = loc.snippet.slice(-24);
        targetIdx = updatedQuestions.findIndex((q) => {
          const haystack = `${q.context || ''} ${q.text || ''}`.replace(/\s+/g, ' ').toLowerCase();
          return haystack.includes(probe);
        });
      }

      // Thử khớp theo số câu "Câu N" trong đề gốc
      if (targetIdx === -1 && loc?.qNumber && loc.qNumber >= 1 && loc.qNumber <= updatedQuestions.length) {
        targetIdx = loc.qNumber - 1;
      }

      if (targetIdx !== -1) {
        const target = updatedQuestions[targetIdx];
        if (!target.imageUrl) {
          updatedQuestions[targetIdx] = { ...target, imageUrl: url };
        } else {
          updatedQuestions[targetIdx] = {
            ...target,
            text: `${target.text}\n![Hình minh họa](${url})`.trim(),
          };
        }
        usedTokens.add(img.token);
      }
    });
  }

  return {
    questions: updatedQuestions,
    attachedCount: usedTokens.size,
    failedCount,
  };
}
