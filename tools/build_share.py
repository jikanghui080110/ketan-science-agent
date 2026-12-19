#!/usr/bin/env python3
"""把 Demo 前端打成“单个 HTML 文件”（微信分享版）。

产物是一个自包含 HTML：内联 CSS、前端 JS、离线运行时（tools/share_runtime.js）、
5 个主题蓝图的预生成学习包与 5 份示范材料；双击即可在浏览器离线打开，也可直接发微信。
数据只保存在打开者浏览器的 localStorage，不发起任何网络请求。

用法：
    python3 tools/build_share.py                       # 输出到 分享版/科探_小学科学互动学习Demo.html
    python3 tools/build_share.py --copy-desktop        # 同时复制一份到桌面
    python3 tools/build_share.py --llm-demo --copy-desktop   # 生成“接入大模型效果演示”单文件（模拟已接入状态）
    python3 tools/build_share.py --out 某路径.html
"""
from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from app.demo_generator import DemoGenerator  # noqa: E402
from app.samples import SAMPLES, list_sample_summaries  # noqa: E402

WEB = ROOT / "web"
JS_ORDER = ["utils.js", "api.js", "widgets.js", "questions.js", "teacher.js", "app.js"]
EXPECTED_BLUEPRINTS = {
    "nutrition": "nutrition",
    "growth": "growth",
    "water_cycle": "water_cycle",
    "photosynthesis": "photosynthesis",
    "light": "light",
}
SEED_ORDER = [
    {"bp": "nutrition", "id": "pack_demo_nutrition", "minutes_ago": 6},
    {"bp": "water_cycle", "id": "pack_demo_water_cycle", "minutes_ago": 24},
]
DEFAULT_OUT = ROOT / "分享版" / "科探_小学科学互动学习Demo.html"
DESKTOP_NAME = "科探互动学习Demo_微信分享版.html"
LLM_DEMO_OUT = ROOT / "分享版" / "科探_接入大模型效果演示.html"
LLM_DEMO_DESKTOP_NAME = "科探_接入大模型效果演示_微信分享版.html"


def strip_module(src: str) -> str:
    """去掉 ES Module 的 import / export 语句，便于按顺序拼进同一个 IIFE。"""
    out: list[str] = []
    skipping = False
    for line in src.splitlines():
        stripped = line.strip()
        if skipping:
            if re.search(r"""from\s+['"]\.[^'"]+['"]""", line):
                skipping = False
            continue
        if stripped.startswith("import "):
            if re.search(r"""from\s+['"]\.[^'"]+['"]""", line):
                continue
            skipping = True
            continue
        if line.startswith("export "):
            line = line[len("export "):]
        out.append(line)
    result = "\n".join(out)
    leftover = [ln for ln in result.splitlines() if re.match(r"^\s*(import|export)\s", ln)]
    if leftover:
        raise SystemExit(f"模块中仍有未处理的 import/export：{leftover[:3]}")
    return result


def build_bundle() -> str:
    parts = []
    for name in JS_ORDER:
        src = (WEB / "js" / name).read_text(encoding="utf-8")
        parts.append(f"// ---------- {name} ----------\n{strip_module(src)}")
    return "(function () {\n'use strict';\n" + "\n\n".join(parts) + "\n})();\n"


def check_bundle_duplicates(bundle: str) -> None:
    """粗略检查 IIFE 顶层是否有重复声明（完整语法检查交给 node --check）。"""
    seen: dict[str, str] = {}
    for line in bundle.splitlines():
        m = re.match(r"^(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][\w$]*)", line)
        if not m:
            continue
        name = m.group(1)
        if name in seen:
            raise SystemExit(f"打包后顶层名称重复：{name}（{seen[name]} 与当前行）")
        seen[name] = line[:60]


def build_data(llm_demo: bool = False) -> dict:
    now = datetime.now().astimezone()
    samples_by_id: dict[str, dict] = {}
    templates: dict[str, dict] = {}
    for sample in SAMPLES:
        samples_by_id[sample["id"]] = sample
        for page in sample.get("pages") or []:
            image_url = page.get("image_url")
            if image_url and not str(image_url).startswith("data:"):
                raise SystemExit(f"示范材料 {sample['id']} 含外部图片地址 {image_url}，单文件版无法内嵌，请先处理。")
        material = {
            "id": f"mat_demo_{sample['id']}",
            "title": sample["title"],
            "source_type": sample.get("source_type", "sample"),
            "pages": sample["pages"],
            "warnings": [],
        }
        pack = DemoGenerator.generate(material, {"grade": "自动", "duration": 25, "focus": "", "force_demo": True})
        bp = pack.get("demo_blueprint")
        expected = EXPECTED_BLUEPRINTS.get(sample["id"])
        if not expected or bp != expected:
            raise SystemExit(f"示范材料 {sample['id']} 匹配到 {bp}，与预期 {expected} 不一致，构建中止。")
        if bp in templates:
            raise SystemExit(f"两个示范材料匹配到同一主题蓝图 {bp}，构建中止。")
        # 模板只保留单个 “默认路线”；把时间戳做成构建时间，避免出现未来时间
        stamp = now.isoformat(timespec="seconds")
        pack["generated_at"] = stamp
        pack["created_at"] = stamp
        pack["updated_at"] = stamp
        templates[bp] = pack

    missing = set(EXPECTED_BLUEPRINTS.values()) - set(templates)
    if missing:
        raise SystemExit(f"缺少主题蓝图模板：{missing}")

    from app.demo_generator import BLUEPRINTS

    blueprints = []
    for module in BLUEPRINTS:
        meta = module.META
        blueprints.append(
            {
                "id": meta["id"],
                "name": meta["name"],
                "default_grade": meta.get("default_grade", ""),
                "keywords": list(meta.get("keywords") or []),
                "title_keywords": list(meta.get("title_keywords") or []),
            }
        )

    seed_order = []
    for item in SEED_ORDER:
        stamp = (now - timedelta(minutes=item["minutes_ago"])).isoformat(timespec="seconds")
        seed_order.append({"bp": item["bp"], "id": item["id"], "updated_at": stamp})

    data = {
        "built_at": now.isoformat(timespec="seconds"),
        "blueprints": blueprints,
        "templates": templates,
        "samples": samples_by_id,
        "sample_summaries": list_sample_summaries(),
        "seed_order": seed_order,
    }
    if llm_demo:
        # 仅“接入大模型效果演示”单文件需要：模拟接入状态、服务商预设与内置提示词全文
        from app import llm as app_llm
        from app.llm_settings import PROVIDER_DEFAULTS, PROVIDER_PRESETS

        data["llm_demo"] = {
            "enabled": True,
            "provider": "openai",
            "base_url": "https://api.deepseek.com/v1",
            "model": "deepseek-flash（模拟）",
            "api_key_masked": "sk-••••••3456",
        }
        data["providers"] = [
            {
                "id": "openai",
                "label": PROVIDER_DEFAULTS["openai"]["label"],
                "default_base_url": PROVIDER_DEFAULTS["openai"]["base_url"],
                "default_model": PROVIDER_DEFAULTS["openai"]["model"],
            },
        ]
        data["presets"] = PROVIDER_PRESETS
        data["prompts"] = [
            {
                "id": "generation",
                "title": "内置提示词 ① · 生成互动学习包",
                "desc": "每次生成学习包都会自动带上这份提示词：要求模型按小学科学教研规范，输出与内置范例同结构的案例、互动活动、分层题与评分点（JSON）；开头是“课堂范围与安全规则”。",
                "text": app_llm.GENERATION_SYSTEM + "\n\n" + app_llm.GENERATION_SCHEMA_HINT,
            },
            {
                "id": "grading",
                "title": "内置提示词 ② · 开放题批改与追问",
                "desc": "学生提交开放题或回复追问时自动带上：按评分点判断是否答到，并生成不直接透露答案的苏格拉底式追问；同样带课堂范围与安全规则。",
                "text": app_llm.GRADING_SYSTEM,
            },
            {
                "id": "vision",
                "title": "内置提示词 ③ · 大模型识图转写",
                "desc": "上传照片或扫描版 PDF 时自动带上：只把图上可见的小学科学教材/试卷内容按栏目转写为固定 JSON，不解答、不扩写、不编造，看不清标 [看不清]；同样带课堂范围与安全规则。",
                "text": app_llm.VISION_SYSTEM + "\n\n" + app_llm.VISION_PROMPT,
            },
        ]
    return data


def safe_inline(text: str, closing_tag: str) -> str:
    """防止脚本/样式内容提前闭合标签。"""
    return re.sub(rf"(?i)</({closing_tag})", r"<\\/\1", text)


def build_html(data: dict, bundle: str, runtime: str, llm_demo: bool = False) -> str:
    html = (WEB / "index.html").read_text(encoding="utf-8")
    css = (WEB / "css" / "styles.css").read_text(encoding="utf-8")

    data_json = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    data_json = data_json.replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")

    # 0) 去掉只属于本地 PWA 的标签（分享版是单个文件，不注册 Service Worker / 清单）
    html = re.sub(r'\s*<meta name="theme-color"[^>]*>', '', html)
    html = re.sub(r'\s*<link rel="manifest"[^>]*>', '', html)
    html = re.sub(r'\s*<link rel="icon"[^>]*>', '', html)
    html = re.sub(r'\s*<link rel="apple-touch-icon"[^>]*>', '', html)

    # 1) 标题
    old_title = "<title>科探 · 小学科学互动学习智能体</title>"
    assert old_title in html, "index.html 标题与预期不符"
    if llm_demo:
        html = html.replace(old_title, "<title>科探 · 接入大模型效果演示（单文件模拟版）</title>")
    else:
        html = html.replace(old_title, "<title>科探 · 小学科学互动学习智能体（单文件分享版）</title>")

    # 2) 样式内联
    link_tag = '<link rel="stylesheet" href="/static/css/styles.css">'
    assert link_tag in html, "index.html 样式引用与预期不符"
    if re.search(r"(?i)</style", css):
        raise SystemExit("styles.css 中出现 </style，无法直接内联。")
    html = html.replace(link_tag, "<style>\n" + css + "\n</style>")

    # 3) 页脚替换为分享版说明
    footer_pattern = re.compile(r'<footer class="site-footer">.*?</footer>', re.S)
    assert footer_pattern.search(html), "index.html 中未找到页脚"
    if llm_demo:
        share_footer = (
            '<footer class="site-footer">\n'
            '    <div class="footer-inner">\n'
            '      <span>科探 · 接入大模型效果演示（单文件 · 模拟）· 覆盖小学科学 1—6 年级</span>\n'
            '      <span>本文件内置模拟的大模型响应，不联网、不需要真实 API Key；真实接入在完整版页面“⚙️ 接入大模型”填 Key 即可。</span>\n'
            '    </div>\n'
            '  </footer>'
        )
    else:
        share_footer = (
            '<footer class="site-footer">\n'
            '    <div class="footer-inner">\n'
            '      <span>科探 · 单文件分享版（离线演示）· 覆盖小学科学 1—6 年级</span>\n'
            '      <span>所有内容内嵌在这一个文件里，数据只保存在当前浏览器，不上传、不联网。</span>\n'
            '    </div>\n'
            '  </footer>'
        )
    html = footer_pattern.sub(lambda _: share_footer, html, count=1)

    # 4) 脚本替换：数据 + 离线运行时 + 前端打包脚本
    script_tag = '<script type="module" src="/static/js/app.js"></script>'
    assert script_tag in html, "index.html 脚本引用与预期不符"
    inline_scripts = (
        "<script>\nwindow.__SHARE_DATA__ = " + data_json + ";\n</script>\n"
        "<script>\n" + safe_inline(runtime, "script") + "\n</script>\n"
        "<script>\n" + safe_inline(bundle, "script") + "\n</script>"
    )
    html = html.replace(script_tag, inline_scripts)

    # 只检查 HTML 骨架（内联 JS 里会出现 /api/... 的相对路径，那是由离线运行时拦截的，不算外链）
    markup_only = re.sub(r"(?is)<script[\s\S]*?</script>", "", html)
    markup_only = re.sub(r"(?is)<style[\s\S]*?</style>", "", markup_only)
    if re.search(r'(?:src|href)="/(?:static|uploads|sample_materials|api)/', markup_only):
        raise SystemExit("产物中仍引用服务器路径，单文件版会加载失败。")
    return html


def node_check(code: str, label: str) -> None:
    node = shutil.which("node")
    if not node:
        print(f"  · 未找到 node，跳过 {label} 语法检查")
        return
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as fh:
        fh.write(code)
        tmp = Path(fh.name)
    try:
        proc = subprocess.run([node, "--check", str(tmp)], capture_output=True, text=True)
        if proc.returncode != 0:
            raise SystemExit(f"{label} 语法检查失败：\n{proc.stderr or proc.stdout}")
        print(f"  · node --check {label}：通过")
    finally:
        tmp.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", default=None, help="输出 HTML 路径")
    parser.add_argument("--copy-desktop", action="store_true", help="同时复制一份到桌面")
    parser.add_argument("--llm-demo", action="store_true", help="生成“接入大模型效果演示”单文件（模拟已接入状态，不联网）")
    args = parser.parse_args()

    print("构建单文件分享版…" if not args.llm_demo else "构建“接入大模型效果演示”单文件…")
    data = build_data(llm_demo=args.llm_demo)
    runtime = (ROOT / "tools" / "share_runtime.js").read_text(encoding="utf-8")
    bundle = build_bundle()
    check_bundle_duplicates(bundle)
    node_check(runtime, "share_runtime.js")
    node_check(bundle, "前端打包脚本")
    html = build_html(data, bundle, runtime, llm_demo=args.llm_demo)

    out = Path(args.out or (LLM_DEMO_OUT if args.llm_demo else DEFAULT_OUT)).expanduser().resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html, encoding="utf-8")
    size_kb = out.stat().st_size / 1024
    print(f"✓ 已生成：{out}（{size_kb:.1f} KB）")

    if args.copy_desktop:
        desktop = Path.home() / "Desktop" / (LLM_DEMO_DESKTOP_NAME if args.llm_demo else DESKTOP_NAME)
        desktop.write_text(html, encoding="utf-8")
        print(f"✓ 已复制到桌面：{desktop}")


if __name__ == "__main__":
    main()
