"""离线演示生成器。

没有配置大模型 API Key 时，系统用本模块保证 Demo 可完整运行：
1. 先按小学科学主题关键词匹配内置“主题蓝图”（膳食健康、生长发育、水循环、光合作用、光的传播）；
2. 如果上传的是其他小学科学内容，则使用通用离线生成器：从文本中抽取概念句、生成案例、分层问题与通用互动。
配置大模型后，由 llm.py 负责面向任意小学科学内容的生成。
"""
from __future__ import annotations

import re
from collections import Counter

from .blueprints import growth, light, nutrition, photosynthesis, water_cycle
from .blueprints.common import rp
from .pack_utils import normalize_pack

BLUEPRINTS = [nutrition, growth, water_cycle, photosynthesis, light]
BLUEPRINT_MAP = {module.META["id"]: module for module in BLUEPRINTS}

_STOP_START = (
    "这", "那", "它", "他", "她", "我们", "人们", "他们", "你们", "我", "你", "如果", "因为", "所以",
    "但是", "而且", "可以", "能够", "需要", "通过", "有的", "一种", "这些", "那些", "什么", "怎样",
    "为什么", "下面", "下列", "其中", "这样", "那样", "这种", "那种", "图片", "材料", "大家",
)
_BAD_TERM_PARTS = ("，", ",", "、", "。", "；", "：", "的", "了", "和", "与", "或", "在", "把", "被", "让", "使", "对", "向", "从", "到", "为")
_FACT_MARKERS = (
    "叫做", "称为", "是指", "指的是", "叫", "包括", "分为", "主要", "作用", "特点", "原理", "因为", "所以",
    "能够", "需要", "通过", "利用", "变成", "形成", "属于", "影响", "条件", "结果", "意义", "过程",
)


def _get(options, key: str, default=None):
    if options is None:
        return default
    if isinstance(options, dict):
        return options.get(key, default)
    return getattr(options, key, default)


def _squash(text: str) -> str:
    return re.sub(r"\s+", "", text or "")


def score_topics(text: str, focus: str = "") -> list[tuple[object, float]]:
    normalized_text = _squash(text)
    normalized_focus = _squash(focus)
    scored: list[tuple[object, float]] = []
    for module in BLUEPRINTS:
        meta = module.META
        score = 0.0
        for kw in meta["keywords"]:
            count = normalized_text.count(kw)
            if count:
                # 长关键词更具区分度，封顶避免重复刷分
                score += (1.0 + min(len(kw), 6) / 3.0) * min(count, 4)
        if normalized_focus:
            # 教师/学生明确填写的“学习侧重点”优先级高于材料中顺带出现的词
            if meta["name"] in normalized_focus or any(kw in normalized_focus for kw in meta["title_keywords"]):
                score += 200
            else:
                for kw in meta["keywords"][:10]:
                    if kw in normalized_focus:
                        score += 3
        if score > 0:
            scored.append((module, round(score, 2)))
    scored.sort(key=lambda item: item[1], reverse=True)
    return scored


def choose_topic(material: dict, focus: str = "") -> tuple[object | None, list[tuple[object, float]]]:
    pages = material.get("pages") or []
    text = "\n".join(str(p.get("text") or "") for p in pages)
    scored = score_topics(text, focus)
    # 只有一条弱信号时不强行套蓝图，交给通用生成器
    if scored and scored[0][1] >= 3.0:
        return scored[0][0], scored
    return None, scored


def _source_from_material(material: dict, text: str) -> dict:
    pages = material.get("pages") or []
    return {
        "title": material.get("title") or "未命名材料",
        "source_type": material.get("source_type") or "text",
        "page_count": len(pages),
        "pages": [
            {
                "label": p.get("label") or f"第 {p.get('page_no') or idx + 1} 页",
                "title": p.get("title") or "",
                "page_no": p.get("page_no"),
            }
            for idx, p in enumerate(pages)
        ],
        "excerpt": re.sub(r"\s+", " ", text)[:220],
    }


# ============================================================================
# 通用离线生成器（任何小学科学文本都能生成一份基础学习包）
# ============================================================================
def _split_sentences(text: str) -> list[str]:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    raw = re.split(r"[。！？!?；;\n]+", text)
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        s = re.sub(r"\s+", "", item).strip("，,：:、　 ")
        s = re.sub(r"^[0-9一二三四五六七八九十]+[.．、)]", "", s).strip()
        if len(s) < 8 or len(s) > 120:
            continue
        if s in seen:
            continue
        seen.add(s)
        out.append(s)
    return out


def _select_facts(sentences: list[str], limit: int = 7) -> list[str]:
    scored = []
    for idx, s in enumerate(sentences):
        score = 0.0
        if any(marker in s for marker in _FACT_MARKERS):
            score += 3
        if "是" in s:
            score += 1
        if re.search(r"\d", s):
            score += 1
        if 12 <= len(s) <= 64:
            score += 1
        if s.startswith(("请", "思考", "研讨", "讨论", "探索", "试一试", "观察并记录")):
            score -= 1.5
        scored.append((score, idx, s))
    scored.sort(key=lambda x: (-x[0], x[1]))
    top = sorted(scored[:limit], key=lambda x: x[1])
    return [s for _, _, s in top]


_DEF_RE = re.compile(
    r"([一-鿿A-Za-z][一-鿿A-Za-z0-9（）()·]{1,11}?)(是指|叫做|称为|指的是|是)([^。；！？\n]{5,60})"
)
_QUESTION_START_RE = re.compile(r"^(怎样|怎么|什么|为什么|为何|如何|哪些|哪里|哪儿|谁|几|多少|是否|不是|有没有|能不能|会不会|可以吗|吗|呢)")
_STRUCT_SPLIT_RE = re.compile(
    r"(?:通常|一般|主要|分为|包括|叫做|称为|可以|能够|需要|所以|因为|如果|那么|并且|而且|或者|以及|通过|进行|对于|关于|为了|是指|指的是|形成|变成|产生|发生)+"
    r"|[的地得和与及或把被将使让但而就都也还很更最是在有能会要可应以对为向从到由着过吗呢啊吧]+"
    r"|[^一-鿿A-Za-z0-9%]+"
)


def _extract_key_points(facts: list[str], limit: int = 5) -> list[dict]:
    points: list[dict] = []
    seen_terms: set[str] = set()
    for fact in facts:
        for match in _DEF_RE.finditer(fact):
            term = match.group(1).strip()
            connector = match.group(2)
            body = match.group(3).strip("，, ")
            # 去掉主语前的连接词
            term = re.sub(r"^(其中|但是|而且|所以|因为|如果|当|当的|而|并且|同时|另外|此外|一般|通常|其实)", "", term)
            if not (2 <= len(term) <= 10) or term in seen_terms:
                continue
            if any(term.startswith(stop) for stop in _STOP_START):
                continue
            if any(part in term for part in _BAD_TERM_PARTS):
                continue
            if len(body) < 5:
                continue
            # 跳过“声音是怎样产生的”这类疑问句，以及“不是因为……”这类否定/转折残句
            if _QUESTION_START_RE.match(body) or body.startswith(("因为", "由于", "为了", "通过", "用来", "否", "否能", "否会", "否需要")):
                continue
            if re.search(r"(怎样|怎么|为什么|哪些|什么|如何)", body[:8]):
                continue
            seen_terms.add(term)
            definition = (f"是{body}" if connector == "是" else f"{connector}{body}") + "。"
            points.append({"term": term, "definition": definition, "example": fact if not fact.startswith(term) else ""})
            if len(points) >= limit:
                return points
    # 兜底：定义句不足时，用“更像知识要点”的句子补齐（优先含需要/作用/特点/属于等标记的句子）
    fallback_idx = 0
    prioritized = sorted(
        enumerate(facts),
        key=lambda pair: (-sum(1 for marker in _FACT_MARKERS if marker in pair[1]), pair[0]),
    )
    for _, fact in prioritized:
        if len(points) >= min(limit, 3):
            break
        if len(fact) > 56:
            continue
        if any(p["definition"].rstrip("。") in fact or fact in p["definition"] for p in points):
            continue
        if any(q in fact for q in ("？", "?", "怎样", "为什么", "哪些")):
            continue
        fallback_idx += 1
        term = f"要点{fallback_idx}"
        while term in seen_terms:
            fallback_idx += 1
            term = f"要点{fallback_idx}"
        seen_terms.add(term)
        points.append({"term": term, "definition": fact + "。", "example": ""})
    return points


def _auto_groups(text: str, limit: int = 4) -> list[list[str]]:
    """从定义文字中抽取实词片段，作为离线批改的关键词组（按虚词切分）。"""
    chunks = _STRUCT_SPLIT_RE.split(text or "")
    skip = {
        "我们", "可以", "能够", "通过", "进行", "以及", "或者", "一个", "一种", "这种", "这个", "那个", "材料", "说明",
        "主要", "重要", "通常", "叫做", "称为", "指的是", "是指", "什么", "自己", "没有", "不是", "就是", "还是",
        "需要", "它们", "人们", "怎样", "怎么", "为什么", "哪些", "如何", "产生", "发生", "形成", "变成", "为了",
        "对于", "关于", "因为", "所以", "如果", "那么", "知道", "认识", "理解", "说出", "举例", "描述", "解释",
        "比较", "分析", "学会",
    }
    groups: list[list[str]] = []
    seen: set[str] = set()
    for chunk in chunks:
        chunk = chunk.strip()
        if len(chunk) < 2 or chunk in skip:
            continue
        if len(chunk) <= 6:
            candidates = [chunk]
        else:
            candidates = re.findall(r"[一-鿿]{2,3}", chunk)
            if len(candidates) <= 1:
                candidates = [chunk[:4], chunk[-4:]] if len(chunk) >= 8 else [chunk[:6]]
        for cand in candidates:
            if len(cand) < 2 or cand in seen or cand in skip:
                continue
            groups.append([cand])
            seen.add(cand)
            if len(groups) >= limit:
                return groups
    return groups


def _extract_numbers(text: str) -> list[str]:
    found = re.findall(r"\d+(?:\.\d+)?\s*[一-鿿%]{1,5}", text or "")
    out, seen = [], set()
    for item in found:
        item = item.strip()
        if item not in seen and len(item) >= 2:
            seen.add(item)
            out.append(item)
        if len(out) >= 4:
            break
    return out


def _clean_title(material: dict, focus: str, pages: list[dict]) -> str:
    for candidate in (focus, material.get("title"), (pages[0].get("title") if pages else "")):
        candidate = re.sub(r"\s+", " ", str(candidate or "")).strip()
        if candidate and candidate not in ("自动", "未命名材料", "粘贴的文字", "新建材料", "页面"):
            candidate = re.sub(r"(教材照片范例|普通文本范例|文本范例).*$", "", candidate).strip(" ·-—")
            if 2 <= len(candidate) <= 34:
                return candidate
    return "小学科学探究"


def _build_generic(material: dict, focus: str = "") -> dict:
    pages = material.get("pages") or []
    full_text = "\n".join(str(p.get("text") or "") for p in pages)
    sentences = _split_sentences(full_text)
    facts = _select_facts(sentences, limit=7)
    if not facts:
        facts = [re.sub(r"\s+", " ", full_text).strip()[:120] or "请先在材料中补充要学习的科学内容。"]
    title = _clean_title(material, focus, pages)
    key_points = _extract_key_points(facts, limit=5)
    terms = [p["term"] for p in key_points]
    main_term = terms[0] if terms else title
    second_term = terms[1] if len(terms) > 1 else "科学探究"
    numbers = _extract_numbers(full_text)

    # ---- 案例 ----
    data = [(f"材料线索 {i + 1}", facts[i][:64] + ("……" if len(facts[i]) > 64 else ""), "") for i in range(min(3, len(facts)))]
    cases = [
        {
            "id": "c1",
            "title": f"小科的发现：从《{title[:16]}》说起",
            "icon": "🔎",
            "characters": [
                {"name": "小科", "role": "爱提问的小学生", "emoji": "🧑‍🔬"},
                {"name": "科学老师", "role": "引导者", "emoji": "👩‍🏫"},
            ],
            "scene": f"科学课上，小科读到一段关于“{title}”的材料：{facts[0][:70]}{'……' if len(facts[0]) > 70 else ''} 他产生了几个疑问，想请你一起找答案。",
            "problem": f"读了这段材料，你能用自己的话说出「{main_term}」是什么或包含哪些关键信息吗？材料中的哪个事实最能支持你的说法？",
            "data": [{"label": l, "value": v, "note": n} for l, v, n in data],
            "explanation": "参考答案要点：" + "；".join(f"（{i + 1}）{f}。" for i, f in enumerate(facts[:4])),
            "misconception": "把“背下结论”当成“真正理解”，不去追问“为什么”和“证据在哪里”。",
            "discussion": f"材料中哪一个事实最让你意外？你能用「{main_term}」解释一个生活中的现象吗？",
        }
    ]
    if numbers:
        cases.append(
            {
                "id": "c2",
                "title": "数据里的发现",
                "icon": "📊",
                "characters": [{"name": "小科", "role": "数据观察员", "emoji": "🧑‍🔬"}],
                "scene": f"小科在材料里圈出了几个数据：{'、'.join(numbers)}。数字能帮助我们更准确地描述现象，但数字本身不会说话。",
                "problem": "这些数字分别说明了什么？如果其中一个数字变大或变小，原来的结论还成立吗？",
                "data": [{"label": f"数据 {i + 1}", "value": n, "note": "来自材料原文"} for i, n in enumerate(numbers)],
                "explanation": "读数据时要同时关注三点：① 数字对应的对象是什么；② 单位是什么；③ 条件是什么。离开条件和单位，数字很容易被误读。具体含义请回到材料原文核对。",
                "misconception": "只看到数字大就说“更重要/更好”，忽略单位、条件和比较对象。",
                "discussion": "你能给材料再补充一个数据或例子，让结论更有说服力吗？",
            }
        )

    # ---- 互动 ----
    fact_items = []
    for i, point in enumerate(key_points[:3]):
        fact_items.append(
            {
                "id": f"gi-fact-{i + 1}",
                "label": point["definition"][:58] + ("……" if len(point["definition"]) > 58 else ""),
                "value": "材料信息",
                "bucket": "fact",
                "explain": "这是材料中直接给出的信息或结论，可以作为回答问题的依据。",
            }
        )
    guess_items = [
        {"id": "gi-guess-1", "label": "只要把结论背下来，就说明真正学会了。", "value": "学习观点", "bucket": "guess", "explain": "背下来只是记忆。能解释、举例、找证据、换情境应用，才更接近真正理解。"},
        {"id": "gi-guess-2", "label": "这个现象一定只有一种解释，不用再找证据。", "value": "绝对化说法", "bucket": "guess", "explain": "科学结论需要证据支持，很多现象可能有多种解释，需要进一步探究。"},
        {"id": "gi-guess-3", "label": "我觉得它是什么样的，它就是什么样的。", "value": "个人感觉", "bucket": "guess", "explain": "个人感觉不能代替观察和证据，科学判断要基于可检验的事实。"},
    ]
    activities = [
        {
            "id": "a1",
            "type": "classify",
            "variant": "label_explorer",
            "icon": "🗂️",
            "title": "信息分拣：材料事实还是待检验说法？",
            "subtitle": "分类挑战 · 学会区分事实与观点",
            "goal": "能区分材料直接给出的事实和需要证据检验的说法，知道科学结论要有依据。",
            "prompt": "读一读下面的卡片，判断它更像“材料中的事实/结论”，还是“需要证据检验的说法”，把它送回对应的分类桶。",
            "buckets": [
                {"id": "fact", "label": "材料中的事实/结论", "desc": "材料直接告诉我们的信息或科学结论，可以作为回答问题的依据。"},
                {"id": "guess", "label": "需要证据检验的说法", "desc": "个人感觉、绝对化的断言或没有给出证据的说法，不能直接当作结论。"},
            ],
            "items": fact_items + guess_items if fact_items else guess_items,
            "conclusion": "读科学材料时，先分清“材料告诉我们的事实”和“还需要证据检验的说法”，你的结论才有依据。",
        },
        {
            "id": "a2",
            "type": "sequence_builder",
            "icon": "🧩",
            "title": "科学探究的一般过程",
            "subtitle": "排序挑战 · 遇到新问题怎样研究？",
            "goal": "知道科学探究的一般步骤，并能在学习材料时按顺序思考。",
            "prompt": f"学习“{title}”时，如果遇到一个想研究的新问题，可以按什么顺序开展探究？请把下面的步骤排成合理顺序。（先点卡片加入，再用 ↑ ↓ 调整。）",
            "steps": [
                {"id": "s1", "text": "提出问题：明确想研究什么", "explain": "问题是探究的起点。问题要具体、可以被研究。"},
                {"id": "s2", "text": "作出假设：根据已有知识先猜一猜", "explain": "假设不是结论，它需要接受证据的检验。"},
                {"id": "s3", "text": "制定计划：想清楚怎样收集证据", "explain": "要公平比较，控制好变量，想好观察和记录什么。"},
                {"id": "s4", "text": "搜集证据：观察、实验、查阅资料", "explain": "证据要真实、可重复，不能只凭感觉。"},
                {"id": "s5", "text": "处理信息：整理数据，寻找规律", "explain": "把数据画成表格或图，更容易发现规律。"},
                {"id": "s6", "text": "得出结论：用证据支持或修正假设", "explain": "结论要与证据对应；证据不足时要说明局限。"},
                {"id": "s7", "text": "反思评价：还有哪些问题值得继续研究？", "explain": "科学探究常常会引出新的问题，可以继续改进方案。"},
            ],
            "correctOrder": ["s1", "s2", "s3", "s4", "s5", "s6", "s7"],
            "conclusion": "科学探究不是“背结论”，而是围绕问题找证据、讲道理。今天学的「" + main_term + "」也可以用这样的方法继续研究。",
        },
        {
            "id": "a3",
            "type": "branch_dialogue",
            "icon": "💬",
            "title": "小科的疑问：背下来就够了吗？",
            "subtitle": "分支对话 · 怎样才算真正学会？",
            "goal": "知道真正的理解不是死记硬背，而是能解释、举例、找证据并应用。",
            "character": {"name": "小科", "role": "爱提问的小学生", "emoji": "🧑‍🎓"},
            "scene": f"小科读完“{title}”的材料后说：“这段话我已经会背了，是不是就说明我真正学懂了？”",
            "start": "start",
            "maxScore": 4,
            "nodes": {
                "start": {
                    "speaker": "小科",
                    "text": "这段话我已经会背了，是不是就说明我真正学懂了？",
                    "options": [
                        {"text": "会背只是第一步。能用自己的话解释、举出例子、找到证据，才算真正理解。", "next": "how", "score": 2, "feedback": "你说到了关键：理解比记忆更深一层，要能解释、举例和找证据。", "quality": "best"},
                        {"text": "对，背熟了考试就没问题了。", "next": "why", "score": 0, "feedback": "背熟能应对默写，但遇到新情境或“为什么”时，可能就答不上来了。", "quality": "bad"},
                        {"text": "背不背都一样，不用看材料。", "next": "end_fail", "score": 0, "feedback": "理解不是不要材料，而是要在读懂材料的基础上思考和运用。", "quality": "bad"},
                    ],
                },
                "why": {
                    "speaker": "小科",
                    "text": "那我该怎么办？",
                    "options": [
                        {"text": "先读材料，找出关键词，再试着合上书用自己的话解释给自己听。", "next": "how", "score": 2, "feedback": "合上材料复述，是检验自己有没有真正理解的好办法。", "quality": "best"},
                        {"text": "继续多背几遍就行了。", "next": "end_fail", "score": 0, "feedback": "重复背诵能加深记忆，但不能代替理解和运用。", "quality": "bad"},
                    ],
                },
                "how": {
                    "speaker": "小科",
                    "text": "你能给我一个具体的方法吗？",
                    "options": [
                        {"text": f"画一张概念图，把「{main_term}」和「{second_term}」的关系画出来，再举一个生活中的例子。", "next": "end_success", "score": 2, "feedback": "概念图帮你组织知识，举例子帮你把知识和生活联系起来。", "quality": "best"},
                        {"text": "把所有字抄十遍。", "next": "end_half", "score": 0, "feedback": "抄写能熟悉文字，但不会自动带来理解。试试“合上书讲出来 + 举例子”。", "quality": "bad"},
                    ],
                },
                "end_success": {
                    "speaker": "小科",
                    "text": "明白了！我先合上书讲一遍，再画张图、举个生活中的例子。",
                    "ending": True,
                    "success": True,
                    "summary": "你帮小科找到了真正学会的方法：理解概念关系 + 用自己的话解释 + 联系生活举例。",
                },
                "end_half": {
                    "speaker": "小科",
                    "text": "抄十遍真的不够吗？",
                    "ending": True,
                    "success": False,
                    "summary": "抄写不等于理解。更好的办法是：合上书复述、画概念图、举例说明。",
                },
                "end_fail": {
                    "speaker": "小科",
                    "text": "那我到底该怎么学呢？",
                    "ending": True,
                    "success": False,
                    "summary": "死记硬背不是真正的理解。试着用自己的话解释、找证据、举例子。",
                },
            },
            "conclusion": "真正学会一个科学概念，要能解释它、举出例子、找到证据，并在新情境中运用它。",
        },
    ]

    # ---- 分层问题 ----
    questions: list[dict] = []
    if len(key_points) >= 3:
        cands = key_points[:4]
        stem_term = cands[0]["term"]
        def shorten(text: str) -> str:
            return text[:46] + ("……" if len(text) > 46 else "")
        correct_def = shorten(cands[0]["definition"].rstrip("。"))
        distractors = [shorten(p["definition"].rstrip("。")) for p in cands[1:]]
        # 正确答案固定放在索引 1，避免总是选 A；干扰项来自材料中的其他概念
        ordered_defs = [distractors[0], correct_def] + distractors[1:]
        correct_idx = 1
        questions.append(
            {
                "id": "q1", "type": "single_choice", "level": "基础", "kind": "找证据",
                "stem": f"关于「{stem_term}」，材料中是怎样说明的？",
                "options": ordered_defs, "answer": correct_idx,
                "explanation": f"材料中指出：{stem_term}——{cands[0]['definition'].rstrip('。')}。其他选项是材料中其他概念的说法，不能混用。",
                "common_errors": [{"error": "张冠李戴", "feedback": "回到材料中圈出题干里的概念名称，再读它后面的解释，不要把不同概念的说法混在一起。"}],
                "source_ref": "材料原文",
            }
        )
    else:
        fact0 = facts[0]
        correct_idx = 1
        opts = [fact0[:48] + ("……" if len(fact0) > 48 else ""), "材料说明这一主题与生活没有任何关系", "只要背下结论，不需要任何证据", "材料没有提供任何信息"]
        # 把正确项放到索引 1
        opts[0], opts[1] = opts[1], opts[0]
        questions.append(
            {
                "id": "q1", "type": "single_choice", "level": "基础", "kind": "找证据",
                "stem": "根据材料，下列说法正确的是？",
                "options": opts, "answer": correct_idx,
                "explanation": f"材料中明确提到：{fact0}。其余说法都与材料内容或科学学习方式不符。",
                "common_errors": [], "source_ref": "材料原文",
            }
        )

    def0 = key_points[0]["definition"].rstrip("。") if key_points else facts[0]
    main_kp = key_points[0] if key_points else {"term": title, "definition": def0}
    groups0 = _auto_groups(def0, limit=4)
    q2_required = 1 if len(groups0) <= 2 else 2
    q2_rubric = [
        rp(
            f"能用自己的话说明「{main_kp['term']}」的含义，包含材料中的关键信息（参考：{def0[:52]}）。",
            groups0,
            q2_required if groups0 else 1,
            hint=f"回到材料中找到含有「{main_kp['term']}」的句子，圈出其中的关键词，再用自己的话连起来。",
        )
    ]
    questions.append(
        {
            "id": "q2", "type": "open", "level": "基础", "kind": "解释",
            "stem": f"请用自己的话解释「{main_kp['term']}」。要求：说清它是什么，或包含哪些关键信息。",
            "reference_answer": f"{main_kp['term']}：{def0}。",
            "rubric": q2_rubric,
            "explanation": f"参考答案：{main_kp['term']}——{def0}。用自己的话解释时，要保留关键信息，而不是只把原句抄一遍。",
            "hints": [
                f"在材料中找到「{main_kp['term']}」出现的句子，看看它前后说了什么。",
                "圈出句子中的关键词，合上材料，试着用自己的话把它们连成一句完整的话。",
            ],
            "follow_up_correct": f"追问一步：你能举一个生活中的例子，说明「{main_kp['term']}」吗？",
            "follow_up_hint": f"回到材料中含有「{main_kp['term']}」的句子，补充句子里的关键信息。",
            "misconceptions": [],
            "common_errors": [{"error": "只抄原句不理解", "feedback": "能抄下原句不错，但试着合上材料，用自己的话再说一遍，并标出关键词。"}],
            "source_ref": "材料原文",
        }
    )
    questions.append(
        {
            "id": "q3", "type": "open", "level": "进阶", "kind": "换情境",
            "stem": f"生活中哪些现象或问题可能用到今天学到的「{main_kp['term']}」？请举一个具体例子，并说明理由。",
            "reference_answer": f"示例：生活中……（举出一个与「{main_kp['term']}」有关的具体事例），因为……（用「{main_kp['term']}」的含义或材料中的原理解释这个事例）。",
            "rubric": [
                rp("举出一个具体、可理解的生活实例（不是只说“生活中有很多”）。", [["比如", "例如", "譬如", "生活中", "家里", "学校", "公园", "厨房", "天气", "每天", "有一次", "上次", "吃饭", "运动", "种花", "下雨", "用电", "骑车", "刷牙", "洗手"]], 1, hint="先想一个具体场景：什么时候、在哪里、发生了什么事？"),
                rp(f"能用「{main_kp['term']}」或材料中的道理说明这个例子与知识的联系。", [[main_kp["term"]] + [g[0] for g in groups0[:2]], ["因为", "所以", "说明", "原理", "原因", "这是", "联系", "利用", "由于"]], 2, hint=f"用“因为……所以……”把例子和「{main_kp['term']}」连起来。"),
            ],
            "explanation": "好的举例要具体，并且能用今天学的概念解释它。只写“生活中有很多例子”而没有具体事例，或者只写例子而不说理由，都不够完整。",
            "hints": [
                "先想一个具体场景：什么时候、在哪里、发生了什么事？",
                f"用“因为……所以……”把例子和「{main_kp['term']}」连起来。",
            ],
            "follow_up_correct": "再追问一步：如果换一个完全不同的场景，这个道理还成立吗？为什么？",
            "follow_up_hint": f"补充一个具体例子，并用「{main_kp['term']}」说明理由。",
            "misconceptions": [],
            "common_errors": [{"error": "举例空泛", "feedback": "例子越具体越好：说清楚“谁、在哪里、做了什么、看到什么”。"}],
            "source_ref": "材料原文 · 迁移应用",
        }
    )
    questions.append(
        {
            "id": "q4", "type": "open", "level": "挑战", "kind": "找证据",
            "stem": "有人说：“只要把材料背下来，就说明真正学会了。”你同意吗？结合今天的内容，说说你的理由，并提一条检验自己是否学会的方法。",
            "reference_answer": "我不同意。背下来只是记住文字，真正学会还要能用自己的话解释概念、举例说明、找到证据，并在新情境中运用。检验方法例如：合上材料，用自己的话把今天学的概念讲给同学听，或者画一张概念图，举一个生活中的例子。",
            "rubric": [
                rp("表明不同意“背下来就等于学会”。", [["不同意", "不赞同", "不只是", "不能只", "不仅是", "还需要", "还要", "不够"]], hint="先表明态度：会背真的等于学会了吗？"),
                rp("说明真正学会需要理解、解释、举例、找证据或应用。", [["理解", "解释", "应用", "用自己", "联系", "举例", "为什么", "证据", "新情境"]], hint="除了背，还需要做到哪些事才算真正理解？"),
                rp("提出一条检验自己是否学会的具体方法。", [["合上书", "复述", "讲给", "画图", "概念图", "做题", "实验", "举例", "举一个", "解释给", "自己出题", "生活"]], hint="可以怎样检验自己？比如合上书讲给别人听、画概念图、举例子。"),
            ],
            "explanation": "这道题没有唯一答案，关键是观点 + 理由 + 方法。评分点：① 不同意“背下来就等于学会”；② 说明理解、解释、举例、找证据等更重要；③ 提出可操作的检验方法。",
            "hints": [
                "先表明态度：会背真的等于学会了吗？",
                "除了背，还需要做到哪些事才算真正理解？",
                "想一个能检验自己的办法：合上书讲一遍、画概念图、举个新例子……",
            ],
            "follow_up_correct": "追问一步：你打算从今天这份学习包里选哪个概念，用你刚才说的方法试一试？",
            "follow_up_hint": "从三个方面补充：表明态度、说明理由、提出一条具体的检验方法。",
            "misconceptions": [],
            "common_errors": [{"error": "只表态不解释", "feedback": "写出“不同意”之后，还要说明为什么，并给出一个具体可做的方法。"}],
            "source_ref": "学习方法反思",
        }
    )

    overview = (
        f"这份学习包围绕《{title}》中的材料展开。当前未配置大模型，系统使用离线演示生成器，"
        "从材料中自动抽取了核心信息，并生成了通用案例、互动与思考题；接入大模型后，将针对这份材料生成更贴合的案例和学科互动。"
    )
    takeaways = [p["definition"] for p in key_points[:5]] or [facts[0]]
    if not any("证据" in t for t in takeaways):
        takeaways.append("科学学习不只是记住结论，还要能解释、举例、找证据。")
    return {
        "title": f"《{title}》互动探究学习包",
        "subtitle": f"小学科学 · {title} · 离线通用版",
        "grade": "六年级",
        "duration": 25,
        "icon": "🔬",
        "topic": title,
        "overview": overview,
        "objectives": [
            {"text": f"能说出与「{title}」相关的核心概念和关键信息。", "tag": "知识"},
            {"text": "能用自己的话解释材料中的概念，并举出生活中的例子。", "tag": "方法"},
            {"text": "能区分材料事实与需要证据检验的说法，用证据支持自己的观点。", "tag": "探究"},
            {"text": "能反思自己的学习方式，尝试用解释、举例、画图等方法检验理解。", "tag": "应用"},
        ],
        "key_points": key_points,
        "misconceptions": [
            {"myth": "把材料背下来就等于真正学会了。", "truth": "记忆是基础，但真正学会还要能用自己的话解释、举例、找证据，并在新情境中运用。"},
            {"myth": "课本上的结论都是“绝对正确、不需要条件”的。", "truth": "科学结论通常有适用条件。读到结论时，要追问“在什么条件下成立”“有什么证据”。"},
        ],
        "lesson_flow": [
            {"step": 1, "title": "情境导入：从材料中发现问题", "minutes": 3, "summary": "阅读材料，找出最想弄明白的问题。", "section": "intro"},
            {"step": 2, "title": "案例探究：小科的发现", "minutes": 5, "summary": "结合材料线索，尝试解释核心概念。", "section": "case"},
            {"step": 3, "title": "互动实验：信息分拣 · 探究排序 · 学习对话", "minutes": 10, "summary": "区分事实与说法，排出科学探究步骤，帮小科找到真正学会的方法。", "section": "interactive"},
            {"step": 4, "title": "分层练习：解释、举例、找证据", "minutes": 5, "summary": "从概念解释到生活迁移，完成四道分层题。", "section": "practice"},
            {"step": 5, "title": "总结自评：我的学习收获", "minutes": 2, "summary": "用一句话说出今天最大的收获和一个还想研究的问题。", "section": "summary"},
        ],
        "cases": cases,
        "activities": activities,
        "questions": questions,
        "summary": {
            "takeaways": takeaways,
            "homework": f"从材料中选一个概念，用自己的话讲给家人听，并请家人提一个问题。把家人的问题记下来，看看能否用材料中的事实回答。",
            "challenge": f"找一找生活中与「{title}」有关的现象，写下你的观察，并提出一个还想继续研究的问题。",
        },
        "teacher_notes": {
            "tips": [
                "本学习包由离线演示生成器自动生成，建议教师先核对材料原文与关键概念，再根据学情调整题目和评分点。",
                "如需针对任意小学科学内容生成更贴合的案例、学科互动和追问，请在 .env 中配置大模型 API Key。",
            ],
            "differentiation": "基础薄弱的学生先完成“信息分拣”和 q1—q2；学有余力的学生完成 q3—q4，并尝试补充一个生活中的例子。",
            "materials": ["学习材料（文本）、学习单、纸笔"],
            "safety": "如后续根据材料开展实验或户外观察，请先进行安全评估并在教师或家长指导下进行。",
            "answer_key": [
                "q1：见题目选项与解析。",
                "q2：开放题，用自己的话包含核心概念的关键信息即可。",
                "q3：开放题，需要有具体生活实例，并说明与概念的联系。",
                "q4：开放题，观点 + 理由 + 一条检验方法。",
            ],
        },
    }


class DemoGenerator:
    """离线演示生成器入口。"""

    @staticmethod
    def generate(material: dict, options=None) -> dict:
        options = options or {}
        focus = str(_get(options, "focus", "") or "").strip()
        grade_opt = str(_get(options, "grade", "自动") or "自动")
        try:
            duration = int(_get(options, "duration", 25) or 25)
        except (TypeError, ValueError):
            duration = 25
        pages = material.get("pages") or []
        text = "\n".join(str(p.get("text") or "") for p in pages)

        module, scored = choose_topic(material, focus)
        top_score = scored[0][1] if scored else 0.0
        # 只有得分接近主主题一半以上的主题才算“混合主题”，避免把顺带出现的词误报成多主题
        detect_threshold = max(6.0, top_score * 0.35)
        detected_topics = [m.META["name"] for m, s in scored if s >= detect_threshold and s >= 3.0]
        if module is not None:
            pack = module.build()
            pack["demo_blueprint"] = module.META["id"]
            pack["demo_label"] = f"离线演示生成器 · {module.META['name']}主题蓝图"
            pack["mode_note"] = (
                f"当前未配置大模型 API Key，系统匹配到「{module.META['name']}」小学科学主题蓝图，"
                "使用内置的离线互动与题库生成。内容依据所选材料组织；接入大模型后，可针对任意小学科学材料生成专属学习包。"
            )
            if len(detected_topics) > 1:
                pack["topic_note"] = (
                    f"所选材料涉及多个主题（{'、'.join(detected_topics[:3])}），本学习包聚焦「{module.META['name']}」。"
                    "如果想生成其他主题，可以缩小选页范围，或在“学习侧重点”里填写主题。"
                )
        else:
            pack = _build_generic(material, focus=focus)
            pack["demo_blueprint"] = "generic"
            pack["demo_label"] = "离线演示生成器 · 通用抽取版"
            pack["mode_note"] = (
                "当前未配置大模型 API Key，系统使用离线通用生成器，从材料中抽取关键信息并生成案例、互动和分层问题。"
                "接入大模型后，将针对这份小学科学材料生成更贴合的学科案例与互动。"
            )
            if scored and scored[0][1] > 0:
                threshold = max(3.0, scored[0][1] * 0.35)
                detected_topics = [m.META["name"] for m, s in scored if s >= threshold]
        pack["detected_topics"] = detected_topics[:5]

        source = _source_from_material(material, text)
        normalized = normalize_pack(
            pack,
            new_id=True,
            generated_by="demo",
            grade=grade_opt,
            duration=duration,
            source=source,
            material_id=material.get("id"),
        )
        # normalize_pack 会保留额外字段；再次确保 demo 标记存在
        normalized["demo_blueprint"] = pack.get("demo_blueprint", "generic")
        normalized["demo_label"] = pack.get("demo_label", "")
        normalized["mode_note"] = pack.get("mode_note", "")
        if pack.get("topic_note"):
            normalized["topic_note"] = pack["topic_note"]
        normalized["detected_topics"] = pack.get("detected_topics", [])
        return normalized
