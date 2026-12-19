"""材料提取：照片 OCR、PDF、Word、纯文本 → 按页组织的可编辑文本。"""
from __future__ import annotations

import io
import json
import re
import subprocess
import tempfile
import time
from pathlib import Path
from uuid import uuid4

from .config import (
    BIN_DIR,
    MAX_PDF_PAGES,
    OCR_SOURCE,
    TOOLS_DIR,
    UPLOAD_DIR,
    ensure_dirs,
)

IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp", ".heic", ".heif", ".tif", ".tiff"}
TEXT_EXTS = {".txt", ".md", ".markdown"}
DOCX_EXTS = {".docx"}
PDF_EXTS = {".pdf"}

SECTION_MARKERS = ["聚焦", "探索", "资料", "研讨", "拓展", "记录单", "提示", "班级记录单", "做一做", "活动手册"]

# 发给大模型识图的图片长边上限（像素）；过大的照片会先等比缩小并转成 JPEG，省流量也省 token
VISION_MAX_EDGE = 1800


def _uid() -> str:
    return uuid4().hex[:10]


def detect_sections(text: str, default_title: str = "正文") -> list[dict]:
    """按教材常见栏目（聚焦/探索/资料/研讨/拓展…）粗略切分文本。"""
    lines = [line.rstrip() for line in (text or "").splitlines()]
    sections: list[dict] = []
    current_kind = ""
    current_lines: list[str] = []

    def flush():
        nonlocal current_lines
        if current_lines:
            body = "\n".join(current_lines).strip()
            if body:
                sections.append({"kind": current_kind or "正文", "heading": current_kind or default_title, "text": body})
        current_lines = []

    for raw in lines:
        stripped = raw.strip()
        compact = re.sub(r"^[\s#*【\[（(0-9一二三四五六七八九十、.．:：]+", "", stripped)
        compact = re.sub(r"[】\]）)]+$", "", compact).strip()
        matched = None
        for marker in SECTION_MARKERS:
            if compact == marker or (compact.startswith(marker) and len(compact) <= len(marker) + 2):
                matched = marker
                break
            # 类似“研讨 1. 我们…”这种标题与正文连在一起
            if compact.startswith(marker) and len(stripped) <= 16:
                matched = marker
                break
        if matched:
            flush()
            current_kind = matched
            tail = compact[len(matched) :].strip(" ：:、.．")
            if tail:
                current_lines.append(tail)
        else:
            current_lines.append(raw)
    flush()
    if not sections:
        body = (text or "").strip()
        if body:
            sections = [{"kind": "正文", "heading": default_title, "text": body}]
    return sections


def guess_title(text: str, fallback: str) -> str:
    """从文本前几行中挑一个最像“标题”的短句，挑不到就用 fallback。"""
    best = None
    best_score = -999.0
    for idx, line in enumerate((text or "").splitlines()[:24]):
        clean = re.sub(r"^[\s#*>]+", "", line).strip()
        clean = clean.replace("**", "").strip()
        if not (3 <= len(clean) <= 30):
            continue
        if re.fullmatch(r"[\d\s.．、|]+", clean):
            continue
        if clean in SECTION_MARKERS:
            continue
        if clean.endswith(("不", "的", "和", "与", "或", "而", "但")):
            continue
        score = 0.0
        if "|" in clean or "｜" in clean:
            score -= 4.0  # 表格行通常不是标题
        has_punct = bool(re.search(r"[，。；：,.;:?!？！]", clean))
        if not has_punct:
            score += 3.0
        else:
            score -= 2.0
        if idx <= 3:
            score += 1.0
        if 4 <= len(clean) <= 16:
            score += 1.5
        if len(clean) <= 12:
            score += 1.0
        # 单独的疑问句/操作提示通常不是标题
        if clean.endswith(("？", "?", "。", "吗")) or clean.startswith(("请", "①", "②", "③", "1.", "2.", "3.")):
            score -= 2.5
        if score > best_score:
            best_score = score
            best = clean
        # 已找到很像标题的短句时，稍微偏向靠前的行
        if best_score >= 6.0 and idx >= 4:
            break
    return best if best and best_score >= 1.5 else fallback


# ---------------------------------------------------------------------------
# macOS Vision OCR
# ---------------------------------------------------------------------------
def _ensure_ocr_binary() -> Path | None:
    """优先使用 tools/ocr；不存在或过期时尝试用 swiftc 编译。"""
    ensure_dirs()
    bundled = TOOLS_DIR / "ocr"
    if bundled.exists() and (not OCR_SOURCE.exists() or bundled.stat().st_mtime >= OCR_SOURCE.stat().st_mtime):
        return bundled
    target = BIN_DIR / "ocr"
    if target.exists() and target.stat().st_mtime >= OCR_SOURCE.stat().st_mtime:
        return target
    if not OCR_SOURCE.exists():
        return bundled if bundled.exists() else None
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        proc = subprocess.run(
            ["swiftc", "-O", str(OCR_SOURCE), "-o", str(target)],
            capture_output=True,
            text=True,
            timeout=150,
        )
        if proc.returncode == 0 and target.exists():
            return target
    except (OSError, subprocess.SubprocessError):
        pass
    return bundled if bundled.exists() else None


def _rows_from_ocr(raw_lines: list[dict]) -> list[list[dict]]:
    """按 y 坐标分行、行内按 x 排序，尽量恢复阅读顺序。"""
    valid = [x for x in raw_lines if str(x.get("text") or "").strip()]
    valid.sort(key=lambda x: (-float(x.get("y", 0)), float(x.get("x", 0))))
    rows: list[list[dict]] = []
    for item in valid:
        y = float(item.get("y", 0))
        h = float(item.get("h", 0.02)) or 0.02
        placed = False
        for row in rows:
            ry = float(row[0].get("y", 0))
            rh = float(row[0].get("h", h)) or h
            if abs(y - ry) <= max(0.012, min(0.03, (h + rh) * 0.45)):
                row.append(item)
                placed = True
                break
        if not placed:
            rows.append([item])
    for row in rows:
        row.sort(key=lambda x: float(x.get("x", 0)))
    rows.sort(key=lambda row: -sum(float(x.get("y", 0)) for x in row) / len(row))
    return rows


def ocr_image_file(image_path: Path) -> dict:
    """调用 Vision OCR，返回 {text, lines, confidence, low_confidence_lines, error}。"""
    binary = _ensure_ocr_binary()
    if not binary:
        return {
            "text": "",
            "lines": [],
            "confidence": 0.0,
            "low_confidence_lines": [],
            "error": "本机缺少 OCR 组件（需要 macOS 自带的 swiftc / Vision）。可以先把课本内容粘贴为文字。",
        }
    try:
        proc = subprocess.run(
            [str(binary), str(image_path), "zh-Hans", "en-US"],
            capture_output=True,
            timeout=120,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return {"text": "", "lines": [], "confidence": 0.0, "low_confidence_lines": [], "error": f"OCR 执行失败：{exc}"}
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", errors="ignore")[:300]
        return {"text": "", "lines": [], "confidence": 0.0, "low_confidence_lines": [], "error": f"OCR 识别失败：{err or '未知错误'}"}
    try:
        raw = json.loads(proc.stdout.decode("utf-8", errors="ignore") or "[]")
    except json.JSONDecodeError:
        raw = []
    if not isinstance(raw, list):
        raw = []
    rows = _rows_from_ocr(raw)
    texts: list[str] = []
    confidences: list[float] = []
    low: list[dict] = []
    for row in rows:
        parts = []
        for idx, item in enumerate(row):
            text = str(item.get("text") or "").strip()
            if not text:
                continue
            parts.append(text)
            conf = float(item.get("confidence", 0) or 0)
            confidences.append(conf)
            if conf < 0.4:
                low.append({"text": text, "confidence": round(conf, 2)})
        if parts:
            # 同一行里间隔较大的片段视为表格单元格
            line = ""
            for idx, part in enumerate(parts):
                if idx == 0:
                    line = part
                else:
                    prev = row[idx - 1]
                    gap = float(row[idx].get("x", 0)) - (float(prev.get("x", 0)) + float(prev.get("w", 0)))
                    line += ("  |  " if gap > 0.05 else " ") + part
            texts.append(line)
    confidence = round(sum(confidences) / len(confidences), 3) if confidences else 0.0
    return {
        "text": "\n".join(texts).strip(),
        "lines": raw,
        "confidence": confidence,
        "low_confidence_lines": low[:20],
        "error": "",
    }


# ---------------------------------------------------------------------------
# 大模型识图（接入大模型后，照片 / 扫描页优先走这里；失败自动回退本机 OCR）
# ---------------------------------------------------------------------------
def _prepare_image_for_llm(image_path: Path) -> bytes | None:
    """把图片转成适合发给大模型的 JPEG 字节（长边 ≤ VISION_MAX_EDGE）；无法读取时返回 None。"""
    try:
        from PIL import Image, ImageOps

        resampling = getattr(Image, "Resampling", Image)
        with Image.open(image_path) as img:
            img = ImageOps.exif_transpose(img)
            if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
                rgba = img.convert("RGBA")
                bg = Image.new("RGB", rgba.size, (255, 255, 255))
                bg.paste(rgba, mask=rgba.getchannel("A"))
                img = bg
            elif img.mode != "RGB":
                img = img.convert("RGB")
            width, height = img.size
            longest = max(width, height)
            if longest > VISION_MAX_EDGE:
                scale = VISION_MAX_EDGE / float(longest)
                img = img.resize(
                    (max(1, round(width * scale)), max(1, round(height * scale))),
                    resampling.LANCZOS,
                )
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=85, optimize=True)
            return buf.getvalue()
    except Exception:
        return None


def _try_llm_vision(image_path: Path) -> dict | None:
    """若已接入大模型则尝试识图转写。

    返回 None 表示尚未接入大模型（直接走本机 OCR）；
    返回 {"ok": True, "text", "title", "uncertain", "model", ...} 表示识图成功；
    返回 {"ok": False, "error", "model"} 表示识图失败（调用方回退本机 OCR 并提示原因）；
    LLMVisionRefused 直接向上抛出（模型判定图片不属于小学科学课堂内容）。
    """
    from . import llm as llm_mod
    from .config import get_llm_config

    cfg = get_llm_config()
    if not cfg.get("configured"):
        return None
    vision_model = str(cfg.get("vision_model") or cfg.get("model") or "")
    jpeg = _prepare_image_for_llm(image_path)
    if not jpeg:
        return {"ok": False, "error": "图片无法转换给大模型识图（需要 JPG/PNG/WebP 等常见图片格式）", "model": vision_model}
    try:
        result = llm_mod.recognize_material_image_llm(jpeg, "image/jpeg", cfg=cfg)
        return {"ok": True, **result}
    except llm_mod.LLMVisionRefused:
        raise
    except Exception as exc:
        return {"ok": False, "error": str(exc) or type(exc).__name__, "model": vision_model}


def _llm_success_warnings(res: dict) -> list[str]:
    model = res.get("model") or "识图模型"
    warnings = [f"本页由大模型（{model}）识图转写，请对照原图核对。"]
    uncertain = res.get("uncertain") or []
    if uncertain:
        warnings.append(f"有 {len(uncertain)} 处看不清或不确定的内容，已在正文中用 [看不清] 标出，请重点核对。")
    return warnings


# ---------------------------------------------------------------------------
# 各类文件 → 页面列表
# ---------------------------------------------------------------------------
def _save_upload(data: bytes, ext: str) -> str:
    ensure_dirs()
    safe_ext = ext if re.fullmatch(r"\.[a-zA-Z0-9]{1,8}", ext or "") else ".bin"
    name = f"{_uid()}{safe_ext.lower()}"
    (UPLOAD_DIR / name).write_bytes(data)
    return f"/uploads/{name}"


def _make_page(
    text: str,
    *,
    title: str = "",
    page_no: int | None = None,
    label: str = "",
    confidence: float | None = 1.0,
    low_confidence_lines: list[dict] | None = None,
    warnings: list[str] | None = None,
    image_url: str | None = None,
) -> dict:
    text = (text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    clean_title = (title or "").strip() or guess_title(text, "未命名页面")
    return {
        "id": _uid(),
        "page_no": page_no,
        "label": label or (f"第 {page_no} 页" if page_no else "页面 1"),
        "title": clean_title,
        "text": text,
        "sections": detect_sections(text, default_title=clean_title),
        # 大模型识图没有 OCR 置信度概念，返回 None，页面不显示“识别置信度 xx%”以免误导
        "confidence": None if confidence is None else round(max(0.0, min(1.0, confidence)), 3),
        "low_confidence_lines": low_confidence_lines or [],
        "warnings": warnings or [],
        "image_url": image_url,
    }


def split_text_to_pages(text: str, *, page_offset: int = 0, title_hint: str = "") -> list[dict]:
    text = (text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        return []
    # 1) 显式分页符
    raw_parts = re.split(r"\n\s*(?:-{3,}|={3,}|【第\s*\d+\s*页】|第\s*\d+\s*页\s*[-—]?)\s*\n?", "\n" + text + "\n")
    parts = [p.strip() for p in raw_parts if p.strip()]
    if len(parts) <= 1 and len(text) > 1500:
        # 2) 按段落累积分块
        paragraphs = [p.strip() for p in re.split(r"\n\s*\n|\n(?=[#第])", text) if p.strip()]
        if len(paragraphs) <= 1:
            paragraphs = [p.strip() for p in text.splitlines() if p.strip()]
        chunks: list[str] = []
        buf = ""
        for para in paragraphs:
            if buf and len(buf) + len(para) > 1400:
                chunks.append(buf.strip())
                buf = para
            else:
                buf = (buf + "\n" + para).strip() if buf else para
        if buf:
            chunks.append(buf.strip())
        parts = chunks or [text]
    if not parts:
        parts = [text]
    pages = []
    for idx, part in enumerate(parts):
        page_no = page_offset + idx + 1
        is_first = idx == 0
        fallback = title_hint or "页面"
        title = guess_title(part, fallback) if is_first else f"{title_hint or '续页'}（{idx + 1}）"
        pages.append(_make_page(part, title=title, page_no=page_no, label=f"第 {page_no} 页"))
    return pages


def _extract_image(filename: str, data: bytes) -> dict:
    ext = Path(filename).suffix.lower()
    image_url = _save_upload(data, ext)
    image_path = UPLOAD_DIR / Path(image_url).name
    warnings: list[str] = []
    # 已接入大模型时，优先让识图模型直接看图转写（不解答、不扩写）；离题直接报错，其他失败回退本机 OCR
    llm_res = _try_llm_vision(image_path)
    if llm_res and llm_res.get("ok"):
        text = str(llm_res.get("text") or "").strip()
        warnings = _llm_success_warnings(llm_res)
        title = str(llm_res.get("title") or "").strip() or guess_title(text, Path(filename).stem)
        page = _make_page(
            text,
            title=title,
            label=Path(filename).stem[:28],
            confidence=None,
            warnings=warnings,
            image_url=image_url,
        )
        return {"filename": filename, "source_type": "image", "pages": [page], "warnings": warnings}
    if llm_res and not llm_res.get("ok"):
        warnings.append(f"大模型识图失败（{llm_res.get('error') or '未知错误'}），已改用本机 OCR 识别。")
    result = ocr_image_file(image_path)
    if result.get("error"):
        warnings.append(result["error"])
        return {
            "filename": filename,
            "source_type": "image",
            "pages": [_make_page("", title=Path(filename).stem, label=Path(filename).stem, confidence=0.0, warnings=warnings, image_url=image_url)],
            "warnings": warnings,
        }
    text = result["text"]
    confidence = float(result.get("confidence") or 0)
    low = result.get("low_confidence_lines") or []
    if not text:
        warnings.append("没有识别到文字，请检查图片是否清晰，或直接手动输入本页内容。")
    if text and confidence < 0.78:
        warnings.append(f"本页 OCR 平均置信度约 {round(confidence * 100)}%，部分文字可能识别不准，请对照原图核对。")
    if low:
        warnings.append(f"有 {len(low)} 处文字置信度较低，已在下方标出。")
    page = _make_page(
        text,
        title=guess_title(text, Path(filename).stem),
        label=Path(filename).stem[:28],
        confidence=confidence,
        low_confidence_lines=low,
        warnings=warnings,
        image_url=image_url,
    )
    return {"filename": filename, "source_type": "image", "pages": [page], "warnings": warnings}


def _extract_pdf(filename: str, data: bytes) -> dict:
    try:
        try:
            import pymupdf as fitz  # PyMuPDF 新包名
        except ImportError:
            import fitz  # 兼容旧版 PyMuPDF
    except Exception as exc:  # pragma: no cover
        raise ValueError("服务端未安装 PyMuPDF，暂时无法解析 PDF") from exc
    try:
        doc = fitz.open(stream=data, filetype="pdf")
    except Exception as exc:
        raise ValueError("PDF 文件无法打开，可能已损坏或加密") from exc
    pages: list[dict] = []
    all_warnings: list[str] = []
    try:
        total = doc.page_count
        limit = min(total, MAX_PDF_PAGES)
        if total > MAX_PDF_PAGES:
            all_warnings.append(f"PDF 共 {total} 页，演示版先识别前 {MAX_PDF_PAGES} 页。")
        for index in range(limit):
            pdf_page = doc.load_page(index)
            text = (pdf_page.get_text("text") or "").strip()
            page_no = index + 1
            warnings: list[str] = []
            confidence = 1.0
            low: list[dict] = []
            image_url = None
            llm_title = ""
            # 几乎没有文字层 → 视为扫描页，渲染成图片后优先走大模型识图，失败再走本机 OCR
            if len(re.sub(r"\s", "", text)) < 20:
                from .llm import LLMVisionRefused

                try:
                    pix = pdf_page.get_pixmap(matrix=fitz.Matrix(2, 2), alpha=False)
                    ensure_dirs()
                    name = f"{_uid()}_pdf_p{page_no}.png"
                    target = UPLOAD_DIR / name
                    pix.save(str(target))
                    image_url = f"/uploads/{name}"
                    llm_res = None
                    try:
                        llm_res = _try_llm_vision(target)
                    except LLMVisionRefused as exc:
                        raise LLMVisionRefused(f"第 {page_no} 页：{exc}") from exc
                    if llm_res and llm_res.get("ok"):
                        text = llm_res.get("text") or ""
                        llm_title = str(llm_res.get("title") or "").strip()
                        confidence = None
                        low = []
                        warnings.extend(_llm_success_warnings(llm_res))
                    else:
                        if llm_res and not llm_res.get("ok"):
                            warnings.append(f"大模型识图失败（{llm_res.get('error') or '未知错误'}），已改用本机 OCR 识别。")
                        ocr = ocr_image_file(target)
                        if ocr.get("error"):
                            warnings.append(ocr["error"])
                        text = ocr.get("text") or ""
                        confidence = float(ocr.get("confidence") or 0)
                        low = ocr.get("low_confidence_lines") or []
                        if not text and not ocr.get("error"):
                            warnings.append("这一页没有提取到文字。")
                        elif text and confidence < 0.78:
                            warnings.append("扫描页 OCR 置信度较低，请核对文字。")
                except LLMVisionRefused:
                    raise
                except Exception as exc:
                    warnings.append(f"扫描页转图片失败：{exc}")
            clean_text = re.sub(r"[ \t]+\n", "\n", text).strip()
            title = llm_title or guess_title(clean_text, f"第 {page_no} 页")
            pages.append(
                _make_page(
                    clean_text,
                    title=title,
                    page_no=page_no,
                    label=f"第 {page_no} 页 · {title[:16]}",
                    confidence=confidence,
                    low_confidence_lines=low,
                    warnings=warnings,
                    image_url=image_url,
                )
            )
    finally:
        doc.close()
    if not pages:
        raise ValueError("PDF 中没有可读取的页面")
    return {"filename": filename, "source_type": "pdf", "pages": pages, "warnings": all_warnings}


def _extract_docx(filename: str, data: bytes) -> dict:
    try:
        import docx  # python-docx
        from docx.document import Document as _Document
        from docx.table import Table
        from docx.text.paragraph import Paragraph
    except Exception as exc:  # pragma: no cover
        raise ValueError("服务端未安装 python-docx，暂时无法解析 Word 文档") from exc
    try:
        document = docx.Document(io.BytesIO(data))
    except Exception as exc:
        raise ValueError("Word 文档无法打开，可能已损坏") from exc

    blocks: list[dict] = []
    paragraphs = document.paragraphs
    for para in paragraphs:
        text = (para.text or "").strip()
        if not text:
            continue
        style = (para.style.name if para.style is not None else "") or ""
        is_heading = bool(re.match(r"(Heading|Title|标题)", style, re.I))
        blocks.append({"kind": "heading" if is_heading else "para", "text": text})
    # 表格接在文末；若文档主要由表格组成也能被读到
    for tbl in document.tables:
        rows = []
        for row in tbl.rows:
            cells = [re.sub(r"\s+", " ", (c.text or "").strip()) for c in row.cells]
            if any(cells):
                rows.append(" | ".join(cells))
        if rows:
            blocks.append({"kind": "table", "text": "\n".join(rows)})

    groups: list[dict] = []
    current_title = ""
    current_lines: list[str] = []

    def flush():
        nonlocal current_title, current_lines
        if current_lines:
            groups.append({"title": current_title or Path(filename).stem, "text": "\n".join(current_lines)})
        current_title = ""
        current_lines = []

    for block in blocks:
        if block["kind"] == "heading":
            if current_lines:
                flush()
            current_title = block["text"]
        else:
            current_lines.append(block["text"])
    flush()
    if not groups:
        # 只有标题没有正文时，兜底保留标题
        all_text = "\n".join(b["text"] for b in blocks)
        if all_text.strip():
            groups = [{"title": Path(filename).stem, "text": all_text.strip()}]
    pages = []
    for idx, group in enumerate(groups):
        pages.append(
            _make_page(
                group["text"],
                title=group["title"],
                page_no=idx + 1,
                label=f"第 {idx + 1} 节 · {group['title'][:18]}",
            )
        )
    warnings = [] if pages else ["Word 文档中没有读取到文字内容。"]
    return {"filename": filename, "source_type": "docx", "pages": pages, "warnings": warnings}


def _extract_text(filename: str, data: bytes) -> dict:
    text = ""
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            text = data.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    if not text:
        text = data.decode("utf-8", errors="ignore")
    title_hint = re.sub(r"\.(txt|md|markdown)$", "", Path(filename).name, flags=re.I)
    pages = split_text_to_pages(text, title_hint=title_hint)
    warnings = [] if pages else ["文本文件是空的。"]
    return {"filename": filename, "source_type": "text", "pages": pages, "warnings": warnings}


def extract_file(filename: str, data: bytes) -> dict:
    """按扩展名提取文件内容，返回 {filename, source_type, pages, warnings}。"""
    if not data:
        raise ValueError("文件为空")
    safe_name = Path(filename or "未命名文件").name
    ext = Path(safe_name).suffix.lower()
    if ext in IMAGE_EXTS:
        result = _extract_image(safe_name, data)
    elif ext in PDF_EXTS:
        result = _extract_pdf(safe_name, data)
    elif ext in DOCX_EXTS:
        result = _extract_docx(safe_name, data)
    elif ext in TEXT_EXTS:
        result = _extract_text(safe_name, data)
    else:
        raise ValueError(f"暂不支持 {ext or '该'} 格式，请上传 JPG/PNG/WebP 照片、PDF、Word(docx) 或 TXT/MD 文本。")
    result["filename"] = safe_name
    return result
