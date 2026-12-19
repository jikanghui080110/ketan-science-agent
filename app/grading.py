"""开放题自动批改与追问。

- 本地批改：按评分点的关键词组匹配，识别常见误区，逐点给出“答到/未答到”，并生成不直接透露答案的追问。
- 大模型批改：配置 API Key 后自动启用，返回更细的语义批改；调用失败时自动回退到本地批改，保证学生不中断。
"""
from __future__ import annotations

import re
from typing import Any

from .config import get_llm_config
from .llm import LLMError, evaluate_answer_llm

_PUNCT_RE = re.compile(r"[\s，,。．.；;：:、！!？?（）()\[\]【】“”\"'‘’《》<>—\-…·~～/\\|]+")
_NEG_PREFIX_RE = re.compile(r"(?:不|没|未|无|非|别|勿|莫)(?:会|能|要|是|有|可|应|需|用|该|一定|必|曾|再|算|太|完全|都|可能|算)?$")
_SELF_NEG_START = ("不", "没", "未", "无", "非", "别", "勿", "莫")


def _norm(text: str) -> str:
    return _PUNCT_RE.sub("", str(text or "")).lower()


def _has_unnegated(norm_text: str, keyword: str) -> bool:
    """在归一化文本中查找关键词，排除“不会变少”“不要先切后洗”这类否定语境。"""
    kw = _norm(keyword)
    if not kw or not norm_text:
        return False
    start = 0
    while True:
        idx = norm_text.find(kw, start)
        if idx == -1:
            return False
        if kw[0] in _SELF_NEG_START:
            return True
        prefix = norm_text[max(0, idx - 5) : idx]
        if not _NEG_PREFIX_RE.search(prefix):
            return True
        start = idx + 1


def _group_match(norm_text: str, group: Any) -> str | None:
    if isinstance(group, str):
        alts = [group]
    elif isinstance(group, list):
        alts = [str(a) for a in group if str(a).strip()]
    else:
        alts = []
    for alt in alts:
        if _has_unnegated(norm_text, alt):
            return alt
    return None


def _level_for(score: float, max_score: float) -> str:
    if max_score <= 0:
        return "待加强"
    ratio = score / max_score
    if ratio >= 0.999:
        return "完全达成"
    if ratio >= 0.6:
        return "基本达成"
    if ratio > 0:
        return "部分达成"
    return "待加强"


# ---------------------------------------------------------------------------
# 本地开放题批改
# ---------------------------------------------------------------------------
def local_grade_open(question: dict, current_answer: str) -> dict:
    """返回不含对话文案的本地批改明细：rubric 列表 + 误区 + 得分。"""
    norm = _norm(current_answer)
    rubric_out = []
    score = 0.0
    for idx, point in enumerate(question.get("rubric") or []):
        groups = point.get("keywords") or []
        try:
            required = int(point.get("required", len(groups) or 1))
        except (TypeError, ValueError):
            required = len(groups) or 1
        required = max(1, min(len(groups), required)) if groups else 0
        matched_groups: list[str] = []
        for group in groups:
            matched = _group_match(norm, group)
            if matched:
                matched_groups.append(matched)
        if groups:
            hit = len(matched_groups) >= required
        else:
            # 没有关键词组时，退化为“回答中是否出现评分点中的实词”
            fallback = [w for w in re.findall(r"[一-鿿]{2,}", point.get("point", "")) if len(w) >= 2][:3]
            hit = any(_has_unnegated(norm, w) for w in fallback) if fallback else False
        if hit:
            score += 1.0
        rubric_out.append(
            {
                "id": point.get("id") or f"r{idx + 1}",
                "point": point.get("point", ""),
                "hit": hit,
                "evidence": "、".join(matched_groups[:4]) if hit else "",
                "comment": "答到了这个评分点。" if hit else "还没有答到。",
                "hint": point.get("hint", ""),
            }
        )
    misconceptions = []
    for mis in question.get("misconceptions") or []:
        kws = mis.get("keywords") or []
        triggered = [kw for kw in kws if _has_unnegated(norm, kw)]
        if triggered:
            misconceptions.append({"feedback": mis.get("feedback", ""), "triggered_by": triggered[0]})
    max_score = float(len(rubric_out))
    return {
        "rubric": rubric_out,
        "score": score,
        "max_score": max_score,
        "misconceptions": misconceptions,
    }


def _local_feedback(
    question: dict,
    *,
    base_result: dict,
    current_result: dict,
    is_followup: bool,
    turn: int,
) -> dict:
    rubric = current_result["rubric"]
    hit_items = [r for r in rubric if r["hit"]]
    missing_items = [r for r in rubric if not r["hit"]]
    base_hits = {r["id"] for r in base_result["rubric"] if r["hit"]}
    newly_hit = [r for r in hit_items if r["id"] not in base_hits] if is_followup else []
    score = current_result["score"]
    max_score = current_result["max_score"]

    def clean(text: Any) -> str:
        return str(text or "").rstrip("。；;. ")

    strengths_parts = []
    if is_followup and newly_hit:
        strengths_parts.append("这次补充得很到位，新答到了：" + "；".join(f"「{clean(r['point'])}」" for r in newly_hit) + "。")
    elif is_followup and not newly_hit:
        strengths_parts.append("你在继续思考并补充回答，这很好。")
    else:
        strengths_parts.append("你已经动笔表达了自己的想法，这是很好的开始。")
    if hit_items:
        strengths_parts.append("答到的评分点：" + "；".join(f"「{clean(r['point'])}」" for r in hit_items) + "。")

    gaps_parts = []
    if missing_items:
        gaps_parts.append("还没答到：" + "；".join(f"「{clean(r['point'])}」" for r in missing_items) + "。")
    mis_feedback = [m["feedback"] for m in current_result.get("misconceptions", []) if m.get("feedback")]

    if not missing_items and max_score > 0:
        feedback = " ".join(strengths_parts) + " 关键点都齐了，而且表述清楚。"
        if mis_feedback:
            feedback += " 另外提醒：" + " ".join(mis_feedback)
        follow_up = question.get("follow_up_correct") or "你已经把关键点说清楚了。再追问一步：你能用材料中的证据或一个生活中的例子，再说明一次吗？"
    elif hit_items:
        feedback = " ".join(strengths_parts) + " " + " ".join(gaps_parts)
        if mis_feedback:
            feedback += " 需要特别留意：" + " ".join(mis_feedback)
        follow_up = ""
    else:
        feedback = "你的回答还没有点到评分点。不要着急，我们一步一步来。"
        if hit_items:
            feedback = " ".join(strengths_parts)
        if gaps_parts:
            feedback += " " + " ".join(gaps_parts)
        if mis_feedback:
            feedback += " 你的回答里有一个需要澄清的地方：" + " ".join(mis_feedback)
        follow_up = ""

    if missing_items:
        hints = [str(h) for h in (question.get("hints") or []) if str(h).strip()]
        first_missing = missing_items[0]
        point_hint = first_missing.get("hint") or ""
        if is_followup and not newly_hit:
            # 学生补充后仍没有新进展：给出更具体的提示
            hint_idx = min(max(turn - 1, 0), len(hints) - 1) if hints else -1
            chosen_hint = hints[hint_idx] if hint_idx >= 0 else point_hint
            follow_up = f"这次还没有补到「{clean(first_missing['point'])}」。换个角度想一想：{chosen_hint or '回到材料里找一找与题目有关的句子。'}"
        elif hit_items:
            follow_up = (
                f"还差「{clean(first_missing['point'])}」没有说到。{point_hint or (hints[min(max(turn, 0), len(hints) - 1)] if hints else '')} "
                "把你的想法再补充一句吧。"
            ).strip()
        else:
            chosen_hint = hints[0] if hints else point_hint
            if chosen_hint:
                follow_up = chosen_hint if chosen_hint.startswith(("先", "别", "试着", "回到", "想一想")) else f"先想一个小问题：{chosen_hint}"
            else:
                follow_up = "先别急着写完整答案：回到材料中，找出与题目关键词有关的那句话，再试着用“因为……所以……”说一说。"

    return {
        "score": score,
        "max_score": max_score,
        "level": _level_for(score, max_score),
        "rubric": rubric,
        "strengths": " ".join(strengths_parts),
        "gaps": " ".join(gaps_parts),
        "feedback": feedback.strip(),
        "follow_up": follow_up.strip(),
        "misconceptions": [{"feedback": m["feedback"]} for m in current_result.get("misconceptions", []) if m.get("feedback")],
        "newly_hit": [{"id": r["id"], "point": r["point"]} for r in newly_hit],
    }


# ---------------------------------------------------------------------------
# 大模型批改结果合并（分数与达成情况由评分点命中数计算，避免模型随意打分）
# ---------------------------------------------------------------------------
def _merge_llm_result(question: dict, raw: dict, current_result: dict, base_result: dict, is_followup: bool) -> dict:
    rubric_questions = question.get("rubric") or []
    llm_rubric = raw.get("rubric") if isinstance(raw.get("rubric"), list) else []
    by_id = {}
    for idx, item in enumerate(llm_rubric):
        if isinstance(item, dict):
            rid = str(item.get("id") or "")
            if rid:
                by_id[rid] = item
            if idx < len(rubric_questions):
                by_id.setdefault(str(rubric_questions[idx].get("id") or f"r{idx + 1}"), item)
    merged = []
    score = 0.0
    for idx, point in enumerate(rubric_questions):
        rid = str(point.get("id") or f"r{idx + 1}")
        llm_item = by_id.get(rid)
        if not llm_item and idx < len(llm_rubric) and isinstance(llm_rubric[idx], dict):
            llm_item = llm_rubric[idx]
        if llm_item is not None and isinstance(llm_item.get("hit"), bool):
            hit = bool(llm_item["hit"])
            evidence = str(llm_item.get("evidence") or "").strip()
            comment = str(llm_item.get("comment") or "").strip()
            # 命中但没有任何证据时，回退到本地关键词判断，降低模型“放水”的风险
            if hit and not evidence:
                local_point = next((r for r in current_result["rubric"] if r["id"] == rid), None)
                if local_point is not None:
                    hit = bool(local_point["hit"])
                    evidence = local_point.get("evidence", "")
            if hit:
                score += 1.0
        else:
            local_point = next((r for r in current_result["rubric"] if r["id"] == rid), None)
            hit = bool(local_point["hit"]) if local_point else False
            evidence = local_point.get("evidence", "") if local_point else ""
            comment = local_point.get("comment", "") if local_point else ""
        merged.append(
            {
                "id": rid,
                "point": point.get("point", ""),
                "hit": hit,
                "evidence": evidence if hit else "",
                "comment": comment or ("答到了这个评分点。" if hit else "还没有答到。"),
                "hint": point.get("hint", ""),
            }
        )
    base_hits = {r["id"] for r in base_result["rubric"] if r["hit"]}
    newly_hit = [{"id": r["id"], "point": r["point"]} for r in merged if r["hit"] and is_followup and r["id"] not in base_hits]
    max_score = float(len(merged))
    misconceptions_raw = raw.get("misconceptions") or []
    misconceptions = []
    if isinstance(misconceptions_raw, list):
        for item in misconceptions_raw:
            if isinstance(item, dict) and (item.get("feedback") or item.get("error")):
                misconceptions.append({"feedback": str(item.get("feedback") or item.get("error"))})
            elif isinstance(item, str) and item.strip():
                misconceptions.append({"feedback": item.strip()})
    # 本地明确识别出的典型误区仍然保留（去重）
    seen = {m["feedback"] for m in misconceptions}
    for m in current_result.get("misconceptions", []):
        fb = m.get("feedback")
        if fb and fb not in seen:
            misconceptions.append({"feedback": fb})
            seen.add(fb)
    return {
        "score": score,
        "max_score": max_score,
        "level": _level_for(score, max_score),
        "rubric": merged,
        "strengths": str(raw.get("strengths") or "").strip(),
        "gaps": str(raw.get("gaps") or "").strip(),
        "feedback": str(raw.get("feedback") or "").strip(),
        "follow_up": str(raw.get("follow_up") or "").strip(),
        "misconceptions": misconceptions,
        "newly_hit": newly_hit,
    }


def grade_open(
    pack: dict,
    question: dict,
    *,
    answer: str,
    reply: str | None = None,
    history: list[dict[str, Any]] | None = None,
    force_demo: bool = False,
) -> dict:
    """批改开放题。answer=首次作答；reply 非空表示学生在追问后的补充。"""
    history = history or []
    is_followup = bool(reply and str(reply).strip())
    base_answer = str(answer or "").strip()
    current_reply = str(reply or "").strip()

    prior_student_replies = []
    for item in history:
        if isinstance(item, dict) and item.get("role") == "student":
            content = str(item.get("content") or "").strip()
            if content:
                prior_student_replies.append(content)
    turn = len(prior_student_replies) + (1 if is_followup else 0)

    if is_followup:
        pieces = [base_answer] + prior_student_replies + [current_reply]
        current_answer = "\n".join(p for p in pieces if p)
    else:
        current_answer = base_answer

    base_result = local_grade_open(question, base_answer)
    current_result = local_grade_open(question, current_answer)
    local_out = _local_feedback(question, base_result=base_result, current_result=current_result, is_followup=is_followup, turn=turn)
    result = {
        "graded_by": "local",
        "type": "open",
        "is_followup": is_followup,
        "can_retry": True,
        **local_out,
    }

    cfg = get_llm_config()
    if cfg["configured"] and not force_demo:
        try:
            raw = evaluate_answer_llm(
                pack,
                question,
                base_answer=base_answer,
                current_answer=current_answer,
                history=history,
                is_followup=is_followup,
            )
            merged = _merge_llm_result(question, raw, current_result, base_result, is_followup)
            # 若模型没有给出反馈或追问，用本地的对应文本兜底
            for key in ("feedback", "follow_up", "strengths", "gaps"):
                if not merged.get(key):
                    merged[key] = local_out.get(key, "")
            result.update(merged)
            result["graded_by"] = "llm"
            result["llm_model"] = cfg["model"]
        except LLMError as exc:
            result["graded_by"] = "local-fallback"
            result["note"] = f"大模型批改暂时不可用，本次已自动使用本地评分点批改（{str(exc)[:80]}）。"
    return result


# ---------------------------------------------------------------------------
# 单选题批改
# ---------------------------------------------------------------------------
def grade_single_choice(pack: dict, question: dict, selected_index: int | None) -> dict:
    options = question.get("options") or []
    if selected_index is None or not isinstance(selected_index, int) or not (0 <= selected_index < len(options)):
        raise ValueError("请选择一个选项后再提交。")
    answer_index = int(question.get("answer", 0))
    correct = selected_index == answer_index
    letter = lambda i: chr(ord("A") + i)
    chosen_text = options[selected_index] if options else ""
    explanation = question.get("explanation") or ""
    matched_error = ""
    for err in question.get("common_errors") or []:
        err_text = str(err.get("error") or "")
        if err_text and (err_text == chosen_text or err_text in chosen_text or (len(chosen_text) > 3 and chosen_text in err_text)):
            matched_error = str(err.get("feedback") or "")
            break
    if correct:
        feedback = f"回答正确！{explanation}"
        follow_up = "追问一步：你能不只看选项，用一句话说出选择它的依据吗？"
        level = "完全正确"
        point = f"选出正确选项 {letter(answer_index)}"
    else:
        hint = matched_error or "这个选项还不对。回到材料中找一找关键数据或关键词，再重新读一遍题目。"
        feedback = f"再想一想。{hint}"
        follow_up = "你可以先回到材料中找出关键句，或者说说你是怎么想的，再重新选择一次。"
        level = "再想一想"
        point = f"选出正确选项 {letter(answer_index)}"
    return {
        "graded_by": "local",
        "type": "single_choice",
        "correct": correct,
        "selected_index": selected_index,
        "correct_index": answer_index,
        "selected_letter": letter(selected_index),
        "correct_letter": letter(answer_index),
        "score": 1.0 if correct else 0.0,
        "max_score": 1.0,
        "level": level,
        "rubric": [
            {
                "id": "choice",
                "point": point,
                "hit": correct,
                "evidence": f"选择了 {letter(selected_index)}" if correct else f"选择了 {letter(selected_index)}，正确答案是 {letter(answer_index)}",
                "comment": "选择正确。" if correct else "再读一读材料和解析，重新选择。",
            }
        ],
        "strengths": "你选出了正确选项。" if correct else "你完成了这次选择，接下来我们一起找原因。",
        "gaps": "" if correct else point + "。",
        "feedback": feedback,
        "follow_up": follow_up,
        "misconceptions": [],
        "newly_hit": [],
        "is_followup": False,
        "can_retry": not correct,
        "explanation": explanation,
    }
