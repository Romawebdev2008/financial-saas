/**
 * ============================================================================
 * محرك استيراد وتصدير ملفات Excel الحقيقية (.xlsx / .xls / .csv) بدون مكتبات خارجية
 * - يدعم قراءة ملفات Excel الحديثة (.xlsx OpenXML ZIP)
 * - يدعم قراءة ملفات Excel القديمة (.xls Binary BIFF8 + SpreadsheetML XML + HTML)
 * - يدعم قراءة ملفات CSV / TSV بترميز UTF-8 أو Windows-1256 العربي تلقائياً
 * - يدعم تصدير ملفات Excel (.xlsx) مقفلة ومحمية بكلمة مرور ضد التعديل (Sheet Protection)
 * ============================================================================
 */

(function () {
  "use strict";

  // ==========================================================================
  // 1. أدوات CRC-32 وبناء وفك ضغط ملفات ZIP (RFC-1951 Inflate + ZIP Reader/Writer)
  // ==========================================================================
  const CRC32_TABLE = (function () {
    const tbl = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      }
      tbl[n] = c >>> 0;
    }
    return tbl;
  })();

  function crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) {
      c = CRC32_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  function strToUtf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(str);
    }
    const utf8 = unescape(encodeURIComponent(str));
    const out = new Uint8Array(utf8.length);
    for (let i = 0; i < utf8.length; i++) out[i] = utf8.charCodeAt(i);
    return out;
  }

  function decodeBytesSmart(u8) {
    if (!u8 || u8.length === 0) return "";
    if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) {
      return new TextDecoder("utf-16le").decode(u8.subarray(2));
    }
    if (u8.length >= 2 && u8[0] === 0xFE && u8[1] === 0xFF) {
      return new TextDecoder("utf-16be").decode(u8.subarray(2));
    }
    const slice = (u8.length >= 3 && u8[0] === 0xEF && u8[1] === 0xBB && u8[2] === 0xBF)
      ? u8.subarray(3)
      : u8;
    if (typeof TextDecoder !== "undefined") {
      try {
        return new TextDecoder("utf-8", { fatal: true }).decode(slice);
      } catch (_) {
        try {
          return new TextDecoder("windows-1256").decode(slice);
        } catch (_2) {
          return new TextDecoder("utf-8").decode(slice);
        }
      }
    }
    let s = "";
    for (let i = 0; i < slice.length; i++) s += String.fromCharCode(slice[i]);
    return s;
  }

  // فك ضغط DEFLATE الخام (RFC-1951) بلغة JavaScript نقية لدعم ملفات .xlsx في كافة البيئات
  const FIXED_LIT_LENGTHS = (function () {
    const a = new Uint8Array(288);
    for (let i = 0; i <= 143; i++) a[i] = 8;
    for (let i = 144; i <= 255; i++) a[i] = 9;
    for (let i = 256; i <= 279; i++) a[i] = 7;
    for (let i = 280; i <= 287; i++) a[i] = 8;
    return a;
  })();

  const FIXED_DIST_LENGTHS = (function () {
    const a = new Uint8Array(32);
    a.fill(5);
    return a;
  })();

  const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  function buildHuffmanTable(lengths) {
    let maxBits = 0;
    for (let i = 0; i < lengths.length; i++) {
      if (lengths[i] > maxBits) maxBits = lengths[i];
    }
    if (maxBits === 0) return { maxBits: 1, map: {} };
    const blCount = new Uint16Array(maxBits + 1);
    for (let i = 0; i < lengths.length; i++) {
      if (lengths[i] > 0) blCount[lengths[i]]++;
    }
    const nextCode = new Uint16Array(maxBits + 1);
    let code = 0;
    for (let bits = 1; bits <= maxBits; bits++) {
      code = (code + blCount[bits - 1]) << 1;
      nextCode[bits] = code;
    }
    // جدول بحث عكسي بالبتات (LSB-first)
    const size = 1 << maxBits;
    const table = new Int32Array(size).fill(-1);
    for (let sym = 0; sym < lengths.length; sym++) {
      const len = lengths[sym];
      if (len === 0) continue;
      const c = nextCode[len]++;
      let rev = 0;
      for (let b = 0; b < len; b++) {
        rev = (rev << 1) | ((c >>> b) & 1);
      }
      const step = 1 << len;
      const packed = (sym << 8) | len;
      for (let idx = rev; idx < size; idx += step) {
        table[idx] = packed;
      }
    }
    return { maxBits: maxBits, mask: size - 1, table: table };
  }

  const FIXED_LIT_TABLE = buildHuffmanTable(FIXED_LIT_LENGTHS);
  const FIXED_DIST_TABLE = buildHuffmanTable(FIXED_DIST_LENGTHS);

  function inflateRawSync(src, expectedSize) {
    let bitPos = 0;
    const srcLen = src.length;
    let out = new Uint8Array(Math.max(expectedSize || 0, srcLen * 3, 256));
    let outPos = 0;

    function ensureCap(extra) {
      if (outPos + extra <= out.length) return;
      let nextLen = out.length * 2;
      while (nextLen < outPos + extra) nextLen *= 2;
      const grown = new Uint8Array(nextLen);
      grown.set(out.subarray(0, outPos));
      out = grown;
    }

    function readBits(n) {
      let val = 0;
      for (let i = 0; i < n; i++) {
        const byteIdx = bitPos >>> 3;
        if (byteIdx >= srcLen) throw new Error("نهاية غير متوقعة لبيانات الملف المضغوط");
        val |= ((src[byteIdx] >>> (bitPos & 7)) & 1) << i;
        bitPos++;
      }
      return val;
    }

    function decodeSymbol(huff) {
      let peek = 0;
      const maxB = huff.maxBits;
      const startBit = bitPos;
      for (let i = 0; i < maxB; i++) {
        const bIdx = (startBit + i) >>> 3;
        if (bIdx < srcLen) {
          peek |= ((src[bIdx] >>> ((startBit + i) & 7)) & 1) << i;
        }
      }
      const packed = huff.table[peek & huff.mask];
      if (packed < 0) throw new Error("بيانات Huffman غير صالحة في الملف");
      bitPos += packed & 0xFF;
      return packed >>> 8;
    }

    let bfinal = 0;
    while (!bfinal) {
      bfinal = readBits(1);
      const btype = readBits(2);

      if (btype === 0) {
        // كتلة غير مضغوطة
        bitPos = (bitPos + 7) & ~7;
        const bytePos = bitPos >>> 3;
        const len = src[bytePos] | (src[bytePos + 1] << 8);
        bitPos += 32;
        const dataStart = bitPos >>> 3;
        ensureCap(len);
        out.set(src.subarray(dataStart, dataStart + len), outPos);
        outPos += len;
        bitPos += len * 8;
      } else if (btype === 1 || btype === 2) {
        let litTable = FIXED_LIT_TABLE;
        let distTable = FIXED_DIST_TABLE;

        if (btype === 2) {
          const hlit = readBits(5) + 257;
          const hdist = readBits(5) + 1;
          const hclen = readBits(4) + 4;
          const clLens = new Uint8Array(19);
          for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = readBits(3);
          const clTable = buildHuffmanTable(clLens);

          const totalCodes = hlit + hdist;
          const lengths = new Uint8Array(totalCodes);
          let idx = 0;
          while (idx < totalCodes) {
            const sym = decodeSymbol(clTable);
            if (sym < 16) {
              lengths[idx++] = sym;
            } else if (sym === 16) {
              const rep = readBits(2) + 3;
              const prev = idx > 0 ? lengths[idx - 1] : 0;
              for (let r = 0; r < rep && idx < totalCodes; r++) lengths[idx++] = prev;
            } else if (sym === 17) {
              const rep = readBits(3) + 3;
              for (let r = 0; r < rep && idx < totalCodes; r++) lengths[idx++] = 0;
            } else if (sym === 18) {
              const rep = readBits(7) + 11;
              for (let r = 0; r < rep && idx < totalCodes; r++) lengths[idx++] = 0;
            }
          }
          litTable = buildHuffmanTable(lengths.subarray(0, hlit));
          distTable = buildHuffmanTable(lengths.subarray(hlit, totalCodes));
        }

        while (true) {
          const sym = decodeSymbol(litTable);
          if (sym === 256) break;
          if (sym < 256) {
            ensureCap(1);
            out[outPos++] = sym;
          } else {
            const lenIdx = sym - 257;
            const length = LEN_BASE[lenIdx] + (LEN_EXTRA[lenIdx] ? readBits(LEN_EXTRA[lenIdx]) : 0);
            const distSym = decodeSymbol(distTable);
            const distance = DIST_BASE[distSym] + (DIST_EXTRA[distSym] ? readBits(DIST_EXTRA[distSym]) : 0);
            ensureCap(length);
            let copySrc = outPos - distance;
            for (let k = 0; k < length; k++) {
              out[outPos++] = out[copySrc++];
            }
          }
        }
      } else {
        throw new Error("نوع ضغط غير مدعوم داخل ملف الإكسيل");
      }
    }

    return out.subarray(0, outPos);
  }

  function readZipArchive(u8) {
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const files = {};

    // البحث عن سجل نهاية الدليل المركزي (EOCD 0x06054b50)
    let eocdPos = -1;
    const minSearch = Math.max(0, u8.length - 65557);
    for (let i = u8.length - 22; i >= minSearch; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdPos = i;
        break;
      }
    }

    if (eocdPos !== -1) {
      const totalEntries = view.getUint16(eocdPos + 10, true);
      let ptr = view.getUint32(eocdPos + 16, true);
      for (let e = 0; e < totalEntries && ptr + 46 <= u8.length; e++) {
        if (view.getUint32(ptr, true) !== 0x02014b50) break;
        const method = view.getUint16(ptr + 10, true);
        const compSize = view.getUint32(ptr + 20, true);
        const uncompSize = view.getUint32(ptr + 24, true);
        const nameLen = view.getUint16(ptr + 28, true);
        const extraLen = view.getUint16(ptr + 30, true);
        const commentLen = view.getUint16(ptr + 32, true);
        const localOffset = view.getUint32(ptr + 42, true);
        const name = decodeBytesSmart(u8.subarray(ptr + 46, ptr + 46 + nameLen)).replace(/^\/+/, "");
        ptr += 46 + nameLen + extraLen + commentLen;

        if (localOffset + 30 <= u8.length && view.getUint32(localOffset, true) === 0x04034b50) {
          const lNameLen = view.getUint16(localOffset + 26, true);
          const lExtraLen = view.getUint16(localOffset + 28, true);
          const dataStart = localOffset + 30 + lNameLen + lExtraLen;
          const compBytes = u8.subarray(dataStart, dataStart + compSize);
          if (method === 0) {
            files[name] = compBytes;
          } else if (method === 8) {
            files[name] = inflateRawSync(compBytes, uncompSize);
          }
        }
      }
      return files;
    }

    // مسار احتياطي عبر الترويسات المحلية المباشرة
    let offset = 0;
    while (offset + 30 <= u8.length && view.getUint32(offset, true) === 0x04034b50) {
      const method = view.getUint16(offset + 8, true);
      const compSize = view.getUint32(offset + 18, true);
      const uncompSize = view.getUint32(offset + 22, true);
      const nameLen = view.getUint16(offset + 26, true);
      const extraLen = view.getUint16(offset + 28, true);
      const name = decodeBytesSmart(u8.subarray(offset + 30, offset + 30 + nameLen)).replace(/^\/+/, "");
      const dataStart = offset + 30 + nameLen + extraLen;
      const compBytes = u8.subarray(dataStart, dataStart + compSize);
      if (method === 0) files[name] = compBytes;
      else if (method === 8) files[name] = inflateRawSync(compBytes, uncompSize);
      offset = dataStart + compSize;
    }
    return files;
  }

  function createZipArchive(entries) {
    // entries: [{ name: string, data: Uint8Array }]
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    entries.forEach(function (entry) {
      const nameBytes = strToUtf8Bytes(entry.name);
      const data = entry.data instanceof Uint8Array ? entry.data : strToUtf8Bytes(String(entry.data));
      const crc = crc32(data);

      const lh = new Uint8Array(30 + nameBytes.length);
      const lhv = new DataView(lh.buffer);
      lhv.setUint32(0, 0x04034b50, true);
      lhv.setUint16(4, 20, true);     // version needed
      lhv.setUint16(6, 0x0800, true); // UTF-8 filename flag
      lhv.setUint16(8, 0, true);      // method 0 = STORE
      lhv.setUint16(10, 0, true);
      lhv.setUint16(12, 0x21, true);
      lhv.setUint32(14, crc, true);
      lhv.setUint32(18, data.length, true);
      lhv.setUint32(22, data.length, true);
      lhv.setUint16(26, nameBytes.length, true);
      lhv.setUint16(28, 0, true);
      lh.set(nameBytes, 30);

      const ch = new Uint8Array(46 + nameBytes.length);
      const chv = new DataView(ch.buffer);
      chv.setUint32(0, 0x02014b50, true);
      chv.setUint16(4, 20, true);
      chv.setUint16(6, 20, true);
      chv.setUint16(8, 0x0800, true);
      chv.setUint16(10, 0, true);
      chv.setUint16(12, 0, true);
      chv.setUint16(14, 0x21, true);
      chv.setUint32(16, crc, true);
      chv.setUint32(20, data.length, true);
      chv.setUint32(24, data.length, true);
      chv.setUint16(28, nameBytes.length, true);
      chv.setUint16(30, 0, true);
      chv.setUint16(32, 0, true);
      chv.setUint16(34, 0, true);
      chv.setUint16(36, 0, true);
      chv.setUint32(38, 0, true);
      chv.setUint32(42, offset, true);
      ch.set(nameBytes, 46);

      localParts.push(lh, data);
      centralParts.push(ch);
      offset += lh.length + data.length;
    });

    let cdSize = 0;
    centralParts.forEach(function (p) { cdSize += p.length; });

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, cdSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    const totalLen = offset + cdSize + 22;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    localParts.forEach(function (p) { out.set(p, pos); pos += p.length; });
    centralParts.forEach(function (p) { out.set(p, pos); pos += p.length; });
    out.set(eocd, pos);
    return out;
  }

  // ==========================================================================
  // 2. قراءة ملفات Excel الحديثة (.xlsx OpenXML)
  // ==========================================================================
  function decodeXmlEntities(str) {
    if (!str) return "";
    return String(str)
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) { return String.fromCodePoint(parseInt(hex, 16)); })
      .replace(/&#(\d+);/g, function (_, dec) { return String.fromCodePoint(parseInt(dec, 10)); })
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&")
      // فك ترميز رموز إكسيل الخاصة مثل _x000D_
      .replace(/_x([0-9a-fA-F]{4})_/g, function (m, hex) {
        const code = parseInt(hex, 16);
        return code === 13 ? "" : String.fromCharCode(code);
      });
  }

  function getAttr(tagAttrs, attrName) {
    const re = new RegExp('(?:^|\\s)(?:[A-Za-z0-9_]+:)?' + attrName + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')');
    const m = tagAttrs.match(re);
    return m ? decodeXmlEntities(m[1] !== undefined ? m[1] : m[2]) : null;
  }

  function colLettersToIndex(letters) {
    let idx = 0;
    for (let i = 0; i < letters.length; i++) {
      const c = letters.charCodeAt(i);
      if (c >= 65 && c <= 90) idx = idx * 26 + (c - 64);
      else if (c >= 97 && c <= 122) idx = idx * 26 + (c - 96);
    }
    return idx - 1;
  }

  function indexToColLetters(colIdx) {
    let n = colIdx + 1;
    let s = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function formatImportedNumericString(rawNumStr) {
    const s = String(rawNumStr || "").trim();
    if (!s) return "";
    // تحويل الأرقام الطويلة بصيغة علمية مثل 2.9501012701234E+13 (الرقم القومي في إكسيل) إلى نص رقمي كامل
    if (/^[+-]?\d+(\.\d+)?[eE][+]?\d+$/.test(s)) {
      const n = Number(s);
      if (isFinite(n) && Math.abs(n) >= 1e10 && Math.abs(n) < 1e16 && Math.floor(n) === n) {
        return n.toFixed(0);
      }
    }
    const n = Number(s);
    if (!isNaN(n) && isFinite(n)) {
      // تجنب كسور الفاصلة العائمة مثل 150.00000000000003
      if (Math.abs(n) < 1e15 && /\.\d{7,}/.test(s)) {
        return String(Math.round(n * 10000) / 10000);
      }
    }
    return s;
  }

  function parseXlsxArchive(u8) {
    const files = readZipArchive(u8);
    const fileKeys = Object.keys(files);
    if (fileKeys.length === 0) {
      throw new Error("ملف الإكسيل (.xlsx) فارغ أو تالف.");
    }

    function getFileText(targetPath) {
      const clean = targetPath.replace(/^\/+/, "");
      if (files[clean]) return decodeBytesSmart(files[clean]);
      const lower = clean.toLowerCase();
      for (let i = 0; i < fileKeys.length; i++) {
        if (fileKeys[i].toLowerCase() === lower) return decodeBytesSmart(files[fileKeys[i]]);
      }
      return null;
    }

    // 1) قراءة جدول النصوص المشتركة sharedStrings.xml
    const sharedStrings = [];
    const sstXml = getFileText("xl/sharedStrings.xml");
    if (sstXml) {
      const siRegex = /<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g;
      let siMatch;
      while ((siMatch = siRegex.exec(sstXml)) !== null) {
        // تجاهل مقاطع النطق الصوتي rPh
        const cleanedSi = siMatch[1].replace(/<(?:\w+:)?rPh\b[^>]*>[\s\S]*?<\/(?:\w+:)?rPh>/g, "");
        const tRegex = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g;
        let parts = "";
        let tMatch;
        while ((tMatch = tRegex.exec(cleanedSi)) !== null) {
          parts += decodeXmlEntities(tMatch[1]);
        }
        sharedStrings.push(parts);
      }
    }

    // 2) تحديد مسار ورقة العمل الأولى من workbook.xml و workbook.xml.rels
    let sheetPath = "xl/worksheets/sheet1.xml";
    let sheetName = "Sheet1";
    const wbXml = getFileText("xl/workbook.xml");
    const relsXml = getFileText("xl/_rels/workbook.xml.rels");
    if (wbXml) {
      const shMatch = wbXml.match(/<(?:\w+:)?sheet\b([^>]*)\/?>/);
      if (shMatch) {
        sheetName = getAttr(shMatch[1], "name") || sheetName;
        const rId = getAttr(shMatch[1], "id");
        if (rId && relsXml) {
          const relRegex = /<(?:\w+:)?Relationship\b([^>]*)\/?>/g;
          let rm;
          while ((rm = relRegex.exec(relsXml)) !== null) {
            if (getAttr(rm[1], "Id") === rId) {
              const target = getAttr(rm[1], "Target") || "";
              if (target.startsWith("/")) sheetPath = target.slice(1);
              else if (target.startsWith("xl/")) sheetPath = target;
              else sheetPath = "xl/" + target.replace(/^\.\//, "");
              break;
            }
          }
        }
      }
    }

    let wsXml = getFileText(sheetPath);
    if (!wsXml) {
      const anySheet = fileKeys.find(function (k) { return /^xl\/worksheets\/sheet\d*\.xml$/i.test(k); });
      if (anySheet) wsXml = getFileText(anySheet);
    }
    if (!wsXml) {
      throw new Error("لم يتم العثور على أي ورقة بيانات داخل ملف الإكسيل.");
    }

    // 3) استخراج الصفوف والخلايا من ورقة العمل
    const rows = [];
    const rowRegex = /<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>/g;
    let rowMatch;
    while ((rowMatch = rowRegex.exec(wsXml)) !== null) {
      const rowContent = rowMatch[2];
      const rowArr = [];
      let nextCol = 0;

      const cellRegex = /<(?:\w+:)?c\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
      let cellMatch;
      while ((cellMatch = cellRegex.exec(rowContent)) !== null) {
        const cAttrs = cellMatch[1] || "";
        const cBody = cellMatch[2] || "";
        const ref = getAttr(cAttrs, "r");
        let colIdx = nextCol;
        if (ref) {
          const m = ref.match(/^([A-Za-z]+)/);
          if (m) colIdx = colLettersToIndex(m[1]);
        }
        nextCol = colIdx + 1;

        const cType = getAttr(cAttrs, "t") || "";
        let val = "";
        if (cType === "inlineStr") {
          const tRe = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g;
          let tm;
          while ((tm = tRe.exec(cBody)) !== null) val += decodeXmlEntities(tm[1]);
        } else {
          const vMatch = cBody.match(/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/);
          const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : "";
          if (cType === "s") {
            const sIdx = parseInt(rawV, 10);
            val = !isNaN(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx] : "";
          } else if (cType === "b") {
            val = rawV === "1" ? "TRUE" : "FALSE";
          } else if (cType === "str" || cType === "e") {
            val = rawV;
          } else {
            val = formatImportedNumericString(rawV);
          }
        }

        while (rowArr.length < colIdx) rowArr.push("");
        rowArr[colIdx] = val;
      }
      rows.push(rowArr);
    }

    return { format: "xlsx", sheetName: sheetName, rows: rows };
  }

  // ==========================================================================
  // 3. قراءة ملفات Excel القديمة الثنائية (.xls OLE2 / BIFF8)
  // ==========================================================================
  function decodeRkNumber(rk) {
    let num;
    if (rk & 0x02) {
      num = rk >> 2; // عدد صحيح ذو إشارة 30 بت
    } else {
      const buf = new ArrayBuffer(8);
      const dv = new DataView(buf);
      dv.setUint32(0, 0, true);
      dv.setUint32(4, (rk & 0xFFFFFFFC) >>> 0, true);
      num = dv.getFloat64(0, true);
    }
    if (rk & 0x01) num = num / 100;
    return num;
  }

  function parseBiffXls(u8) {
    const view = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    const sectorShift = view.getUint16(30, true);
    const miniSectorShift = view.getUint16(32, true);
    const sectorSize = 1 << sectorShift;
    const miniSectorSize = 1 << miniSectorShift;
    const firstDirSec = view.getInt32(48, true);
    const miniCutoff = view.getUint32(56, true);
    const firstMiniFatSec = view.getInt32(60, true);
    const numMiniFatSecs = view.getUint32(64, true);
    let difatSec = view.getInt32(68, true);
    const numDifatSecs = view.getUint32(72, true);

    function secOffset(secId) {
      return (secId + 1) * sectorSize;
    }

    const fatSectors = [];
    for (let i = 0; i < 109; i++) {
      const s = view.getInt32(76 + i * 4, true);
      if (s >= 0) fatSectors.push(s);
    }
    for (let d = 0; d < numDifatSecs && difatSec >= 0; d++) {
      const pos = secOffset(difatSec);
      const entriesPerSec = (sectorSize >>> 2) - 1;
      for (let i = 0; i < entriesPerSec; i++) {
        const s = view.getInt32(pos + i * 4, true);
        if (s >= 0) fatSectors.push(s);
      }
      difatSec = view.getInt32(pos + entriesPerSec * 4, true);
    }

    const intsPerSec = sectorSize >>> 2;
    const fat = new Int32Array(fatSectors.length * intsPerSec);
    fatSectors.forEach(function (secId, idx) {
      const pos = secOffset(secId);
      for (let i = 0; i < intsPerSec && pos + i * 4 + 4 <= u8.length; i++) {
        fat[idx * intsPerSec + i] = view.getInt32(pos + i * 4, true);
      }
    });

    function readChain(startSec, maxBytes) {
      const chunks = [];
      let total = 0;
      let sec = startSec;
      let guard = 0;
      while (sec >= 0 && sec < fat.length && guard < 200000) {
        guard++;
        const pos = secOffset(sec);
        if (pos >= u8.length) break;
        const chunk = u8.subarray(pos, Math.min(u8.length, pos + sectorSize));
        chunks.push(chunk);
        total += chunk.length;
        if (maxBytes && total >= maxBytes) break;
        sec = fat[sec];
      }
      const out = new Uint8Array(maxBytes ? Math.min(total, maxBytes) : total);
      let p = 0;
      for (let i = 0; i < chunks.length && p < out.length; i++) {
        const take = Math.min(chunks[i].length, out.length - p);
        out.set(chunks[i].subarray(0, take), p);
        p += take;
      }
      return out;
    }

    const dirBytes = readChain(firstDirSec, 0);
    const dirView = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
    const entries = [];
    for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
      const nameBytesLen = dirView.getUint16(off + 64, true);
      const objType = dirBytes[off + 66];
      if (objType === 0 || nameBytesLen < 2) continue;
      let name = "";
      for (let i = 0; i < nameBytesLen - 2; i += 2) {
        name += String.fromCharCode(dirView.getUint16(off + i, true));
      }
      const startSec = dirView.getInt32(off + 116, true);
      const size = dirView.getUint32(off + 120, true);
      entries.push({ name: name, type: objType, startSec: startSec, size: size });
    }

    const hasEncrypted = entries.some(function (e) { return /^EncryptedPackage$/i.test(e.name); });
    const wbEntry = entries.find(function (e) { return /^(Workbook|Book)$/i.test(e.name); });
    if (!wbEntry) {
      if (hasEncrypted) {
        throw new Error("هذا الملف محمي بكلمة سر فتح في Excel — يرجى حفظه بدون كلمة سر فتح أولاً ثم استيراده.");
      }
      throw new Error("تعذر قراءة محتوى ملف .xls الثنائي.");
    }

    let wbStream;
    if (wbEntry.size < miniCutoff && entries[0] && entries[0].type === 5) {
      const rootStream = readChain(entries[0].startSec, entries[0].size);
      const miniFatBytes = numMiniFatSecs > 0 ? readChain(firstMiniFatSec, 0) : new Uint8Array(0);
      const mfView = new DataView(miniFatBytes.buffer, miniFatBytes.byteOffset, miniFatBytes.byteLength);
      const mfLen = miniFatBytes.length >>> 2;
      wbStream = new Uint8Array(wbEntry.size);
      let mSec = wbEntry.startSec;
      let dst = 0;
      let guard = 0;
      while (mSec >= 0 && dst < wbEntry.size && guard < 100000) {
        guard++;
        const mPos = mSec * miniSectorSize;
        const take = Math.min(miniSectorSize, wbEntry.size - dst);
        wbStream.set(rootStream.subarray(mPos, mPos + take), dst);
        dst += take;
        mSec = mSec < mfLen ? mfView.getInt32(mSec * 4, true) : -2;
      }
    } else {
      wbStream = readChain(wbEntry.startSec, wbEntry.size);
    }

    const wv = new DataView(wbStream.buffer, wbStream.byteOffset, wbStream.byteLength);
    const records = [];
    let pos = 0;
    while (pos + 4 <= wbStream.length) {
      const recId = wv.getUint16(pos, true);
      const recLen = wv.getUint16(pos + 2, true);
      pos += 4;
      if (pos + recLen > wbStream.length) break;
      records.push({ id: recId, data: wbStream.subarray(pos, pos + recLen) });
      pos += recLen;
    }

    // قراءة جدول النصوص المشتركة SST (0x00FC) مع سجلات CONTINUE (0x003C)
    const sst = [];
    for (let r = 0; r < records.length; r++) {
      if (records[r].id !== 0x00FC) continue;
      const fragments = [records[r].data];
      while (r + 1 < records.length && records[r + 1].id === 0x003C) {
        r++;
        fragments.push(records[r].data);
      }
      if (fragments[0].length < 8) break;
      const f0v = new DataView(fragments[0].buffer, fragments[0].byteOffset, fragments[0].byteLength);
      const uniqueCount = f0v.getUint32(4, true);

      let fragIdx = 0;
      let fragOff = 8;

      function ensureBytes(n) {
        while (fragIdx < fragments.length && fragOff + n > fragments[fragIdx].length) {
          fragIdx++;
          fragOff = 0;
        }
        return fragIdx < fragments.length;
      }

      function readU8() {
        if (!ensureBytes(1)) return 0;
        return fragments[fragIdx][fragOff++];
      }

      function readU16() {
        const b0 = readU8();
        const b1 = readU8();
        return b0 | (b1 << 8);
      }

      function readU32() {
        const lo = readU16();
        const hi = readU16();
        return (lo | (hi << 16)) >>> 0;
      }

      for (let s = 0; s < uniqueCount && fragIdx < fragments.length; s++) {
        if (!ensureBytes(3)) break;
        const charCount = readU16();
        const flags = readU8();
        let is16Bit = Boolean(flags & 0x01);
        const hasExt = Boolean(flags & 0x04);
        const hasRich = Boolean(flags & 0x08);
        const richRuns = hasRich ? readU16() : 0;
        const extSize = hasExt ? readU32() : 0;

        let charsLeft = charCount;
        let str = "";
        while (charsLeft > 0 && fragIdx < fragments.length) {
          if (fragOff >= fragments[fragIdx].length) {
            fragIdx++;
            if (fragIdx >= fragments.length) break;
            // أول بايت في CONTINUE يحدد ضغط الجزء المكمل للنص
            is16Bit = Boolean(fragments[fragIdx][0] & 0x01);
            fragOff = 1;
          }
          const availBytes = fragments[fragIdx].length - fragOff;
          const availChars = is16Bit ? (availBytes >>> 1) : availBytes;
          if (availChars === 0) {
            fragOff = fragments[fragIdx].length;
            continue;
          }
          const takeChars = Math.min(charsLeft, availChars);
          const buf = fragments[fragIdx];
          if (is16Bit) {
            for (let c = 0; c < takeChars; c++) {
              str += String.fromCharCode(buf[fragOff] | (buf[fragOff + 1] << 8));
              fragOff += 2;
            }
          } else {
            for (let c = 0; c < takeChars; c++) {
              str += String.fromCharCode(buf[fragOff++]);
            }
          }
          charsLeft -= takeChars;
        }

        // تخطي بيانات التنسيق الغني والصوتيات
        let skipBytes = richRuns * 4 + extSize;
        while (skipBytes > 0 && fragIdx < fragments.length) {
          const avail = fragments[fragIdx].length - fragOff;
          const step = Math.min(skipBytes, avail);
          fragOff += step;
          skipBytes -= step;
          if (skipBytes > 0) {
            fragIdx++;
            fragOff = 0;
          }
        }
        sst.push(str);
      }
      break;
    }

    function readShortBiffString(data, startPos, lenBytes) {
      if (startPos >= data.length) return "";
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const cch = lenBytes === 2 ? dv.getUint16(startPos, true) : data[startPos];
      let p = startPos + lenBytes;
      if (p >= data.length) return "";
      const grbit = data[p++];
      const is16 = Boolean(grbit & 0x01);
      if (grbit & 0x08) p += 2;
      if (grbit & 0x04) p += 4;
      let out = "";
      for (let i = 0; i < cch && p < data.length; i++) {
        if (is16) {
          if (p + 1 >= data.length) break;
          out += String.fromCharCode(data[p] | (data[p + 1] << 8));
          p += 2;
        } else {
          out += String.fromCharCode(data[p++]);
        }
      }
      return out;
    }

    // قراءة خلايا أول ورقة عمل Worksheet (BOF type 0x0010 .. EOF 0x000A)
    const grid = [];
    function setCell(r, c, val) {
      if (r < 0 || c < 0 || r > 20000 || c > 500) return;
      while (grid.length <= r) grid.push([]);
      while (grid[r].length <= c) grid[r].push("");
      grid[r][c] = val === undefined || val === null ? "" : String(val);
    }

    let inWorksheet = false;
    let foundFirstSheet = false;
    let pendingFormulaCell = null;

    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      const d = rec.data;
      const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);

      if (rec.id === 0x0809 && d.length >= 4) {
        const substreamType = dv.getUint16(2, true);
        if (substreamType === 0x0010 && !foundFirstSheet) {
          inWorksheet = true;
          foundFirstSheet = true;
        } else {
          inWorksheet = false;
        }
        continue;
      }
      if (!inWorksheet) continue;
      if (rec.id === 0x000A) break; // EOF للورقة الأولى

      if (rec.id === 0x00FD && d.length >= 10) {
        // LABELSST
        const row = dv.getUint16(0, true);
        const col = dv.getUint16(2, true);
        const sstIdx = dv.getUint32(6, true);
        setCell(row, col, sst[sstIdx] !== undefined ? sst[sstIdx] : "");
      } else if (rec.id === 0x0204 && d.length >= 8) {
        // LABEL
        const row = dv.getUint16(0, true);
        const col = dv.getUint16(2, true);
        setCell(row, col, readShortBiffString(d, 6, 2));
      } else if (rec.id === 0x0203 && d.length >= 14) {
        // NUMBER
        const row = dv.getUint16(0, true);
        const col = dv.getUint16(2, true);
        setCell(row, col, formatImportedNumericString(dv.getFloat64(6, true)));
      } else if (rec.id === 0x027E && d.length >= 10) {
        // RK
        const row = dv.getUint16(0, true);
        const col = dv.getUint16(2, true);
        setCell(row, col, formatImportedNumericString(decodeRkNumber(dv.getInt32(6, true))));
      } else if (rec.id === 0x00BD && d.length >= 6) {
        // MULRK
        const row = dv.getUint16(0, true);
        const firstCol = dv.getUint16(2, true);
        const lastCol = dv.getUint16(d.length - 2, true);
        let p = 4;
        for (let c = firstCol; c <= lastCol && p + 6 <= d.length - 2; c++) {
          const rkVal = dv.getInt32(p + 2, true);
          setCell(row, c, formatImportedNumericString(decodeRkNumber(rkVal)));
          p += 6;
        }
      } else if (rec.id === 0x0006 && d.length >= 14) {
        // FORMULA
        const row = dv.getUint16(0, true);
        const col = dv.getUint16(2, true);
        if (d[12] === 0xFF && d[13] === 0xFF) {
          if (d[6] === 0x00) {
            pendingFormulaCell = { r: row, c: col };
          } else if (d[6] === 0x01) {
            setCell(row, col, d[8] ? "TRUE" : "FALSE");
          }
        } else {
          setCell(row, col, formatImportedNumericString(dv.getFloat64(6, true)));
        }
      } else if (rec.id === 0x0207 && pendingFormulaCell) {
        // STRING الناتج عن معادلة نصية
        setCell(pendingFormulaCell.r, pendingFormulaCell.c, readShortBiffString(d, 0, 2));
        pendingFormulaCell = null;
      }
    }

    return { format: "xls", sheetName: "Sheet1", rows: grid };
  }

  // ==========================================================================
  // 4. قراءة ملفات SpreadsheetML XML (.xls) وملفات HTML (.xls) وملفات CSV / TSV
  // ==========================================================================
  function parseSpreadsheetMlXml(xmlText) {
    const wsMatch = xmlText.match(/<(?:\w+:)?Worksheet\b([\s\S]*?)<\/(?:\w+:)?Worksheet>/i);
    const tableScope = wsMatch ? wsMatch[0] : xmlText;
    const rows = [];
    let currentRowIdx = 0;

    const rowRegex = /<(?:\w+:)?Row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?Row>/gi;
    let rm;
    while ((rm = rowRegex.exec(tableScope)) !== null) {
      const rAttrs = rm[1] || "";
      const rBody = rm[2] || "";
      const rIdxAttr = getAttr(rAttrs, "Index");
      if (rIdxAttr) currentRowIdx = Math.max(0, parseInt(rIdxAttr, 10) - 1);

      const rowArr = [];
      let colCursor = 0;
      const cellRegex = /<(?:\w+:)?Cell\b([^>]*)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?Cell>)/gi;
      let cm;
      while ((cm = cellRegex.exec(rBody)) !== null) {
        const cAttrs = cm[1] || "";
        const cBody = cm[2] || "";
        const cIdxAttr = getAttr(cAttrs, "Index");
        if (cIdxAttr) colCursor = Math.max(0, parseInt(cIdxAttr, 10) - 1);
        const mergeAcross = parseInt(getAttr(cAttrs, "MergeAcross") || "0", 10) || 0;

        const dataMatch = cBody.match(/<(?:\w+:)?Data\b[^>]*>([\s\S]*?)<\/(?:\w+:)?Data>/i);
        const rawText = dataMatch ? decodeXmlEntities(dataMatch[1].replace(/<[^>]+>/g, "")) : "";

        while (rowArr.length < colCursor) rowArr.push("");
        rowArr[colCursor] = rawText.trim();
        for (let m = 0; m < mergeAcross; m++) {
          colCursor++;
          rowArr[colCursor] = "";
        }
        colCursor++;
      }

      while (rows.length < currentRowIdx) rows.push([]);
      rows.push(rowArr);
      currentRowIdx++;
    }

    return { format: "xls-xml", rows: rows };
  }

  function parseHtmlTableXls(htmlText) {
    const rows = [];
    if (typeof DOMParser !== "undefined") {
      const doc = new DOMParser().parseFromString(htmlText, "text/html");
      const trs = doc.querySelectorAll("table tr");
      trs.forEach(function (tr) {
        const rowArr = [];
        tr.querySelectorAll("th, td").forEach(function (cell) {
          const span = Math.max(1, parseInt(cell.getAttribute("colspan") || "1", 10) || 1);
          rowArr.push((cell.textContent || "").trim());
          for (let s = 1; s < span; s++) rowArr.push("");
        });
        if (rowArr.length > 0) rows.push(rowArr);
      });
      return { format: "xls-html", rows: rows };
    }

    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let tm;
    while ((tm = trRe.exec(htmlText)) !== null) {
      const rowArr = [];
      const tdRe = /<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;
      let cm;
      while ((cm = tdRe.exec(tm[1])) !== null) {
        rowArr.push(decodeXmlEntities(cm[1].replace(/<[^>]+>/g, "")).trim());
      }
      if (rowArr.length > 0) rows.push(rowArr);
    }
    return { format: "xls-html", rows: rows };
  }

  function parseDelimitedText(text) {
    const clean = String(text || "").replace(/^\uFEFF/, "");
    // اكتشاف الفاصل التلقائي (Tab أو ; أو ,)
    const firstLineEnd = clean.indexOf("\n");
    const sample = (firstLineEnd === -1 ? clean : clean.slice(0, firstLineEnd)).replace(/\r$/, "");
    const tabs = (sample.match(/\t/g) || []).length;
    const semis = (sample.match(/;/g) || []).length;
    const commas = (sample.match(/,/g) || []).length;
    let delim = ",";
    if (tabs > commas && tabs >= semis) delim = "\t";
    else if (semis > commas) delim = ";";

    const rows = [];
    let row = [];
    let cur = "";
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"' && clean[i + 1] === '"') {
          cur += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delim) {
        row.push(cur.trim());
        cur = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && clean[i + 1] === "\n") i++;
        row.push(cur.trim());
        if (row.some(function (c) { return c !== ""; })) rows.push(row);
        row = [];
        cur = "";
      } else {
        cur += ch;
      }
    }
    row.push(cur.trim());
    if (row.some(function (c) { return c !== ""; })) rows.push(row);

    return { format: delim === "\t" ? "tsv" : "csv", rows: rows };
  }

  function hasBinaryGarbageBytes(u8) {
    // فحص وجود بايتات ثنائية صفرية أو تحكمية غير نصية (باستثناء UTF-16 المميز بـ BOM)
    if (u8.length >= 2 && ((u8[0] === 0xFF && u8[1] === 0xFE) || (u8[0] === 0xFE && u8[1] === 0xFF))) {
      return false;
    }
    const checkLen = Math.min(u8.length, 1024);
    let badCount = 0;
    for (let i = 0; i < checkLen; i++) {
      const b = u8[i];
      if (b === 0 || (b < 9) || (b > 13 && b < 32 && b !== 27)) {
        badCount++;
      }
    }
    return badCount > 4;
  }

  /**
   * الدالة الموحدة لقراءة أي ملف إكسيل أو CSV من ArrayBuffer أو Uint8Array
   */
  function parseSpreadsheetBuffer(buffer, fileName) {
    const u8 = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    if (u8.length === 0) {
      throw new Error("الملف المختار فارغ.");
    }

    // 1) ملف إكسيل حديث .xlsx (ZIP يبدأ بـ PK\x03\x04)
    if (u8.length >= 4 && u8[0] === 0x50 && u8[1] === 0x4B && u8[2] === 0x03 && u8[3] === 0x04) {
      return parseXlsxArchive(u8);
    }

    // 2) ملف إكسيل ثنائي قديم .xls (OLE2 يبدأ بـ D0 CF 11 E0)
    if (
      u8.length >= 8 &&
      u8[0] === 0xD0 && u8[1] === 0xCF && u8[2] === 0x11 && u8[3] === 0xE0 &&
      u8[4] === 0xA1 && u8[5] === 0xB1 && u8[6] === 0x1A && u8[7] === 0xE1
    ) {
      return parseBiffXls(u8);
    }

    // حماية ضد إدخال ملفات PDF أو صور أو ملفات ثنائية غير مدعومة بالخطأ
    if (hasBinaryGarbageBytes(u8)) {
      throw new Error("صيغة الملف غير مدعومة — يرجى اختيار ملف Excel (.xlsx أو .xls) أو ملف CSV.");
    }

    const text = decodeBytesSmart(u8);
    const trimmed = text.trim();
    if (!trimmed) {
      throw new Error("الملف لا يحتوي على أي بيانات.");
    }

    // 3) ملف إكسيل بصيغة SpreadsheetML XML (.xls)
    if (/^(<\?xml[\s\S]{0,400})?<(?:ss:)?Workbook\b/i.test(trimmed) || (/<(?:\w+:)?Worksheet\b/i.test(trimmed) && /<(?:\w+:)?Row\b/i.test(trimmed))) {
      return parseSpreadsheetMlXml(trimmed);
    }

    // 4) ملف إكسيل بصيغة جدول HTML (.xls)
    if (/<table\b/i.test(trimmed) && /<tr\b/i.test(trimmed)) {
      return parseHtmlTableXls(trimmed);
    }

    // 5) ملف نصي CSV / TSV
    return parseDelimitedText(text);
  }

  function parseSpreadsheetFile(file) {
    return new Promise(function (resolve, reject) {
      if (!file) {
        reject(new Error("لم يتم اختيار ملف."));
        return;
      }
      const reader = new FileReader();
      reader.onerror = function () {
        reject(new Error("تعذر قراءة الملف من الجهاز."));
      };
      reader.onload = function () {
        try {
          const result = parseSpreadsheetBuffer(reader.result, file.name || "");
          resolve(result);
        } catch (err) {
          reject(err);
        }
      };
      reader.readAsArrayBuffer(file);
    });
  }

  // ==========================================================================
  // 5. المطابقة الذكية لأعمدة وصفوف أي ملف إكسيل مستورد مع الورقة الموحدة أو الحرة
  // ==========================================================================
  function normHeaderKey(str) {
    return String(str || "")
      .trim()
      .toLowerCase()
      .replace(/[أإآ]/g, "ا")
      .replace(/ة/g, "ه")
      .replace(/ى/g, "ي")
      .replace(/[\u064B-\u065F\u0640]/g, "")
      .replace(/\s+/g, " ");
  }

  const UNIFIED_SYNONYMS = {
    code: ["الكود", "كود", "كود الموظف", "رقم الموظف", "رقم الملف", "كود البصمه", "رقم القيد", "رقم السجل", "code", "emp code", "id"],
    name: ["اسم الموظف", "الاسم", "اسم العامل", "الاسم بالكامل", "الاسم رباعي", "الاسم الثلاثي", "الموظف", "اسم رباعي", "بيان الاسماء", "name", "employee name", "full name"],
    national_id: ["الرقم القومي", "رقم قومي", "قومي", "رقم البطاقه", "بطاقه الرقم القومي", "رقم الهويه", "السجل المدني", "national id", "nid", "ssn"],
    dept: ["القسم / الوظيفه", "القسم/الوظيفه", "القسم", "الوظيفه", "الاداره", "التخصص", "المسمي الوظيفي", "الجهه", "الدرجه", "قطاع", "department", "job", "title"],
    rate_att: ["فئه يوم الحضور", "اجر اليوم", "فئه الحضور", "فئه اليوم", "سعر اليوم"],
    rate_shift: ["فئه النبطشيه", "اجر النبطشيه", "سعر النبطشيه"],
    rate_ot: ["فئه السهر", "اجر السهر", "سعر السهر", "فئه ساعه السهر", "سعر الساعه"],
    bonus: ["مكافات / اضافي", "مكافات", "مكافاه", "اضافي", "حوافز", "بدلات"],
    deduct: ["خصومات / سلف", "خصومات", "خصم", "سلف", "جزاءات", "استقطاعات"],
    notes: ["ملاحظات", "ملحوظات", "بيان", "notes"]
  };

  const IGNORED_HEADER_NORMS = [
    "م", "مسلسل", "#", "ت",
    "اجمالي الحضور", "اجمالي النبطشيات", "اجمالي السهر",
    "الغياب", "الاجازات", "الراحه", "العطله",
    "مستحق الحضور", "مستحق النبطشيات", "مستحق السهر", "صافي المستحق", "الصافي"
  ];

  function classifyUnifiedHeader(rawHdr, maxDays) {
    const n = normHeaderKey(rawHdr);
    if (!n) return null;

    if (IGNORED_HEADER_NORMS.indexOf(n) !== -1) {
      return { kind: "ignore", isSerial: (n === "م" || n === "مسلسل" || n === "#" || n === "ت") };
    }

    const keys = Object.keys(UNIFIED_SYNONYMS);
    for (let k = 0; k < keys.length; k++) {
      const targetKey = keys[k];
      if (UNIFIED_SYNONYMS[targetKey].indexOf(n) !== -1) {
        return { kind: "field", key: targetKey };
      }
    }

    // مطابقة أعمدة الأيام مثل "1" أو "1 (أحد)" أو "يوم 1"
    const dayMatch = n.match(/^(?:يوم\s*)?(\d{1,2})(?:\s*\([^)]*\))?$/);
    if (dayMatch) {
      const d = parseInt(dayMatch[1], 10);
      if (d >= 1 && d <= (maxDays || 31)) {
        return { kind: "field", key: "d_" + d };
      }
    }

    // مطابقة جزئية مرنة لأسماء الأعمدة الشائعة في ملفات شؤون العاملين
    if (n.indexOf("قومي") !== -1 || n.indexOf("بطاقه") !== -1) return { kind: "field", key: "national_id" };
    if (n.indexOf("اسم") !== -1 && n.indexOf("مستخدم") === -1) return { kind: "field", key: "name" };
    if (n.indexOf("وظيف") !== -1 || n.indexOf("قسم") !== -1 || n.indexOf("اداره") !== -1) return { kind: "field", key: "dept" };
    if (n.indexOf("ملاحظ") !== -1) return { kind: "field", key: "notes" };

    return null;
  }

  function isFooterOrNoiseRow(cells) {
    const nonEmpty = cells.map(function (c) { return String(c || "").trim(); }).filter(Boolean);
    if (nonEmpty.length === 0) return true;
    const first = normHeaderKey(nonEmpty[0]);
    if (first === "الاجمالي" || first === "المجموع" || first === "جمله" || first === "∑") return true;
    if (first.indexOf("اعداد المختص") !== -1 || first.indexOf("يعتمد") !== -1) return true;
    return false;
  }

  function mapGridToSheetRows(gridRows, sheet, normalizeValueFn) {
    const cleanGrid = (gridRows || []).filter(function (r) {
      return Array.isArray(r) && r.some(function (c) { return String(c === undefined || c === null ? "" : c).trim() !== ""; });
    });

    if (cleanGrid.length === 0) {
      throw new Error("لم يتم العثور على صفوف بيانات صالحة داخل الملف.");
    }

    if (sheet.type === "free") {
      let maxCols = Number(sheet.colCount || 14);
      cleanGrid.forEach(function (r) { if (r.length > maxCols) maxCols = r.length; });
      sheet.colCount = Math.min(80, maxCols);
      const outFree = cleanGrid.map(function (r) {
        const obj = {};
        for (let c = 0; c < r.length && c < sheet.colCount; c++) {
          const raw = String(r[c] === undefined || r[c] === null ? "" : r[c]).trim();
          if (raw !== "") {
            obj["c_" + c] = normalizeValueFn ? normalizeValueFn(raw, { key: "c_" + c, kind: "free" }) : raw;
          }
        }
        return obj;
      });
      return outFree;
    }

    const Engine = window.SpreadsheetEngine;
    const cols = Engine.getSheetColumns(sheet);
    const colByKey = {};
    cols.forEach(function (c) { colByKey[c.key] = c; });
    const daysCount = Engine.getDaysInMonth(Number(sheet.year || 2026), Number(sheet.month || 11));

    // فحص أول 12 صفاً للعثور على صف العناوين وتخطي عناوين الكشف العلوية المدمجة تلقائياً
    let bestHdrIdx = -1;
    let bestScore = 0;
    let bestMap = null;

    const scanLimit = Math.min(cleanGrid.length, 12);
    for (let r = 0; r < scanLimit; r++) {
      const candidate = cleanGrid[r];
      let score = 0;
      const colMap = {};
      let serialCol = -1;
      const usedKeys = {};

      for (let c = 0; c < candidate.length; c++) {
        const info = classifyUnifiedHeader(candidate[c], daysCount);
        if (!info) continue;
        if (info.kind === "ignore") {
          score += 1;
          if (info.isSerial && serialCol === -1) serialCol = c;
        } else if (info.kind === "field" && !usedKeys[info.key]) {
          usedKeys[info.key] = true;
          colMap[c] = info.key;
          score += (info.key === "name" || info.key === "national_id" || info.key === "code") ? 3 : 2;
        }
      }

      if (score > bestScore && Object.keys(colMap).length >= 1 && score >= 3) {
        bestScore = score;
        bestHdrIdx = r;
        bestMap = { colMap: colMap, hasCode: Boolean(usedKeys.code), serialCol: serialCol };
      }
    }

    const defaultRowRates = (sheet.rows && sheet.rows[0]) || {};
    const imported = [];

    if (bestHdrIdx !== -1 && bestMap) {
      for (let r = bestHdrIdx + 1; r < cleanGrid.length; r++) {
        const rowCells = cleanGrid[r];
        if (isFooterOrNoiseRow(rowCells)) continue;

        const obj = {};
        let hasMeaningfulValue = false;
        Object.keys(bestMap.colMap).forEach(function (cStr) {
          const c = parseInt(cStr, 10);
          const key = bestMap.colMap[c];
          const targetCol = colByKey[key];
          if (!targetCol || !targetCol.editable) return;
          const rawVal = rowCells[c] !== undefined && rowCells[c] !== null ? String(rowCells[c]).trim() : "";
          const normVal = normalizeValueFn ? normalizeValueFn(rawVal, targetCol) : rawVal;
          if (normVal !== "") hasMeaningfulValue = true;
          obj[key] = normVal;
        });

        if (!hasMeaningfulValue) continue;

        // توليد كود تلقائي إذا كان ملف شؤون العاملين يحتوي فقط على الاسم والرقم القومي بدون عمود كود
        if (!bestMap.hasCode || !obj.code) {
          if (bestMap.serialCol !== -1 && rowCells[bestMap.serialCol] !== undefined && String(rowCells[bestMap.serialCol]).trim() !== "") {
            obj.code = String(rowCells[bestMap.serialCol]).trim();
          } else {
            obj.code = String(101 + imported.length);
          }
        }
        if (obj.rate_att === undefined && defaultRowRates.rate_att !== undefined) obj.rate_att = defaultRowRates.rate_att;
        if (obj.rate_shift === undefined && defaultRowRates.rate_shift !== undefined) obj.rate_shift = defaultRowRates.rate_shift;
        if (obj.rate_ot === undefined && defaultRowRates.rate_ot !== undefined) obj.rate_ot = defaultRowRates.rate_ot;

        imported.push(obj);
      }
      return imported;
    }

    // مسار ذكي للملفات التي لا تحتوي على صف عناوين (اكتشاف عمود الـ 14 رقماً كرقم قومي وعمود النص العربي كاسم موظف)
    const sampleRows = cleanGrid.slice(0, Math.min(cleanGrid.length, 8));
    const maxW = Math.max.apply(null, sampleRows.map(function (r) { return r.length; }));
    let nidCol = -1;
    let nameCol = -1;
    let codeCol = -1;
    let deptCol = -1;

    for (let c = 0; c < maxW; c++) {
      const vals = sampleRows.map(function (r) { return String(r[c] || "").trim(); }).filter(Boolean);
      if (vals.length === 0) continue;
      const nidMatches = vals.filter(function (v) { return /^\d{14}$/.test(Engine.normalizeNationalId(v)); }).length;
      if (nidCol === -1 && nidMatches >= Math.ceil(vals.length * 0.5)) {
        nidCol = c;
        continue;
      }
      const shortNumMatches = vals.filter(function (v) { return /^\d{1,6}$/.test(v); }).length;
      if (codeCol === -1 && nameCol === -1 && shortNumMatches === vals.length) {
        codeCol = c;
        continue;
      }
      const arabicMatches = vals.filter(function (v) { return /[\u0600-\u06FFa-zA-Z]{2,}/.test(v); }).length;
      if (arabicMatches >= Math.ceil(vals.length * 0.5)) {
        if (nameCol === -1) nameCol = c;
        else if (deptCol === -1) deptCol = c;
      }
    }

    const editableCols = cols.filter(function (c) { return c.editable && !c.hidden; });
    for (let r = 0; r < cleanGrid.length; r++) {
      const rowCells = cleanGrid[r];
      if (isFooterOrNoiseRow(rowCells)) continue;
      const obj = {};
      if (nameCol !== -1 || nidCol !== -1) {
        if (codeCol !== -1 && rowCells[codeCol]) obj.code = String(rowCells[codeCol]).trim();
        else obj.code = String(101 + imported.length);
        if (nameCol !== -1 && rowCells[nameCol]) obj.name = String(rowCells[nameCol]).trim();
        if (nidCol !== -1 && rowCells[nidCol]) obj.national_id = Engine.normalizeNationalId(rowCells[nidCol]);
        if (deptCol !== -1 && rowCells[deptCol]) obj.dept = String(rowCells[deptCol]).trim();
      } else {
        rowCells.forEach(function (val, idx) {
          if (idx < editableCols.length) {
            const cObj = editableCols[idx];
            obj[cObj.key] = normalizeValueFn ? normalizeValueFn(String(val || "").trim(), cObj) : String(val || "").trim();
          }
        });
      }
      if (Object.keys(obj).some(function (k) { return obj[k] !== ""; })) {
        if (obj.rate_att === undefined && defaultRowRates.rate_att !== undefined) obj.rate_att = defaultRowRates.rate_att;
        if (obj.rate_shift === undefined && defaultRowRates.rate_shift !== undefined) obj.rate_shift = defaultRowRates.rate_shift;
        if (obj.rate_ot === undefined && defaultRowRates.rate_ot !== undefined) obj.rate_ot = defaultRowRates.rate_ot;
        imported.push(obj);
      }
    }

    return imported;
  }

  // ==========================================================================
  // 6. تصدير ملفات Excel الحقيقية (.xlsx) المقفلة والمحمية ضد التعديل (Sheet Protection)
  // ==========================================================================
  function excelPasswordHash(password) {
    const pwd = String(password || "");
    if (!pwd) return "";
    let hash = 0;
    for (let i = pwd.length - 1; i >= 0; i--) {
      hash = (((hash >> 14) & 0x01) | ((hash << 1) & 0x7fff)) ^ (pwd.charCodeAt(i) & 0x7fff);
    }
    hash = (((hash >> 14) & 0x01) | ((hash << 1) & 0x7fff)) ^ pwd.length ^ 0xCE4B;
    return ("0000" + (hash & 0xffff).toString(16).toUpperCase()).slice(-4);
  }

  function escXml(str) {
    return String(str === undefined || str === null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function buildProtectedXlsxBytes(sheet, orgName, options) {
    const opts = Object.assign({ locked: true, password: "Admin@2026" }, options || {});
    const Engine = window.SpreadsheetEngine;
    const calc = Engine.computeSheetMatrix(sheet);

    const visibleEntries = [];
    calc.cols.forEach(function (col, cIdx) {
      if (!col.hidden) visibleEntries.push({ col: col, cIdx: cIdx });
    });

    const lockedBit = opts.locked ? "1" : "0";
    const pwdHash = opts.locked && opts.password ? excelPasswordHash(opts.password) : "";

    const contentTypesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>';

    const rootRelsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';

    const safeSheetName = escXml(String(sheet.title || "ورقة1").replace(/[:\\/?*\[\]]/g, " ").trim().slice(0, 31) || "ورقة1");
    const wbProtectTag = opts.locked
      ? ('<workbookProtection lockStructure="1"' + (pwdHash ? ' workbookPassword="' + pwdHash + '"' : '') + '/>')
      : '';

    const workbookXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<workbookPr/>' +
      wbProtectTag +
      '<bookViews><workbookView activeTab="0"/></bookViews>' +
      '<sheets><sheet name="' + safeSheetName + '" sheetId="1" r:id="rId1"/></sheets>' +
      '</workbook>';

    const wbRelsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '</Relationships>';

    // فهارس التنسيقات في styles.xml:
    // 0: افتراضي | 1: عنوان علوي أخضر | 2: ترويسة أعمدة | 3: ترويسة عطلة جمعة
    // 4: خلية نصية | 5: خلية رقم قومي (@) | 6: خلية رقمية | 7: صافي المستحق | 8: إجمالي نصي | 9: إجمالي رقمي
    const stylesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.##"/></numFmts>' +
      '<fonts count="5">' +
      '<font><sz val="11"/><color rgb="FF0F172A"/><name val="Cairo"/></font>' +
      '<font><b/><sz val="14"/><color rgb="FFFFFFFF"/><name val="Cairo"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Cairo"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FF065F46"/><name val="Cairo"/></font>' +
      '<font><b/><sz val="11"/><color rgb="FF1E293B"/><name val="Consolas"/></font>' +
      '</fonts>' +
      '<fills count="7">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FF107C41"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFD1FAE5"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFDCFCE7"/><bgColor indexed="64"/></patternFill></fill>' +
      '<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill>' +
      '</fills>' +
      '<borders count="3">' +
      '<border><left/><right/><top/><bottom/><diagonal/></border>' +
      '<border><left style="thin"><color rgb="FFCBD5E1"/></left><right style="thin"><color rgb="FFCBD5E1"/></right><top style="thin"><color rgb="FFCBD5E1"/></top><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>' +
      '<border><left style="thin"><color rgb="FF94A3B8"/></left><right style="thin"><color rgb="FF94A3B8"/></right><top style="medium"><color rgb="FF475569"/></top><bottom style="thin"><color rgb="FF94A3B8"/></bottom><diagonal/></border>' +
      '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="10">' +
      '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1" applyProtection="1"><alignment horizontal="center" vertical="center"/><protection locked="' + lockedBit + '"/></xf>' +
      '<xf numFmtId="49" fontId="1" fillId="2" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1" applyProtection="1"><alignment horizontal="center" vertical="center"/><protection locked="' + lockedBit + '"/></xf>' +
      '<xf numFmtId="49" fontId="2" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1" applyProtection="1"><alignment horizontal="center" vertical="center"/><protection locked="' + lockedBit + '"/></xf>' +
      '<xf numFmtId="49" fontId="2" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1" applyProtection="1"><alignment horizontal="center" vertical="center"/><protection locked="' + lockedBit + '"/></xf>' +
      '<xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1" applyProtection="1"><alignment horizontal="center" vertical="center"/><protection locked="' + lockedBit + '"/></xf>' +
      '<xf numFmtId="49" fontId="4" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1" applyProtection="1"><alignment horizontal="center" vertical="center"/><protection locked="' + lockedBit + '"/></xf>' +
      '<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1" applyAlignment="1" applyProtection="1"><alignment horizontal="center" vertical="center"/><protection locked="' + lockedBit + '"/></xf>' +
      '<xf numFmtId="164" fontId="3" fillId="5" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1" applyProtection="1"><alignment horizontal="center" vertical="center"/><protection locked="' + lockedBit + '"/></xf>' +
      '<xf numFmtId="49" fontId="2" fillId="6" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1" applyProtection="1"><alignment horizontal="center" vertical="center"/><protection locked="' + lockedBit + '"/></xf>' +
      '<xf numFmtId="164" fontId="2" fillId="6" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1" applyProtection="1"><alignment horizontal="center" vertical="center"/><protection locked="' + lockedBit + '"/></xf>' +
      '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>';

    let colsXml = '<cols>';
    visibleEntries.forEach(function (item, vIdx) {
      const col = item.col;
      let width = 12;
      if (col.key === "code") width = 10;
      else if (col.key === "name") width = 26;
      else if (col.key === "national_id") width = 20;
      else if (col.key === "dept") width = 18;
      else if (col.kind === "day") width = 6.5;
      else if (col.key === "net_total" || col.key === "notes") width = 16;
      const colNum = vIdx + 1;
      colsXml += '<col min="' + colNum + '" max="' + colNum + '" width="' + width + '" customWidth="1"/>';
    });
    colsXml += '</cols>';

    function makeStrCell(ref, styleIdx, text) {
      return '<c r="' + ref + '" s="' + styleIdx + '" t="inlineStr"><is><t xml:space="preserve">' + escXml(text) + '</t></is></c>';
    }

    function makeNumCell(ref, styleIdx, num) {
      return '<c r="' + ref + '" s="' + styleIdx + '"><v>' + String(Number(num)) + '</v></c>';
    }

    let sheetDataXml = '<sheetData>';
    let excelRowNum = 1;

    // 1) صف العنوان الرئيسي المدمج
    const titleText = (orgName ? orgName + " - " : "") + (sheet.title || "");
    sheetDataXml += '<row r="' + excelRowNum + '" ht="30" customHeight="1">';
    visibleEntries.forEach(function (_, vIdx) {
      const ref = indexToColLetters(vIdx) + excelRowNum;
      sheetDataXml += makeStrCell(ref, 1, vIdx === 0 ? titleText : "");
    });
    sheetDataXml += '</row>';
    excelRowNum++;

    // 2) صف عناوين الأعمدة
    sheetDataXml += '<row r="' + excelRowNum + '" ht="25" customHeight="1">';
    visibleEntries.forEach(function (item, vIdx) {
      const col = item.col;
      const ref = indexToColLetters(vIdx) + excelRowNum;
      const hdrLabel = col.kind === "day" ? (col.title + " (" + col.dayName + ")") : col.title;
      const hdrStyle = (col.kind === "day" && col.isWeekend) ? 3 : 2;
      sheetDataXml += makeStrCell(ref, hdrStyle, hdrLabel);
    });
    sheetDataXml += '</row>';
    excelRowNum++;

    // 3) صفوف الموظفين والبيانات
    calc.displayMatrix.forEach(function (rowCells) {
      sheetDataXml += '<row r="' + excelRowNum + '" ht="21" customHeight="1">';
      visibleEntries.forEach(function (item, vIdx) {
        const col = item.col;
        const val = rowCells[item.cIdx].display;
        const ref = indexToColLetters(vIdx) + excelRowNum;
        const isNumber = val !== "" && val !== null && val !== undefined && !isNaN(Number(val)) && col.kind !== "meta" && col.kind !== "day" && col.kind !== "notes";

        if (col.key === "national_id") {
          sheetDataXml += makeStrCell(ref, 5, val);
        } else if (col.key === "net_total") {
          sheetDataXml += isNumber ? makeNumCell(ref, 7, val) : makeStrCell(ref, 7, val);
        } else if (isNumber) {
          sheetDataXml += makeNumCell(ref, 6, val);
        } else {
          sheetDataXml += makeStrCell(ref, 4, val);
        }
      });
      sheetDataXml += '</row>';
      excelRowNum++;
    });

    // 4) صف الإجماليات
    if (calc.totalsRow) {
      sheetDataXml += '<row r="' + excelRowNum + '" ht="24" customHeight="1">';
      visibleEntries.forEach(function (item, vIdx) {
        const col = item.col;
        const tv = calc.totalsRow[col.key] !== undefined ? calc.totalsRow[col.key] : "";
        const ref = indexToColLetters(vIdx) + excelRowNum;
        const isNum = tv !== "" && tv !== null && !isNaN(Number(tv)) && col.kind !== "meta";
        sheetDataXml += isNum ? makeNumCell(ref, 9, tv) : makeStrCell(ref, 8, tv);
      });
      sheetDataXml += '</row>';
    }

    sheetDataXml += '</sheetData>';

    // وسم قفل وحماية الورقة بالكامل ضد التعديل أو الحذف أو الإدراج (ECMA-376 CT_SheetProtection)
    const sheetProtectionXml = opts.locked
      ? (
        '<sheetProtection' +
        (pwdHash ? ' password="' + pwdHash + '"' : '') +
        ' sheet="1" objects="1" scenarios="1"' +
        ' formatCells="1" formatColumns="1" formatRows="1"' +
        ' insertColumns="1" insertRows="1" insertHyperlinks="1"' +
        ' deleteColumns="1" deleteRows="1"' +
        ' sort="1" autoFilter="1" pivotTables="1"/>'
      )
      : '';

    const lastColLetters = indexToColLetters(Math.max(0, visibleEntries.length - 1));
    const mergeXml = visibleEntries.length > 1
      ? '<mergeCells count="1"><mergeCell ref="A1:' + lastColLetters + '1"/></mergeCells>'
      : '';

    const worksheetXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetViews><sheetView rightToLeft="1" tabSelected="1" workbookViewId="0"/></sheetViews>' +
      '<sheetFormatPr defaultRowHeight="21"/>' +
      colsXml +
      sheetDataXml +
      sheetProtectionXml +
      mergeXml +
      '<pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/>' +
      '</worksheet>';

    return createZipArchive([
      { name: "[Content_Types].xml", data: strToUtf8Bytes(contentTypesXml) },
      { name: "_rels/.rels", data: strToUtf8Bytes(rootRelsXml) },
      { name: "xl/workbook.xml", data: strToUtf8Bytes(workbookXml) },
      { name: "xl/_rels/workbook.xml.rels", data: strToUtf8Bytes(wbRelsXml) },
      { name: "xl/styles.xml", data: strToUtf8Bytes(stylesXml) },
      { name: "xl/worksheets/sheet1.xml", data: strToUtf8Bytes(worksheetXml) }
    ]);
  }

  function exportProtectedXlsx(sheet, orgName, options) {
    const zipBytes = buildProtectedXlsxBytes(sheet, orgName, options);
    const blob = new Blob([zipBytes], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
    const filename = (sheet.title || "كشف_الحضور_والنبطشيات") + ".xlsx";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 250);
  }

  window.ExcelIO = {
    parseSpreadsheetBuffer: parseSpreadsheetBuffer,
    parseSpreadsheetFile: parseSpreadsheetFile,
    mapGridToSheetRows: mapGridToSheetRows,
    buildProtectedXlsxBytes: buildProtectedXlsxBytes,
    exportProtectedXlsx: exportProtectedXlsx,
    excelPasswordHash: excelPasswordHash
  };
})();
