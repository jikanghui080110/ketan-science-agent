"""页面/接口保存的大模型接入配置（保存在本机 SQLite 的 settings 表中）。

- 用户在页面“接入大模型”里填写服务商、API Key、接口地址、模型名后保存在这里；
- `config.get_llm_config()` 读取时优先使用这里保存的配置，其次是项目 `.env` / 显式环境变量；
- 接口返回给前端时只给掩码后的 Key（如 `sk-••••••abcd`），不会把明文 Key 发回浏览器。
"""
from __future__ import annotations

import json
from datetime import datetime

from . import db

SETTING_KEY = "llm_config"

PROVIDER_DEFAULTS: dict[str, dict[str, str]] = {
    "openai": {
        "label": "OpenAI 兼容接口（国内主流大模型通用）",
        "base_url": "https://api.deepseek.com/v1",
        "model": "deepseek-flash",
    },
    # Anthropic 协议仅作后端兼容保留，不在页面“常用服务商/接口类型”中展示
    "anthropic": {
        "label": "Anthropic Claude",
        "base_url": "https://api.anthropic.com",
        "model": "claude-sonnet-5-5",
    },
}

# 国内常见服务商预设（前端下拉用；模型名为各家官网当前推荐，可在页面手动修改，以控制台实际可用模型为准）
PROVIDER_PRESETS = [
    {"id": "deepseek", "label": "DeepSeek", "provider": "openai", "base_url": "https://api.deepseek.com/v1", "model": "deepseek-flash"},
    {"id": "qwen", "label": "通义千问（阿里云百炼）", "provider": "openai", "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1", "model": "qwen3.7-plus"},
    {"id": "doubao", "label": "豆包 / 火山方舟", "provider": "openai", "base_url": "https://ark.cn-beijing.volces.com/api/v3", "model": "doubao-seed-2-2-turbo-261215"},
    {"id": "kimi", "label": "Kimi（Moonshot）", "provider": "openai", "base_url": "https://api.moonshot.cn/v1", "model": "kimi-k3.1-pro"},
    {"id": "zhipu", "label": "智谱 GLM", "provider": "openai", "base_url": "https://open.bigmodel.cn/api/paas/v4", "model": "glm-5.3-flash"},
    {"id": "custom", "label": "其他兼容接口（自定义 / 中转服务）", "provider": "openai", "base_url": "", "model": ""},
]


def normalize_provider(value: str | None) -> str:
    provider = str(value or "").strip().lower()
    if provider in ("anthropic", "claude"):
        return "anthropic"
    return "openai"


def mask_api_key(key: str | None) -> str:
    key = str(key or "").strip()
    if not key:
        return ""
    if len(key) <= 8:
        return "•" * len(key)
    return f"{key[:3]}••••••{key[-4:]}"


def _read() -> dict | None:
    raw = db.get_setting(SETTING_KEY)
    if not raw:
        return None
    try:
        data = json.loads(raw)
    except (TypeError, ValueError):
        return None
    if not isinstance(data, dict):
        return None
    api_key = str(data.get("api_key") or "").strip()
    if not api_key:
        return None
    provider = normalize_provider(data.get("provider"))
    defaults = PROVIDER_DEFAULTS[provider]
    base_url = str(data.get("base_url") or "").strip() or defaults["base_url"]
    model = str(data.get("model") or "").strip() or defaults["model"]
    return {
        "provider": provider,
        "api_key": api_key,
        "base_url": base_url.rstrip("/"),
        "model": model,
        "vision_model": str(data.get("vision_model") or "").strip(),
        "updated_at": str(data.get("updated_at") or ""),
    }


def get_saved_llm_config() -> dict | None:
    """返回页面保存的接入配置（含明文 api_key，仅后端内部使用）；没有则返回 None。"""
    try:
        return _read()
    except Exception:
        return None


def save_llm_config(
    *,
    provider: str | None = None,
    api_key: str | None = None,
    base_url: str | None = None,
    model: str | None = None,
    vision_model: str | None = None,
) -> dict:
    """保存或更新页面填写的接入配置。

    - `api_key` 留空表示沿用已保存的 Key；首次保存必须填写；
    - 接口地址 / 模型名留空时：同一服务商沿用已保存值，否则使用该服务商默认值；
    - `vision_model` 留空表示识图也用主模型；传 None（未提交该字段）时沿用已保存值。
    """
    existing = _read()
    provider_norm = normalize_provider(provider if provider and str(provider).strip() else (existing["provider"] if existing else "openai"))
    key = str(api_key or "").strip()
    if not key and existing:
        key = existing["api_key"]
    if not key:
        raise ValueError("请填写大模型 API Key。")
    defaults = PROVIDER_DEFAULTS[provider_norm]
    same_provider = bool(existing and existing["provider"] == provider_norm)
    base_val = str(base_url or "").strip() or (existing["base_url"] if same_provider else defaults["base_url"])
    model_val = str(model or "").strip() or (existing["model"] if same_provider else defaults["model"])
    if vision_model is None:
        vision_val = existing.get("vision_model", "") if same_provider else ""
    else:
        vision_val = str(vision_model).strip()
    record = {
        "provider": provider_norm,
        "api_key": key,
        "base_url": base_val.rstrip("/"),
        "model": model_val,
        "vision_model": vision_val,
        "updated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
    }
    db.set_setting(SETTING_KEY, json.dumps(record, ensure_ascii=False))
    return record


def clear_llm_config() -> None:
    db.delete_setting(SETTING_KEY)


def resolve_candidate(payload: dict | None) -> dict:
    """把“测试连接”表单里的内容（Key 可为空）+ 已保存配置 / 环境变量解析成临时配置，不保存。"""
    from .config import get_llm_config, llm_config_from_values

    payload = payload or {}
    effective = get_llm_config()
    existing = get_saved_llm_config()

    provider_in = payload.get("provider")
    provider = normalize_provider(
        provider_in if provider_in and str(provider_in).strip() else (existing["provider"] if existing else effective["provider"])
    )
    defaults = PROVIDER_DEFAULTS[provider]

    api_key = str(payload.get("api_key") or "").strip()
    if not api_key and existing and existing["provider"] == provider:
        api_key = existing["api_key"]
    if not api_key and effective.get("configured") and effective.get("provider") == provider:
        api_key = effective.get("api_key", "")
    if not api_key:
        raise ValueError("请先填写 API Key，再测试连接。")

    base_in = str(payload.get("base_url") or "").strip()
    model_in = str(payload.get("model") or "").strip()
    same_saved = bool(existing and existing["provider"] == provider)
    same_env = bool(effective.get("configured") and effective.get("provider") == provider)
    base_url = base_in or (existing["base_url"] if same_saved else (effective["base_url"] if same_env and effective.get("source") == "env" else defaults["base_url"]))
    model = model_in or (existing["model"] if same_saved else (effective["model"] if same_env and effective.get("source") == "env" else defaults["model"]))
    vision_in = payload.get("vision_model")
    if vision_in is None:
        vision_model = existing.get("vision_model", "") if same_saved else ""
    else:
        vision_model = str(vision_in).strip()
    return llm_config_from_values(provider, api_key, base_url, model, source="candidate", vision_model=vision_model)


def public_llm_settings() -> dict:
    """返回给页面的安全配置视图：Key 只显示掩码；同时附带内置提示词全文供查看。"""
    from .config import get_llm_config

    cfg = get_llm_config()
    saved = get_saved_llm_config()
    prompts = []
    try:
        from .llm import GENERATION_SCHEMA_HINT, GENERATION_SYSTEM, GRADING_SYSTEM, VISION_PROMPT, VISION_SYSTEM

        prompts = [
            {
                "id": "generation",
                "title": "内置提示词 ① · 生成互动学习包",
                "desc": "填写 API Key 后，每次生成学习包都会自动带上这份提示词：要求模型按小学科学教研规范，输出与内置范例同结构的案例、互动活动、分层题与评分点（JSON）。",
                "text": GENERATION_SYSTEM + "\n\n" + GENERATION_SCHEMA_HINT,
            },
            {
                "id": "grading",
                "title": "内置提示词 ② · 开放题批改与追问",
                "desc": "学生提交开放题或回复追问时自动带上：按评分点判断是否答到，并生成不直接透露答案的苏格拉底式追问。",
                "text": GRADING_SYSTEM,
            },
            {
                "id": "vision",
                "title": "内置提示词 ③ · 大模型识图转写",
                "desc": "上传照片或扫描版 PDF 时自动带上：只把图上可见的小学科学教材/试卷内容按栏目转写为固定 JSON，不解答、不扩写、不编造，看不清标 [看不清]；同样带课堂范围与安全规则。",
                "text": VISION_SYSTEM + "\n\n" + VISION_PROMPT,
            },
        ]
    except Exception:
        prompts = []
    return {
        "configured": cfg["configured"],
        "source": cfg.get("source", "offline"),
        "provider": cfg["provider"],
        "base_url": cfg["base_url"],
        "model": cfg["model"] if cfg["configured"] else "",
        "vision_model": cfg.get("vision_model", "") if cfg["configured"] else "",
        "api_key_masked": mask_api_key(cfg["api_key"]) if cfg["configured"] else "",
        "has_saved_key": bool(saved),
        "saved": (
            {
                "provider": saved["provider"],
                "base_url": saved["base_url"],
                "model": saved["model"],
                "vision_model": saved.get("vision_model", ""),
                "api_key_masked": mask_api_key(saved["api_key"]),
                "updated_at": saved["updated_at"],
            }
            if saved
            else None
        ),
        # 页面只展示国内主流大模型通用的 OpenAI 兼容协议；Anthropic 协议仅留作后端兼容
        "providers": [
            {"id": "openai", "label": PROVIDER_DEFAULTS["openai"]["label"], "default_base_url": PROVIDER_DEFAULTS["openai"]["base_url"], "default_model": PROVIDER_DEFAULTS["openai"]["model"]},
        ],
        "presets": PROVIDER_PRESETS,
        "prompts": prompts,
    }
