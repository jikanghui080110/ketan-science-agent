"""学习包结构归一化：离线生成器与大模型输出共用同一套数据约定。"""
from __future__ import annotations

import copy
import json
import re
from datetime import datetime
from uuid import uuid4

SUPPORTED_ACTIVITIES = {"classify", "scale_lab", "sequence_builder", "branch_dialogue"}
LEVELS = ["基础", "进阶", "挑战"]
KINDS = ["预测", "看数据", "找证据", "换情境", "解释", "应用"]


def uid(prefix: str = "id") -> str:
    return f"{prefix}_{uuid4().hex[:8]}"


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def strip_json_fence(text: str) -> str:
    """去掉大模型常见的 ```json 围栏，并截取最外层 JSON 对象。"""
    if not text:
        return ""
    cleaned = text.strip()
    cleaned = re.sub(r"^```(?:json|JSON)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end != -1 and end > start:
        cleaned = cleaned[start : end + 1]
    return cleaned.strip()


def safe_json_loads(text: str) -> dict:
    cleaned = strip_json_fence(text)
    try:
        value = json.loads(cleaned)
    except json.JSONDecodeError:
        # 修正常见的尾逗号
        repaired = re.sub(r",\s*([}\]])", r"\1", cleaned)
        value = json.loads(repaired)
    if not isinstance(value, dict):
        raise ValueError("模型返回的 JSON 顶层不是对象")
    return value


def scale_flow(flow: list[dict], duration: int) -> list[dict]:
    """把学习流程各环节的时长按比例缩放到指定总时长，并保证总和精确等于 duration。"""
    flow = [dict(item) for item in (flow or []) if isinstance(item, dict)]
    if not flow:
        return flow
    duration = max(10, min(60, int(duration or 25)))
    raw = []
    for item in flow:
        try:
            raw.append(max(1.0, float(item.get("minutes", 1))))
        except (TypeError, ValueError):
            raw.append(1.0)
    total = sum(raw)
    scaled = [max(1, round(val / total * duration)) for val in raw]
    diff = duration - sum(scaled)
    guard = 0
    idx = len(scaled) - 1
    while diff != 0 and guard < 200:
        if diff > 0:
            scaled[idx] += 1
            diff -= 1
        elif scaled[idx] > 1:
            scaled[idx] -= 1
            diff += 1
        idx -= 1
        if idx < 0:
            idx = len(scaled) - 1
        guard += 1
    for item, minutes in zip(flow, scaled):
        item["minutes"] = minutes
    return flow


_STOP_TOKENS = {
    "我们", "可以", "能够", "通过", "进行", "以及", "或者", "一个", "一些", "这种", "这个", "那个",
    "因为", "所以", "如果", "那么", "就是", "不是", "还是", "为了", "对于", "关于", "主要", "重要",
    "说明", "知道", "认识", "理解", "说出", "举例", "描述", "解释", "比较", "分析", "能够", "学会",
}


def _auto_keyword_groups(point: str) -> list[list[str]]:
    """当题目没有显式给出关键词时，从评分点中提取可用的中文关键词。"""
    if not point:
        return []
    chunks = re.findall(r"[一-鿿A-Za-z0-9%]{2,}", point)
    groups: list[list[str]] = []
    seen: set[str] = set()
    for chunk in chunks:
        if chunk in _STOP_TOKENS or chunk in seen:
            continue
        if len(chunk) > 6:
            # 长句拆成若干 3~4 字片段，降低误判
            for piece in re.findall(r"[一-鿿]{2,4}", chunk):
                if piece not in _STOP_TOKENS and piece not in seen:
                    groups.append([piece])
                    seen.add(piece)
        else:
            groups.append([chunk])
            seen.add(chunk)
        if len(groups) >= 4:
            break
    return groups


def normalize_rubric(raw_points, fallback_text: str = "") -> list[dict]:
    points: list[dict] = []
    if isinstance(raw_points, dict):
        raw_points = [raw_points]
    if not isinstance(raw_points, list):
        raw_points = []
    if not raw_points and fallback_text:
        raw_points = [{"point": fallback_text}]
    for idx, raw in enumerate(raw_points):
        if isinstance(raw, str):
            raw = {"point": raw}
        if not isinstance(raw, dict):
            continue
        text = str(raw.get("point") or raw.get("text") or raw.get("desc") or "").strip()
        if not text:
            continue
        groups_raw = raw.get("keywords") or raw.get("keyword_groups") or []
        default_required = 1
        groups: list[list[str]] = []
        if isinstance(groups_raw, list):
            if groups_raw and all(isinstance(g, str) for g in groups_raw):
                # ["水溶性", "溶解"] → 每个词一组（全部命中才算该点达成）
                groups = [[g.strip()] for g in groups_raw if str(g).strip()]
                default_required = max(1, len(groups))
            else:
                for group in groups_raw:
                    if isinstance(group, str):
                        alts = [a.strip() for a in re.split(r"[|｜/]", group) if a.strip()]
                    elif isinstance(group, list):
                        alts = [str(a).strip() for a in group if str(a).strip()]
                    else:
                        alts = []
                    if alts:
                        groups.append(alts)
                default_required = max(1, len(groups))
        if not groups:
            groups = _auto_keyword_groups(text)
            default_required = 1 if groups else 0
        try:
            required = int(raw.get("required", default_required))
        except (TypeError, ValueError):
            required = default_required
        required = max(1, min(len(groups), required)) if groups else 0
        points.append(
            {
                "id": str(raw.get("id") or f"r{idx + 1}"),
                "point": text,
                "keywords": groups,
                "required": required,
                "hint": str(raw.get("hint") or "").strip(),
            }
        )
    # 保证评分点 id 唯一
    seen_ids: set[str] = set()
    for idx, point in enumerate(points):
        if point["id"] in seen_ids:
            point["id"] = f"r{idx + 1}"
        seen_ids.add(point["id"])
    return points


def normalize_question(raw: dict, idx: int, used_ids: set[str]) -> dict | None:
    if not isinstance(raw, dict):
        return None
    q = copy.deepcopy(raw)
    qid = str(q.get("id") or f"q{idx + 1}")
    base = qid
    counter = 2
    while qid in used_ids:
        qid = f"{base}_{counter}"
        counter += 1
    used_ids.add(qid)
    q["id"] = qid

    options = q.get("options") if isinstance(q.get("options"), list) else []
    if not options and q.get("type") == "single_choice":
        q["type"] = "open"
    if not q.get("type"):
        q["type"] = "single_choice" if options else "open"
    if q["type"] not in ("single_choice", "open"):
        q["type"] = "single_choice" if options else "open"

    q["stem"] = str(q.get("stem") or q.get("question") or "").strip()
    if not q["stem"]:
        return None
    q["level"] = str(q.get("level") or "基础")
    if q["level"] not in LEVELS:
        q["level"] = "基础"
    q["kind"] = str(q.get("kind") or "解释")
    q["explanation"] = str(q.get("explanation") or "").strip()
    q["source_ref"] = str(q.get("source_ref") or "").strip()

    errors = q.get("common_errors") or []
    normalized_errors = []
    if isinstance(errors, list):
        for err in errors:
            if isinstance(err, str) and err.strip():
                normalized_errors.append({"error": err.strip(), "feedback": err.strip()})
            elif isinstance(err, dict) and (err.get("error") or err.get("feedback")):
                normalized_errors.append(
                    {
                        "error": str(err.get("error") or err.get("feedback") or "").strip(),
                        "feedback": str(err.get("feedback") or err.get("error") or "").strip(),
                    }
                )
    q["common_errors"] = normalized_errors

    if q["type"] == "single_choice":
        q["options"] = [str(o) for o in options]
        answer = q.get("answer", 0)
        try:
            if isinstance(answer, str):
                letter = answer.strip().upper()
                if letter in ("A", "B", "C", "D", "E", "F"):
                    answer = ord(letter) - ord("A")
                else:
                    answer = int(answer)
            else:
                answer = int(answer)
        except (TypeError, ValueError):
            answer = 0
        if q["options"]:
            answer = answer if 0 <= answer < len(q["options"]) else 0
        else:
            answer = 0
        q["answer"] = answer
        q.setdefault("reference_answer", q["options"][answer] if q["options"] else "")
        q["rubric"] = normalize_rubric(q.get("rubric") or [])
    else:
        q.pop("options", None)
        q["answer"] = None
        q["reference_answer"] = str(q.get("reference_answer") or q.get("answer_text") or "").strip()
        q["rubric"] = normalize_rubric(q.get("rubric") or [], fallback_text=q["reference_answer"])
        q.setdefault("hints", [])
        if not isinstance(q["hints"], list):
            q["hints"] = []
        q["hints"] = [str(h) for h in q["hints"] if str(h).strip()]
        q.setdefault("follow_up_correct", "")
        q.setdefault("follow_up_hint", "")
        misconceptions = q.get("misconceptions") or []
        normalized_mis = []
        if isinstance(misconceptions, list):
            for mis in misconceptions:
                if isinstance(mis, dict):
                    kws = mis.get("keywords") or []
                    if isinstance(kws, str):
                        kws = [kws]
                    kws = [str(k).strip() for k in kws if str(k).strip()]
                    fb = str(mis.get("feedback") or mis.get("error") or "").strip()
                    if kws and fb:
                        normalized_mis.append({"keywords": kws, "feedback": fb})
        q["misconceptions"] = normalized_mis
    return q


def normalize_activity(raw: dict, idx: int, used_ids: set[str]) -> dict | None:
    if not isinstance(raw, dict):
        return None
    act = copy.deepcopy(raw)
    atype = act.get("type")
    if atype not in SUPPORTED_ACTIVITIES:
        return None
    aid = str(act.get("id") or f"a{idx + 1}")
    base = aid
    counter = 2
    while aid in used_ids:
        aid = f"{base}_{counter}"
        counter += 1
    used_ids.add(aid)
    act["id"] = aid
    act["type"] = atype
    act["title"] = str(act.get("title") or "互动活动").strip()
    act["subtitle"] = str(act.get("subtitle") or "").strip()
    act["goal"] = str(act.get("goal") or "").strip()
    act["icon"] = str(act.get("icon") or {
        "classify": "🗂️",
        "scale_lab": "🎚️",
        "sequence_builder": "🧩",
        "branch_dialogue": "💬",
    }[atype])

    if atype == "classify":
        buckets = [b for b in (act.get("buckets") or []) if isinstance(b, dict) and b.get("label")]
        items = [i for i in (act.get("items") or []) if isinstance(i, dict) and i.get("label")]
        if len(buckets) < 2 or len(items) < 2:
            return None
        for b_idx, bucket in enumerate(buckets):
            bucket["id"] = str(bucket.get("id") or f"b{b_idx + 1}")
            bucket["label"] = str(bucket["label"])
            bucket["desc"] = str(bucket.get("desc") or "")
        bucket_ids = {b["id"] for b in buckets}
        clean_items = []
        for i_idx, item in enumerate(items):
            bid = str(item.get("bucket") or "")
            if bid not in bucket_ids:
                continue
            clean_items.append(
                {
                    "id": str(item.get("id") or f"i{i_idx + 1}"),
                    "label": str(item["label"]),
                    "value": str(item.get("value") or ""),
                    "unit": str(item.get("unit") or ""),
                    "bucket": bid,
                    "explain": str(item.get("explain") or item.get("explanation") or ""),
                }
            )
        if len(clean_items) < 2:
            return None
        act["variant"] = act.get("variant") if act.get("variant") in ("label_explorer", "evidence_board") else "label_explorer"
        act["buckets"] = buckets
        act["items"] = clean_items
        act["prompt"] = str(act.get("prompt") or "读一读下面的卡片，把它们送回合适的位置。")
        act["claim"] = str(act.get("claim") or "")
        act["conclusion"] = str(act.get("conclusion") or "")
        return act

    if atype == "scale_lab":
        nutrients = []
        for n_idx, nutrient in enumerate(act.get("nutrients") or []):
            if not isinstance(nutrient, dict) or not nutrient.get("name"):
                continue
            try:
                per_base = float(nutrient.get("perBase", nutrient.get("per_base", 0)))
            except (TypeError, ValueError):
                continue
            if per_base <= 0:
                continue
            nrv = nutrient.get("nrv")
            try:
                nrv = float(nrv) if nrv not in (None, "") else None
            except (TypeError, ValueError):
                nrv = None
            decimals = nutrient.get("decimals")
            if decimals is None:
                decimals = 0 if per_base >= 50 else (1 if per_base >= 5 else 2)
            nutrients.append(
                {
                    "name": str(nutrient["name"]),
                    "perBase": per_base,
                    "unit": str(nutrient.get("unit") or ""),
                    "nrv": nrv,
                    "decimals": int(decimals),
                    "note": str(nutrient.get("note") or ""),
                }
            )
        if len(nutrients) < 1:
            return None
        def _num(key, default):
            try:
                return float(act.get(key, default))
            except (TypeError, ValueError):
                return float(default)
        base_amount = _num("baseAmount", 100) or 100
        min_amount = _num("min", 10)
        max_amount = _num("max", 200)
        default_amount = _num("defaultAmount", base_amount / 2)
        step = _num("step", 5) or 5
        if max_amount <= min_amount:
            max_amount = min_amount + step * 10
        act["baseAmount"] = base_amount
        act["baseLabel"] = str(act.get("baseLabel") or f"每{base_amount:g}克")
        act["unit"] = str(act.get("unit") or "克")
        act["min"] = min_amount
        act["max"] = max_amount
        act["step"] = step
        act["defaultAmount"] = max(min_amount, min(max_amount, default_amount))
        act["nutrients"] = nutrients
        act["prompt"] = str(act.get("prompt") or "拖动滑块，观察数值怎样变化。")
        act["nrvNote"] = str(act.get("nrvNote") or "")
        challenges = []
        for ch in act.get("challenges") or []:
            if isinstance(ch, dict) and ch.get("prompt"):
                challenges.append(
                    {"prompt": str(ch["prompt"]), "answer": str(ch.get("answer") or ""), "hint": str(ch.get("hint") or "")}
                )
        act["challenges"] = challenges
        act["conclusion"] = str(act.get("conclusion") or "")
        return act

    if atype == "sequence_builder":
        steps = []
        for s_idx, step in enumerate(act.get("steps") or []):
            if isinstance(step, str) and step.strip():
                step = {"id": f"s{s_idx + 1}", "text": step.strip(), "explain": ""}
            if not isinstance(step, dict) or not step.get("text"):
                continue
            steps.append(
                {
                    "id": str(step.get("id") or f"s{len(steps) + 1}"),
                    "text": str(step["text"]).strip(),
                    "explain": str(step.get("explain") or "").strip(),
                }
            )
        if len(steps) < 2:
            return None
        step_ids = [s["id"] for s in steps]
        order_raw = act.get("correctOrder") or act.get("correct_order") or step_ids
        if isinstance(order_raw, list):
            order = [str(x) for x in order_raw]
            order = [x for x in order if x in step_ids]
            for sid in step_ids:
                if sid not in order:
                    order.append(sid)
        else:
            order = step_ids
        act["steps"] = steps
        act["correctOrder"] = order
        act["prompt"] = str(act.get("prompt") or "把步骤排成正确的顺序。")
        act["conclusion"] = str(act.get("conclusion") or "")
        return act

    if atype == "branch_dialogue":
        raw_nodes = act.get("nodes") or {}
        if not isinstance(raw_nodes, dict) or not raw_nodes:
            return None
        nodes: dict[str, dict] = {}
        for key, node in raw_nodes.items():
            if not isinstance(node, dict):
                continue
            node_id = str(key)
            options = []
            for opt in node.get("options") or []:
                if not isinstance(opt, dict) or not opt.get("text"):
                    continue
                try:
                    score = float(opt.get("score", 0))
                except (TypeError, ValueError):
                    score = 0.0
                options.append(
                    {
                        "text": str(opt["text"]),
                        "next": str(opt.get("next") or ""),
                        "score": score,
                        "feedback": str(opt.get("feedback") or ""),
                        "quality": str(opt.get("quality") or ("best" if score > 0 else "bad")),
                    }
                )
            nodes[node_id] = {
                "speaker": str(node.get("speaker") or act.get("character", {}).get("name") or "角色"),
                "text": str(node.get("text") or ""),
                "options": options,
                "ending": bool(node.get("ending") or not options),
                "success": bool(node.get("success", False)),
                "summary": str(node.get("summary") or ""),
            }
        if not nodes:
            return None
        start = str(act.get("start") or next(iter(nodes.keys())))
        if start not in nodes:
            start = next(iter(nodes.keys()))
        for node in nodes.values():
            for opt in node["options"]:
                if opt["next"] not in nodes:
                    opt["next"] = ""
        character = act.get("character") if isinstance(act.get("character"), dict) else {}
        act["character"] = {
            "name": str(character.get("name") or "小科"),
            "role": str(character.get("role") or ""),
            "emoji": str(character.get("emoji") or "🙂"),
        }
        act["scene"] = str(act.get("scene") or "")
        act["start"] = start
        try:
            act["maxScore"] = float(act.get("maxScore") or 1)
        except (TypeError, ValueError):
            act["maxScore"] = 1.0
        act["nodes"] = nodes
        act["conclusion"] = str(act.get("conclusion") or "")
        return act

    return None


def normalize_case(raw: dict, idx: int, used_ids: set[str]) -> dict | None:
    if not isinstance(raw, dict):
        return None
    case = copy.deepcopy(raw)
    cid = str(case.get("id") or f"c{idx + 1}")
    base = cid
    counter = 2
    while cid in used_ids:
        cid = f"{base}_{counter}"
        counter += 1
    used_ids.add(cid)
    case["id"] = cid
    case["title"] = str(case.get("title") or "情境案例").strip()
    if not case["title"]:
        return None
    character = case.get("character") if isinstance(case.get("character"), dict) else {}
    characters = case.get("characters") if isinstance(case.get("characters"), list) else []
    if character and not characters:
        characters = [character]
    clean_chars = []
    for ch in characters:
        if isinstance(ch, dict) and ch.get("name"):
            clean_chars.append(
                {"name": str(ch["name"]), "role": str(ch.get("role") or ""), "emoji": str(ch.get("emoji") or "🙂")}
            )
    case["characters"] = clean_chars
    case["scene"] = str(case.get("scene") or "").strip()
    case["problem"] = str(case.get("problem") or "").strip()
    data = []
    for d in case.get("data") or []:
        if isinstance(d, dict) and (d.get("label") or d.get("value")):
            data.append(
                {
                    "label": str(d.get("label") or ""),
                    "value": str(d.get("value") or ""),
                    "note": str(d.get("note") or ""),
                }
            )
        elif isinstance(d, str) and d.strip():
            data.append({"label": "", "value": d.strip(), "note": ""})
    case["data"] = data
    case["explanation"] = str(case.get("explanation") or "").strip()
    case["misconception"] = str(case.get("misconception") or "").strip()
    case["discussion"] = str(case.get("discussion") or "").strip()
    case["icon"] = str(case.get("icon") or "🔎")
    return case


def normalize_pack(
    pack: dict,
    *,
    new_id: bool = True,
    generated_by: str | None = None,
    llm_model: str | None = None,
    grade: str | None = None,
    duration: int | None = None,
    source: dict | None = None,
    material_id: str | None = None,
) -> dict:
    """对学习包做结构归一化。既用于生成结果，也用于教师修改后的保存。"""
    data = copy.deepcopy(pack) if isinstance(pack, dict) else {}
    if not data.get("id") or new_id:
        data["id"] = uid("pack")
    if material_id:
        data["material_id"] = material_id
    if not data.get("material_id"):
        data["material_id"] = None

    data["title"] = str(data.get("title") or "小学科学互动学习包").strip()
    data["subtitle"] = str(data.get("subtitle") or "小学科学 · 互动探究学习包").strip()
    data["subject"] = str(data.get("subject") or "小学科学")
    if grade and grade != "自动":
        data["grade"] = grade
    elif not data.get("grade") or data.get("grade") == "自动":
        data["grade"] = "六年级"
    try:
        want_duration = int(duration) if duration else int(data.get("duration") or 25)
    except (TypeError, ValueError):
        want_duration = 25
    data["duration"] = max(10, min(60, want_duration))
    data["icon"] = str(data.get("icon") or "🔬")
    data["topic"] = str(data.get("topic") or "小学科学")
    data["overview"] = str(data.get("overview") or "").strip()

    if generated_by:
        data["generated_by"] = generated_by
    data.setdefault("generated_by", "demo")
    if llm_model:
        data["llm_model"] = llm_model
    if source:
        data["source"] = source
    if not isinstance(data.get("source"), dict):
        data["source"] = {}
    data.setdefault("generated_at", now_iso())
    data.setdefault("review_status", "pending")
    data.setdefault("review_note", "")

    # objectives: 允许字符串或 {text, tag}
    objectives = []
    for obj in data.get("objectives") or []:
        if isinstance(obj, str) and obj.strip():
            objectives.append({"text": obj.strip(), "tag": ""})
        elif isinstance(obj, dict) and (obj.get("text") or obj.get("content")):
            objectives.append({"text": str(obj.get("text") or obj.get("content")).strip(), "tag": str(obj.get("tag") or "")})
    data["objectives"] = objectives

    key_points = []
    for kp in data.get("key_points") or []:
        if isinstance(kp, dict) and (kp.get("term") or kp.get("definition")):
            key_points.append(
                {
                    "term": str(kp.get("term") or "").strip(),
                    "definition": str(kp.get("definition") or kp.get("desc") or "").strip(),
                    "example": str(kp.get("example") or "").strip(),
                }
            )
    data["key_points"] = key_points

    misconceptions = []
    for mis in data.get("misconceptions") or []:
        if isinstance(mis, dict) and (mis.get("myth") or mis.get("truth")):
            misconceptions.append({"myth": str(mis.get("myth") or "").strip(), "truth": str(mis.get("truth") or mis.get("correction") or "").strip()})
    data["misconceptions"] = misconceptions

    flow = data.get("lesson_flow") if isinstance(data.get("lesson_flow"), list) else []
    if not flow:
        sections = ["导入", "探究", "互动", "练习", "总结"]
        per = max(1, round(data["duration"] / len(sections)))
        flow = [{"step": idx + 1, "title": sec, "minutes": per, "summary": "", "section": "intro"} for idx, sec in enumerate(sections)]
    clean_flow = []
    for idx, item in enumerate(flow):
        if not isinstance(item, dict):
            continue
        clean_flow.append(
            {
                "step": idx + 1,
                "title": str(item.get("title") or f"环节 {idx + 1}"),
                "minutes": item.get("minutes", 1),
                "summary": str(item.get("summary") or ""),
                "section": str(item.get("section") or ""),
            }
        )
    data["lesson_flow"] = scale_flow(clean_flow, data["duration"])

    used_cases: set[str] = set()
    cases = []
    for idx, raw in enumerate(data.get("cases") or []):
        norm = normalize_case(raw, idx, used_cases)
        if norm:
            cases.append(norm)
    data["cases"] = cases

    used_acts: set[str] = set()
    activities = []
    for idx, raw in enumerate(data.get("activities") or []):
        norm = normalize_activity(raw, idx, used_acts)
        if norm:
            activities.append(norm)
    data["activities"] = activities

    used_qs: set[str] = set()
    questions = []
    for idx, raw in enumerate(data.get("questions") or []):
        norm = normalize_question(raw, idx, used_qs)
        if norm:
            questions.append(norm)
    data["questions"] = questions

    summary = data.get("summary") if isinstance(data.get("summary"), dict) else {}
    takeaways = summary.get("takeaways") or []
    data["summary"] = {
        "takeaways": [str(t) for t in takeaways if str(t).strip()] if isinstance(takeaways, list) else [],
        "homework": str(summary.get("homework") or "").strip(),
        "challenge": str(summary.get("challenge") or "").strip(),
    }

    notes = data.get("teacher_notes") if isinstance(data.get("teacher_notes"), dict) else {}
    data["teacher_notes"] = {
        "tips": [str(t) for t in (notes.get("tips") or []) if str(t).strip()] if isinstance(notes.get("tips"), list) else [],
        "differentiation": str(notes.get("differentiation") or "").strip(),
        "materials": [str(t) for t in (notes.get("materials") or []) if str(t).strip()] if isinstance(notes.get("materials"), list) else [],
        "safety": str(notes.get("safety") or "").strip(),
        "answer_key": notes.get("answer_key") if isinstance(notes.get("answer_key"), list) else [],
    }
    if data["generated_by"] == "llm":
        data.setdefault("demo", False)
    else:
        data["generated_by"] = "demo"
    return data
