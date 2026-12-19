"""FastAPI 入口：材料提取、学习包生成、批改追问、教师审核与学习统计。"""
from __future__ import annotations

import io
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import zipfile
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from urllib.parse import quote
from uuid import uuid4

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from . import config as app_config
from . import db, llm_settings
from .config import (
    MAX_UPLOAD_BYTES,
    ROOT,
    UPLOAD_DIR,
    WEB_DIR,
    ensure_dirs,
    get_llm_config,
    public_llm_status,
)
from .demo_generator import DemoGenerator
from .extraction import _ensure_ocr_binary, extract_file
from .grading import grade_open, grade_single_choice
from .llm import LLMError, LLMVisionRefused, generate_learning_pack_llm, test_llm_connection
from .pack_utils import normalize_pack, now_iso, uid
from .samples import get_sample, list_sample_summaries
from .schemas import GenerateRequest, GradeRequest, LLMSettingsIn, MaterialIn, PackPatch


@asynccontextmanager
async def lifespan(_: FastAPI):
    ensure_dirs()
    db.init_db()
    yield


app = FastAPI(title="小学科学互动学习智能体 Demo", version="0.1.0", lifespan=lifespan)
ensure_dirs()
db.init_db()

app.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")
app.mount("/uploads", StaticFiles(directory=str(UPLOAD_DIR)), name="uploads")
SAMPLE_MATERIAL_DIR = ROOT / "sample_materials"
SAMPLE_MATERIAL_DIR.mkdir(parents=True, exist_ok=True)
app.mount("/sample_materials", StaticFiles(directory=str(SAMPLE_MATERIAL_DIR)), name="sample_materials")


@app.middleware("http")
async def no_cache_for_app(request: Request, call_next):
    response = await call_next(request)
    if (
        request.url.path.startswith("/api/")
        or request.url.path in ("/", "/sw.js", "/manifest.webmanifest")
        or request.url.path.startswith("/static/")
    ):
        response.headers["Cache-Control"] = "no-store"
    return response


# ---------------------------------------------------------------------------
# 页面与健康检查
# ---------------------------------------------------------------------------
@app.get("/", include_in_schema=False)
async def index():
    return FileResponse(WEB_DIR / "index.html")


@app.get("/favicon.ico", include_in_schema=False)
async def favicon():
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# PWA：应用清单与 Service Worker（本地 127.0.0.1 即可安装为桌面/程序坞应用）
# ---------------------------------------------------------------------------
@app.get("/manifest.webmanifest", include_in_schema=False)
async def pwa_manifest():
    path = WEB_DIR / "manifest.webmanifest"
    if not path.exists():
        raise HTTPException(status_code=404, detail="应用清单不存在")
    return FileResponse(path, media_type="application/manifest+json")


@app.get("/sw.js", include_in_schema=False)
async def pwa_service_worker():
    path = WEB_DIR / "sw.js"
    if not path.exists():
        raise HTTPException(status_code=404, detail="Service Worker 不存在")
    return FileResponse(
        path,
        media_type="application/javascript; charset=utf-8",
        headers={"Service-Worker-Allowed": "/", "Cache-Control": "no-store"},
    )


@app.get("/api/health")
async def health():
    ocr_available = await run_in_threadpool(_ensure_ocr_binary) is not None
    return {
        "ok": True,
        "version": app.version,
        "llm": public_llm_status(),
        "ocr": {"available": ocr_available},
    }


# ---------------------------------------------------------------------------
# 大模型接入设置（页面填写 API Key；保存在本机 data/sciquest.db，即时生效、无需重启）
# ---------------------------------------------------------------------------
@app.get("/api/llm/settings")
async def llm_settings_get():
    return llm_settings.public_llm_settings()


@app.put("/api/llm/settings")
async def llm_settings_put(payload: LLMSettingsIn):
    try:
        llm_settings.save_llm_config(
            provider=payload.provider,
            api_key=payload.api_key,
            base_url=payload.base_url,
            model=payload.model,
            vision_model=payload.vision_model,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return llm_settings.public_llm_settings()


@app.delete("/api/llm/settings")
async def llm_settings_delete():
    llm_settings.clear_llm_config()
    return llm_settings.public_llm_settings()


@app.post("/api/llm/test")
async def llm_test(payload: LLMSettingsIn | None = None):
    try:
        cfg = llm_settings.resolve_candidate(payload.model_dump() if payload else None)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return await run_in_threadpool(test_llm_connection, cfg)


# ---------------------------------------------------------------------------
# 示范材料
# ---------------------------------------------------------------------------
@app.get("/api/samples")
async def samples_list():
    return {"samples": list_sample_summaries()}


@app.get("/api/samples/{sample_id}")
async def sample_detail(sample_id: str):
    sample = get_sample(sample_id)
    if not sample:
        raise HTTPException(status_code=404, detail="没有找到这个示范材料。")
    return sample


# ---------------------------------------------------------------------------
# 材料提取与保存
# ---------------------------------------------------------------------------
@app.post("/api/extract/file")
async def extract_uploaded_file(request: Request, filename: str = Query("未命名文件")):
    data = await request.body()
    if not data:
        raise HTTPException(status_code=400, detail="没有收到文件内容，请重新选择文件。")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail=f"单个文件不能超过 {MAX_UPLOAD_BYTES // (1024 * 1024)}MB，请压缩或拆分后再上传。")
    safe_filename = filename.strip() or "未命名文件"
    try:
        result = await run_in_threadpool(extract_file, safe_filename, data)
    except LLMVisionRefused as exc:
        # 模型判定图片不属于小学科学课堂内容：直接告诉老师原因，不退回本机 OCR
        raise HTTPException(status_code=502, detail=str(exc))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:  # pragma: no cover
        raise HTTPException(status_code=500, detail=f"文件解析失败：{type(exc).__name__}: {exc}")
    return result


@app.post("/api/materials")
async def create_material(payload: MaterialIn):
    pages = [p.model_dump() for p in payload.pages if p.text.strip()]
    if not pages:
        raise HTTPException(status_code=400, detail="材料里没有可用的文字内容。请至少保留一页有文字的页面，或先手动输入/粘贴内容。")
    material = {
        "id": uid("mat"),
        "title": (payload.title or "未命名材料").strip()[:120],
        "source_type": payload.source_type or "text",
        "pages": pages,
        "warnings": payload.warnings or [],
        "created_at": now_iso(),
    }
    db.save_material(material)
    return material


# ---------------------------------------------------------------------------
# 学习包生成与读取
# ---------------------------------------------------------------------------
@app.post("/api/packs/generate")
async def generate_pack(req: GenerateRequest):
    material = db.get_material(req.material_id)
    if not material:
        raise HTTPException(status_code=404, detail="找不到这份学习材料，请重新上传或选择示范材料。")
    if not any(str(p.get("text") or "").strip() for p in material.get("pages") or []):
        raise HTTPException(status_code=400, detail="所选材料没有可用的文字内容。")
    options = req.options.model_dump()
    cfg = get_llm_config()

    if cfg["configured"] and not options.get("force_demo"):
        try:
            pack = await run_in_threadpool(generate_learning_pack_llm, material, options)
        except LLMError as exc:
            raise HTTPException(status_code=502, detail=f"大模型生成失败：{exc}")
    else:
        pack = await run_in_threadpool(DemoGenerator.generate, material, options)

    pack["material_id"] = material["id"]
    pack["created_at"] = now_iso()
    pack["updated_at"] = pack["created_at"]
    db.save_pack(pack)
    return pack


@app.get("/api/packs")
async def packs_list(limit: int = Query(30, ge=1, le=100)):
    return {"packs": db.list_packs(limit=limit)}


@app.get("/api/packs/{pack_id}")
async def pack_detail(pack_id: str):
    pack = db.get_pack(pack_id)
    if not pack:
        raise HTTPException(status_code=404, detail="学习包不存在或已被删除。")
    return pack


@app.patch("/api/packs/{pack_id}")
async def pack_update(pack_id: str, patch: PackPatch):
    pack = db.get_pack(pack_id)
    if not pack:
        raise HTTPException(status_code=404, detail="学习包不存在或已被删除。")
    updates = patch.model_dump(exclude_unset=True, exclude_none=True)
    if "review_status" in updates and updates["review_status"] not in ("pending", "approved", "needs_revision"):
        raise HTTPException(status_code=400, detail="审核状态不合法。")
    merged = dict(pack)
    merged.update(updates)
    normalized = normalize_pack(merged, new_id=False, material_id=pack.get("material_id"))
    # 保留审核与生成信息
    normalized["created_at"] = pack.get("created_at", normalized.get("created_at"))
    normalized["review_status"] = merged.get("review_status", pack.get("review_status", "pending"))
    normalized["review_note"] = str(merged.get("review_note") or "")
    if merged.get("review_status") == "approved":
        normalized["reviewed_at"] = now_iso()
    db.save_pack(normalized)
    return normalized


@app.delete("/api/packs/{pack_id}")
async def pack_delete(pack_id: str):
    ok = db.delete_pack(pack_id)
    if not ok:
        raise HTTPException(status_code=404, detail="学习包不存在或已被删除。")
    return {"ok": True}


# ---------------------------------------------------------------------------
# 批改与追问
# ---------------------------------------------------------------------------
def _find_question(pack: dict, question_id: str) -> dict:
    for q in pack.get("questions") or []:
        if q.get("id") == question_id:
            return q
    raise HTTPException(status_code=404, detail="题目不存在，可能已被老师删除，请刷新页面。")


@app.post("/api/packs/{pack_id}/questions/{question_id}/grade")
async def grade_question(pack_id: str, question_id: str, req: GradeRequest):
    pack = db.get_pack(pack_id)
    if not pack:
        raise HTTPException(status_code=404, detail="学习包不存在或已被删除。")
    question = _find_question(pack, question_id)

    if question.get("type") == "single_choice":
        selected = req.selected_index
        if selected is None and str(req.answer or "").strip().isdigit():
            selected = int(str(req.answer).strip())
        try:
            result = grade_single_choice(pack, question, selected)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        db.log_attempt(pack_id, question_id, str(selected), result)
        return {"question_id": question_id, **result}

    answer_text = str(req.answer or "").strip()
    reply_text = str(req.reply or "").strip() if req.reply is not None else ""
    if not answer_text and not reply_text:
        raise HTTPException(status_code=400, detail="请先写下你的想法，再提交批改。")
    if reply_text and not answer_text:
        raise HTTPException(status_code=400, detail="缺少最初的作答，请刷新页面后重试。")
    result = await run_in_threadpool(
        grade_open,
        pack,
        question,
        answer=answer_text,
        reply=reply_text or None,
        history=req.history or [],
    )
    db.log_attempt(pack_id, question_id, answer_text + (("\n补充：" + reply_text) if reply_text else ""), result)
    return {"question_id": question_id, **result}


@app.get("/api/packs/{pack_id}/stats")
async def pack_stats(pack_id: str):
    pack = db.get_pack(pack_id)
    if not pack:
        raise HTTPException(status_code=404, detail="学习包不存在或已被删除。")
    raw_stats = {item["question_id"]: item for item in db.attempt_stats(pack_id)}
    questions = []
    for q in pack.get("questions") or []:
        qid = q.get("id")
        stat = raw_stats.get(qid, {"question_id": qid, "attempts": 0, "graded_attempts": 0, "average_percent": None, "top_misconceptions": []})
        questions.append(
            {
                "question_id": qid,
                "stem": q.get("stem", ""),
                "type": q.get("type", ""),
                "level": q.get("level", ""),
                **stat,
            }
        )
    return {
        "pack_id": pack_id,
        "note": "统计仅来自本机、匿名记录，用于了解题目作答情况，不显示学生姓名，也不进行学生排名。",
        "questions": questions,
    }


# ---------------------------------------------------------------------------
# 学习进度（存本机数据库：清浏览器缓存、换浏览器也不丢；保留前端 localStorage 作为缓存）
# ---------------------------------------------------------------------------
@app.get("/api/packs/{pack_id}/progress")
async def pack_progress_get(pack_id: str):
    if not db.get_pack(pack_id):
        raise HTTPException(status_code=404, detail="学习包不存在或已被删除。")
    return {"pack_id": pack_id, "progress": db.get_progress(pack_id)}


@app.put("/api/packs/{pack_id}/progress")
async def pack_progress_put(pack_id: str, request: Request):
    if not db.get_pack(pack_id):
        raise HTTPException(status_code=404, detail="学习包不存在或已被删除。")
    try:
        payload = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="学习进度格式不正确。")
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="学习进度格式不正确。")
    return {"ok": True, "pack_id": pack_id, "progress": db.save_progress(pack_id, payload)}


# ---------------------------------------------------------------------------
# 本机数据：位置、备份导出、备份导入、打开数据文件夹
# ---------------------------------------------------------------------------
@app.get("/api/data/info")
async def data_info():
    db_path = Path(db.DB_PATH)
    upload_dir = Path(UPLOAD_DIR)
    uploads_count = 0
    if upload_dir.is_dir():
        uploads_count = sum(1 for item in upload_dir.iterdir() if item.is_file())
    return {
        "data_dir": str(app_config.DATA_DIR),
        "db_path": str(db_path),
        "db_size": db_path.stat().st_size if db_path.exists() else 0,
        "uploads_dir": str(upload_dir),
        "uploads_count": uploads_count,
        "legacy_dir_used": bool(app_config.DATA_DIR_IS_LEGACY),
        "platform": sys.platform,
        "counts": db.data_counts(),
    }


def _sqlite_snapshot_bytes() -> bytes:
    """用 SQLite 在线备份生成一致的数据库快照（避免下载到写入一半的数据）。"""
    with tempfile.TemporaryDirectory(prefix="sciquest-backup-") as tmp:
        snapshot = Path(tmp) / "sciquest.db"
        src = sqlite3.connect(str(db.DB_PATH), timeout=10)
        try:
            dst = sqlite3.connect(str(snapshot))
            try:
                src.backup(dst)
            finally:
                dst.close()
        finally:
            src.close()
        return snapshot.read_bytes()


@app.get("/api/data/backup")
async def data_backup():
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("sciquest.db", _sqlite_snapshot_bytes())
        manifest = {
            "app": "科探 · 小学科学互动学习智能体",
            "format": 1,
            "exported_at": datetime.now().astimezone().isoformat(timespec="seconds"),
            "counts": db.data_counts(),
        }
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        upload_dir = Path(UPLOAD_DIR)
        if upload_dir.is_dir():
            for item in sorted(upload_dir.iterdir()):
                if item.is_file():
                    zf.write(item, f"uploads/{item.name}")
    filename = f"科探备份_{datetime.now().strftime('%Y%m%d_%H%M%S')}.zip"
    return Response(
        content=buffer.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(filename)}"},
    )


@app.post("/api/data/restore")
async def data_restore(request: Request):
    data = await request.body()
    if not data:
        raise HTTPException(status_code=400, detail="没有收到备份文件内容。")
    if len(data) > 300 * 1024 * 1024:
        raise HTTPException(status_code=413, detail="备份文件过大（上限 300MB）。")
    try:
        zf = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="这不是有效的备份 zip 文件。")
    with zf:
        names = zf.namelist()
        if "sciquest.db" not in names:
            raise HTTPException(status_code=400, detail="备份文件里缺少数据库 sciquest.db，不是科探导出的备份。")
        for name in names:
            if name.startswith("/") or ".." in Path(name).parts:
                raise HTTPException(status_code=400, detail="备份文件包含不安全的路径，已拒绝导入。")
        db_bytes = zf.read("sciquest.db")
        if not db_bytes.startswith(b"SQLite format 3"):
            raise HTTPException(status_code=400, detail="备份里的数据库文件已损坏。")
        uploads_entries = []
        for name in names:
            if not name.startswith("uploads/") or name.endswith("/"):
                continue
            if zf.getinfo(name).file_size > MAX_UPLOAD_BYTES:
                continue
            uploads_entries.append((name, zf.read(name)))
    with tempfile.TemporaryDirectory(prefix="sciquest-restore-") as tmp:
        candidate = Path(tmp) / "sciquest.db"
        candidate.write_bytes(db_bytes)
        try:
            conn = sqlite3.connect(str(candidate))
            try:
                tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            finally:
                conn.close()
        except sqlite3.Error:
            raise HTTPException(status_code=400, detail="备份里的数据库无法读取。")
        missing = {"packs", "materials", "attempts"} - tables
        if missing:
            raise HTTPException(status_code=400, detail="备份数据库缺少必要的数据表，不是科探导出的备份。")
        # 当前数据先另存一份，再原子替换
        db_path = Path(db.DB_PATH)
        db_path.parent.mkdir(parents=True, exist_ok=True)
        if db_path.exists():
            stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
            shutil.copy2(db_path, db_path.with_name(db_path.name + f".before_restore_{stamp}"))
        shutil.copy2(candidate, db_path)
    upload_dir = Path(UPLOAD_DIR)
    upload_dir.mkdir(parents=True, exist_ok=True)
    for name, content in uploads_entries:
        (upload_dir / Path(name).name).write_bytes(content)
    return {"ok": True, "restored_at": datetime.now().astimezone().isoformat(timespec="seconds"), "counts": db.data_counts()}


@app.post("/api/data/open-folder")
async def data_open_folder():
    folder = str(app_config.DATA_DIR)
    try:
        if sys.platform == "darwin":
            subprocess.Popen(["open", folder])
        elif os.name == "nt":
            os.startfile(folder)  # type: ignore[attr-defined]
        else:
            subprocess.Popen(["xdg-open", folder])
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"无法自动打开文件夹：{exc}")
    return {"ok": True, "data_dir": folder}


@app.exception_handler(HTTPException)
async def http_exception_handler(_: Request, exc: HTTPException):
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


@app.exception_handler(Exception)
async def unhandled_exception_handler(_: Request, exc: Exception):  # pragma: no cover
    return JSONResponse(status_code=500, content={"detail": f"服务内部错误：{type(exc).__name__}"})
