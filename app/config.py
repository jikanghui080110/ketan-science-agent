"""应用配置：路径、上传限制与大模型（OpenAI 兼容 / Anthropic）参数。"""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
APP_DIR = Path(__file__).resolve().parent
WEB_DIR = ROOT / "web"
LEGACY_DATA_DIR = ROOT / "data"
TOOLS_DIR = ROOT / "tools"
OCR_SOURCE = TOOLS_DIR / "ocr.swift"
APP_DATA_NAME = "Ketan"

MAX_UPLOAD_BYTES = 30 * 1024 * 1024
MAX_PDF_PAGES = 80


def _resolve_data_dir() -> tuple[Path, Path]:
    """返回 (本机数据目录, 旧版项目内 data 目录)。

    数据目录放在系统的“用户数据目录”，与程序代码目录分开：
    - 老师关机、重启、更新或删除程序文件夹，数据都还在；
    - 可用环境变量 SCIQUEST_DATA_DIR 指定其他位置。
    """
    legacy = LEGACY_DATA_DIR
    override = os.getenv("SCIQUEST_DATA_DIR", "").strip()
    if override:
        return Path(override).expanduser().resolve(), legacy
    if sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    elif os.name == "nt":
        base = Path(os.getenv("APPDATA") or (Path.home() / "AppData" / "Roaming"))
    else:
        base = Path(os.getenv("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
    return base / APP_DATA_NAME, legacy


def _migrate_legacy_data(target: Path, legacy: Path) -> None:
    """首次在新数据目录启动时，把旧版项目内 data/ 的数据库与上传文件复制过去（旧文件保留作备份）。"""
    try:
        if target.resolve() == legacy.resolve():
            return
        legacy_db = legacy / "sciquest.db"
        target_db = target / "sciquest.db"
        if target_db.exists() or not legacy_db.exists():
            return
        target.mkdir(parents=True, exist_ok=True)
        shutil.copy2(legacy_db, target_db)
        legacy_uploads = legacy / "uploads"
        if legacy_uploads.is_dir():
            target_uploads = target / "uploads"
            target_uploads.mkdir(parents=True, exist_ok=True)
            for item in legacy_uploads.iterdir():
                if item.is_file():
                    dst = target_uploads / item.name
                    if not dst.exists():
                        shutil.copy2(item, dst)
    except OSError:
        pass


_picked_dir, _legacy_dir = _resolve_data_dir()
try:
    _picked_dir.mkdir(parents=True, exist_ok=True)
    # 仅在使用系统默认用户数据目录时迁移旧数据；显式指定 SCIQUEST_DATA_DIR（测试/临时目录）时不复制正式数据。
    if not os.getenv("SCIQUEST_DATA_DIR", "").strip():
        # 1) 早先版本用过中文目录名“科探”，优先从它迁移到新的英文目录 Ketan
        _old_cn_dir = _picked_dir.parent / "科探"
        if _old_cn_dir != _picked_dir and _old_cn_dir.exists():
            _migrate_legacy_data(_picked_dir, _old_cn_dir)
        # 2) 更早版本数据在项目内 data/，若新目录仍为空则从它复制
        _migrate_legacy_data(_picked_dir, _legacy_dir)
    DATA_DIR = _picked_dir
except OSError:
    # 极少数无法写入用户目录的环境，退回项目内 data/，保证仍可运行
    DATA_DIR = _legacy_dir

UPLOAD_DIR = DATA_DIR / "uploads"
BIN_DIR = DATA_DIR / "bin"
DB_PATH = DATA_DIR / "sciquest.db"
DATA_DIR_IS_LEGACY = DATA_DIR == LEGACY_DATA_DIR



def load_dotenv(path: Path | None = None) -> None:
    """极简 .env 解析：不覆盖已存在的环境变量，避免额外依赖。"""
    env_path = path or (ROOT / ".env")
    if not env_path.exists():
        return
    try:
        for raw in env_path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip().strip('"').strip("'")
            if key and key not in os.environ:
                os.environ[key] = value
    except OSError:
        pass


load_dotenv()


def ensure_dirs() -> None:
    for directory in (DATA_DIR, UPLOAD_DIR, BIN_DIR):
        directory.mkdir(parents=True, exist_ok=True)


def _llm_runtime_params() -> dict:
    try:
        timeout = float(os.getenv("LLM_TIMEOUT", "180"))
    except ValueError:
        timeout = 180.0
    try:
        max_tokens = int(os.getenv("LLM_MAX_TOKENS", "7000"))
    except ValueError:
        max_tokens = 7000
    try:
        temperature = float(os.getenv("LLM_TEMPERATURE", "0.4") or 0.4)
    except ValueError:
        temperature = 0.4
    return {
        "timeout": timeout,
        "max_tokens": max_tokens,
        "temperature": temperature,
        "json_mode": os.getenv("LLM_JSON_MODE", "true").strip().lower() not in ("0", "false", "no"),
    }


def llm_config_from_values(
    provider: str,
    api_key: str,
    base_url: str,
    model: str,
    *,
    source: str = "custom",
    vision_model: str = "",
) -> dict:
    """按“服务商 + Key + 接口地址 + 模型名”组装配置，空地址/模型名自动补该服务商默认值。

    vision_model 为可选的“识图模型”：留空时与主模型相同（要求主模型支持图片输入）。
    """
    provider = str(provider or "").strip().lower()
    api_key = str(api_key or "").strip()
    base_url = str(base_url or "").strip()
    model = str(model or "").strip()
    vision_model = str(vision_model or "").strip()
    if provider in ("anthropic", "claude"):
        provider = "anthropic"
        base_url = base_url or "https://api.anthropic.com"
        model = model or "claude-sonnet-5-5"
    else:
        provider = "openai"
        # 默认走国内可用的 DeepSeek（OpenAI 兼容接口）；可在页面或 .env 里改成任意服务商
        base_url = base_url or "https://api.deepseek.com/v1"
        model = model or "deepseek-flash"
    configured = bool(api_key and model)
    cfg = {
        "configured": configured,
        "provider": provider,
        "api_key": api_key,
        "base_url": base_url.rstrip("/"),
        "model": model,
        "vision_model": vision_model or model,
        "source": source if configured else "offline",
    }
    cfg.update(_llm_runtime_params())
    return cfg


def get_llm_config() -> dict:
    """读取大模型配置。未配置 API Key 时返回 configured=False（离线演示模式）。

    优先级：页面“接入大模型”保存的配置（存于本机 SQLite）> 项目 .env / 显式环境变量。
    注意：只读取本项目的 LLM_API_KEY / LLM_PROVIDER 等显式配置，不自动读取系统里其他
    程序的 OPENAI_API_KEY / DEEPSEEK_API_KEY 等变量，避免误用未授权的额度。
    """
    load_dotenv()
    saved = None
    try:
        from .llm_settings import get_saved_llm_config

        saved = get_saved_llm_config()
    except Exception:
        saved = None
    if saved:
        cfg = llm_config_from_values(
            saved["provider"],
            saved["api_key"],
            saved["base_url"],
            saved["model"],
            source="saved",
            vision_model=saved.get("vision_model", ""),
        )
        cfg["saved"] = True
        return cfg
    cfg = llm_config_from_values(
        os.getenv("LLM_PROVIDER", ""),
        os.getenv("LLM_API_KEY", ""),
        os.getenv("LLM_BASE_URL", ""),
        os.getenv("LLM_MODEL", ""),
        source="env",
        vision_model=os.getenv("LLM_VISION_MODEL", ""),
    )
    cfg["saved"] = False
    return cfg


def public_llm_status() -> dict:
    cfg = get_llm_config()
    return {
        "configured": cfg["configured"],
        "source": cfg.get("source", "offline"),
        "provider": cfg["provider"],
        "model": cfg["model"] if cfg["configured"] else "",
        "vision_model": cfg.get("vision_model", "") if cfg["configured"] else "",
        "base_url": cfg["base_url"],
    }
