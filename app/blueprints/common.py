"""蓝图构造辅助函数：让五个主题的题库、案例和互动使用同一结构。"""
from __future__ import annotations


def flow(*items) -> list[dict]:
    """flow(("情境导入", 3, "说明", "intro"), ...)"""
    return [
        {"step": idx + 1, "title": title, "minutes": minutes, "summary": summary, "section": section}
        for idx, (title, minutes, summary, section) in enumerate(items)
    ]


def objectives(*items) -> list[dict]:
    out = []
    for item in items:
        if isinstance(item, tuple):
            out.append({"text": item[0], "tag": item[1] if len(item) > 1 else ""})
        else:
            out.append({"text": str(item), "tag": ""})
    return out


def kp(term: str, definition: str, example: str = "") -> dict:
    return {"term": term, "definition": definition, "example": example}


def mis(myth: str, truth: str) -> dict:
    return {"myth": myth, "truth": truth}


def rp(point: str, groups: list[list[str]], required: int | None = None, hint: str = "") -> dict:
    return {
        "point": point,
        "keywords": groups,
        "required": len(groups) if required is None else required,
        "hint": hint,
    }


def qc(
    qid: str,
    level: str,
    kind: str,
    stem: str,
    options: list[str],
    answer: int,
    explanation: str,
    *,
    errors: list[tuple[str, str]] | None = None,
    source_ref: str = "",
    context: str = "",
) -> dict:
    q = {
        "id": qid,
        "type": "single_choice",
        "level": level,
        "kind": kind,
        "stem": stem,
        "options": options,
        "answer": answer,
        "explanation": explanation,
        "common_errors": [{"error": e, "feedback": f} for e, f in (errors or [])],
        "source_ref": source_ref,
    }
    if context:
        q["context"] = context
    return q


def qo(
    qid: str,
    level: str,
    kind: str,
    stem: str,
    reference_answer: str,
    rubric: list[dict],
    *,
    explanation: str = "",
    hints: list[str] | None = None,
    follow_up_correct: str = "",
    follow_up_hint: str = "",
    misconceptions: list[tuple[list[str], str]] | None = None,
    errors: list[tuple[str, str]] | None = None,
    source_ref: str = "",
    context: str = "",
) -> dict:
    q = {
        "id": qid,
        "type": "open",
        "level": level,
        "kind": kind,
        "stem": stem,
        "reference_answer": reference_answer,
        "rubric": rubric,
        "explanation": explanation,
        "hints": hints or [],
        "follow_up_correct": follow_up_correct,
        "follow_up_hint": follow_up_hint,
        "misconceptions": [{"keywords": kws, "feedback": fb} for kws, fb in (misconceptions or [])],
        "common_errors": [{"error": e, "feedback": f} for e, f in (errors or [])],
        "source_ref": source_ref,
    }
    if context:
        q["context"] = context
    return q


def case(
    cid: str,
    title: str,
    *,
    characters: list[tuple[str, str, str]],
    scene: str,
    problem: str,
    data: list[tuple[str, str, str]] | None = None,
    explanation: str = "",
    misconception: str = "",
    discussion: str = "",
    icon: str = "🔎",
) -> dict:
    return {
        "id": cid,
        "title": title,
        "icon": icon,
        "characters": [{"name": n, "role": r, "emoji": e} for n, r, e in characters],
        "scene": scene,
        "problem": problem,
        "data": [{"label": l, "value": v, "note": n} for l, v, n in (data or [])],
        "explanation": explanation,
        "misconception": misconception,
        "discussion": discussion,
    }


def classify(
    aid: str,
    title: str,
    subtitle: str,
    goal: str,
    prompt: str,
    buckets: list[tuple[str, str, str]],
    items: list[tuple[str, str, str, str, str]],
    conclusion: str,
    *,
    variant: str = "label_explorer",
    claim: str = "",
    icon: str = "",
) -> dict:
    """buckets: (id, label, desc)；items: (label, value, bucket_id, explain, id)"""
    return {
        "id": aid,
        "type": "classify",
        "variant": variant,
        "icon": icon or ("⚖️" if variant == "evidence_board" else "🗂️"),
        "title": title,
        "subtitle": subtitle,
        "goal": goal,
        "prompt": prompt,
        "claim": claim,
        "buckets": [{"id": bid, "label": label, "desc": desc} for bid, label, desc in buckets],
        "items": [
            {"id": item_id, "label": text, "value": value, "bucket": bucket, "explain": explain}
            for text, value, bucket, explain, item_id in items
        ],
        "conclusion": conclusion,
    }


def sequence(
    aid: str,
    title: str,
    subtitle: str,
    goal: str,
    prompt: str,
    steps: list[tuple[str, str, str]],
    conclusion: str,
    icon: str = "🧩",
) -> dict:
    """steps: (id, text, explain)，按正确顺序给出。"""
    return {
        "id": aid,
        "type": "sequence_builder",
        "icon": icon,
        "title": title,
        "subtitle": subtitle,
        "goal": goal,
        "prompt": prompt,
        "steps": [{"id": sid, "text": text, "explain": explain} for sid, text, explain in steps],
        "correctOrder": [sid for sid, _, _ in steps],
        "conclusion": conclusion,
    }


def dialogue(
    aid: str,
    title: str,
    subtitle: str,
    goal: str,
    *,
    character: tuple[str, str, str],
    scene: str,
    start: str,
    max_score: float,
    nodes: dict,
    conclusion: str,
    icon: str = "💬",
) -> dict:
    return {
        "id": aid,
        "type": "branch_dialogue",
        "icon": icon,
        "title": title,
        "subtitle": subtitle,
        "goal": goal,
        "character": {"name": character[0], "role": character[1], "emoji": character[2]},
        "scene": scene,
        "start": start,
        "maxScore": max_score,
        "nodes": nodes,
        "conclusion": conclusion,
    }


def node(speaker: str, text: str, options: list[tuple[str, str, float, str]] | None = None,
         *, ending: bool = False, success: bool = False, summary: str = "") -> dict:
    """options: (text, next, score, feedback)"""
    data = {
        "speaker": speaker,
        "text": text,
        "options": [
            {"text": o[0], "next": o[1], "score": o[2], "feedback": o[3],
             "quality": "best" if o[2] > 0 else "bad"}
            for o in (options or [])
        ],
        "ending": ending or not options,
        "success": success,
    }
    if summary:
        data["summary"] = summary
    return data
