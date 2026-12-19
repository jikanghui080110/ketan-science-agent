/* 科探 · 单文件分享版离线运行时（由 tools/build_share.py 内联进 HTML，不单独发布）。
 *
 * 作用：在浏览器内充当“静态后端”，拦截所有 /api/* 请求：
 *   - 内嵌 5 个小学科学主题蓝图（模板学习包）与示范材料；
 *   - 粘贴文字 / 上传 TXT → 按关键词匹配主题蓝图 → 套用年级与时长选项生成学习包；
 *   - 开放题批改、追问、单选反馈：与 app/grading.py 的离线规则逐条对齐的 JS 移植；
 *   - 教师修改（含自动评分点关键词）与匿名练习统计；
 *   - 数据保存在浏览器 localStorage（不可用时退化为内存，不报错）；不发起任何网络请求。
 */
(function () {
  'use strict';

  var DATA = window.__SHARE_DATA__;
  if (!DATA) return;

  // ==========================================================================
  // 通用小工具
  // ==========================================================================
  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function nowIso() {
    var d = new Date();
    var off = -d.getTimezoneOffset();
    var sign = off >= 0 ? '+' : '-';
    var abs = Math.abs(off);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' +
      pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()) +
      sign + pad2(Math.floor(abs / 60)) + ':' + pad2(abs % 60);
  }

  function newId(prefix) {
    var hex = '';
    try {
      var arr = new Uint8Array(4);
      window.crypto.getRandomValues(arr);
      hex = Array.from(arr).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
    } catch (err) {
      hex = '';
    }
    if (!hex) hex = Math.random().toString(16).slice(2, 10).padEnd(8, '0');
    return prefix + '_' + hex;
  }

  // 与 Python round() 一致的四舍六入五成双，避免与完整版结果出现细微偏差
  function pyRound(x) {
    var floor = Math.floor(x);
    var diff = x - floor;
    if (Math.abs(diff - 0.5) < 1e-9) return floor % 2 === 0 ? floor : floor + 1;
    return Math.round(x);
  }

  function round1(x) {
    return pyRound(x * 10) / 10;
  }

  // ==========================================================================
  // 本地存储
  // ==========================================================================
  var STORE_KEY = 'sciquest:share:v1';
  var storeCache = null;
  var storageBroken = false;

  var BLUEPRINT_BY_ID = {};
  (DATA.blueprints || []).forEach(function (bp) { BLUEPRINT_BY_ID[bp.id] = bp; });

  // 单文件“接入大模型效果演示”模式：所有“大模型”响应均为内置模拟，不联网、不需要真实 Key
  var LLM_DEMO = !!(DATA.llm_demo && DATA.llm_demo.enabled);
  var OFFTOPIC_RE = /游戏|攻略|娱乐|八卦|明星|综艺|小说|段子|彩票|股票|时政|成人|代写|闲聊|聊天|短视频|网红/;

  function sleep(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function maskKey(key) {
    var k = String(key || '').trim();
    if (!k) return '';
    if (k.length <= 8) return '••••';
    return k.slice(0, 3) + '••••••' + k.slice(-4);
  }

  function llmDefaults(provider) {
    return provider === 'anthropic'
      ? { provider: 'anthropic', base_url: 'https://api.anthropic.com', model: 'claude-sonnet-5-5' }
      : { provider: 'openai', base_url: 'https://api.deepseek.com/v1', model: 'deepseek-flash' };
  }

  function seedLlmState() {
    if (!LLM_DEMO) return { configured: false, provider: 'openai', base_url: '', model: '', vision_model: '', api_key_masked: '', has_key: false, updated_at: '' };
    var d = DATA.llm_demo;
    return {
      configured: true,
      provider: d.provider || 'openai',
      base_url: d.base_url || '',
      model: d.model || '',
      vision_model: d.vision_model || '',
      api_key_masked: d.api_key_masked || '',
      has_key: true,
      updated_at: '',
    };
  }

  function getLlmState(store) {
    if (!store.llm || typeof store.llm !== 'object') store.llm = seedLlmState();
    return store.llm;
  }

  function publicLlmSettings(state) {
    return {
      configured: !!state.configured,
      source: state.configured ? 'saved' : 'offline',
      provider: state.provider || 'openai',
      base_url: state.base_url || llmDefaults(state.provider).base_url,
      model: state.configured ? (state.model || '') : '',
      vision_model: state.configured ? (state.vision_model || '') : '',
      api_key_masked: state.configured ? (state.api_key_masked || '') : '',
      has_saved_key: !!state.has_key,
      saved: state.has_key
        ? {
            provider: state.provider || 'openai',
            base_url: state.base_url || '',
            model: state.model || '',
            vision_model: state.vision_model || '',
            api_key_masked: state.api_key_masked || '',
            updated_at: state.updated_at || '',
          }
        : null,
      providers: DATA.providers || [],
      presets: DATA.presets || [],
      prompts: DATA.prompts || [],
    };
  }

  function shareModeNote(bpId) {
    var bp = BLUEPRINT_BY_ID[bpId];
    var name = bp ? bp.name : '小学科学';
    return '单文件分享版 · 离线演示：系统匹配到「' + name + '」小学科学主题蓝图，使用内置的离线互动与题库生成。照片 OCR、任意主题生成与真实大模型生成请在电脑上运行完整版。';
  }

  function seedStore() {
    var packs = {};
    var order = [];
    (DATA.seed_order || []).forEach(function (item) {
      var p = deepClone(DATA.templates[item.bp]);
      p.id = item.id;
      p.material_id = 'mat_demo_' + item.bp;
      p.generated_at = item.updated_at;
      p.created_at = item.updated_at;
      p.updated_at = item.updated_at;
      p.review_status = 'pending';
      p.review_note = '';
      p.mode_note = shareModeNote(item.bp);
      packs[item.id] = p;
      order.push(item.id);
    });
    return { version: 1, packs: packs, order: order, attempts: [], progress: {}, llm: seedLlmState() };
  }

  function loadStore() {
    if (storeCache) return storeCache;
    var parsed = null;
    try {
      var raw = window.localStorage.getItem(STORE_KEY);
      if (raw) parsed = JSON.parse(raw);
    } catch (err) {
      parsed = null;
    }
    if (!parsed || typeof parsed !== 'object' || !parsed.packs || typeof parsed.packs !== 'object') {
      parsed = seedStore();
      storeCache = parsed;
      saveStore();
    } else {
      if (!Array.isArray(parsed.order)) parsed.order = Object.keys(parsed.packs);
      if (!Array.isArray(parsed.attempts)) parsed.attempts = [];
      if (!parsed.progress || typeof parsed.progress !== 'object') parsed.progress = {};
      if (!parsed.llm || typeof parsed.llm !== 'object') parsed.llm = seedLlmState();
      storeCache = parsed;
    }
    return storeCache;
  }

  function saveStore() {
    if (storageBroken || !storeCache) return;
    try {
      window.localStorage.setItem(STORE_KEY, JSON.stringify(storeCache));
    } catch (err) {
      storageBroken = true;
    }
  }

  // ==========================================================================
  // 主题匹配（与 app/demo_generator.py 的 score_topics / choose_topic 对齐）
  // ==========================================================================
  var GENERIC_UNSUPPORTED_MSG =
    '单文件分享版仅内置 5 个小学科学主题蓝图（膳食健康、生长发育与体质健康、水循环、光合作用、光的传播），这份材料的主题不在其中。' +
    '可以修改文字内容，或在“学习侧重点”里填写这 5 个主题之一后重试；其他任意主题的通用生成与大模型生成，请到电脑上运行完整版体验。';

  function squash(text) {
    return String(text || '').replace(/\s+/g, '');
  }

  function countNonOverlap(text, kw) {
    if (!kw) return 0;
    var count = 0;
    var idx = 0;
    while (true) {
      var found = text.indexOf(kw, idx);
      if (found === -1) break;
      count += 1;
      idx = found + kw.length;
    }
    return count;
  }

  function scoreTopics(text, focus) {
    var normText = squash(text);
    var normFocus = squash(focus);
    var scored = [];
    (DATA.blueprints || []).forEach(function (bp) {
      var score = 0;
      bp.keywords.forEach(function (kw) {
        var count = countNonOverlap(normText, kw);
        if (count) score += (1 + Math.min(kw.length, 6) / 3) * Math.min(count, 4);
      });
      if (normFocus) {
        var focusHit = normFocus.indexOf(bp.name) !== -1 || bp.title_keywords.some(function (kw) { return normFocus.indexOf(kw) !== -1; });
        if (focusHit) {
          score += 200;
        } else {
          bp.keywords.slice(0, 10).forEach(function (kw) { if (normFocus.indexOf(kw) !== -1) score += 3; });
        }
      }
      if (score > 0) scored.push({ bp: bp, score: Math.round(score * 100) / 100 });
    });
    scored.sort(function (a, b) { return b.score - a.score; });
    return scored;
  }

  // ==========================================================================
  // 时长配平（与 app/pack_utils.py 的 scale_flow 对齐）
  // ==========================================================================
  function scaleFlow(flow, duration) {
    var items = (flow || []).filter(function (it) { return it && typeof it === 'object' && !Array.isArray(it); })
      .map(function (it) { return Object.assign({}, it); });
    if (!items.length) return items;
    duration = Math.max(10, Math.min(60, parseInt(duration || 25, 10) || 25));
    var raw = items.map(function (it) {
      var val = Number(it.minutes === undefined ? 1 : it.minutes);
      return Number.isFinite(val) ? Math.max(1, val) : 1;
    });
    var total = raw.reduce(function (a, b) { return a + b; }, 0);
    var scaled = raw.map(function (val) { return Math.max(1, pyRound(val / total * duration)); });
    var diff = duration - scaled.reduce(function (a, b) { return a + b; }, 0);
    var guard = 0;
    var idx = scaled.length - 1;
    while (diff !== 0 && guard < 200) {
      if (diff > 0) { scaled[idx] += 1; diff -= 1; }
      else if (scaled[idx] > 1) { scaled[idx] -= 1; diff += 1; }
      idx -= 1;
      if (idx < 0) idx = scaled.length - 1;
      guard += 1;
    }
    items.forEach(function (it, i) { it.minutes = scaled[i]; });
    return items;
  }

  // ==========================================================================
  // 本地开放题批改（与 app/grading.py 的 local_grade_open / _local_feedback 对齐）
  // ==========================================================================
  var PUNCT_RE = /[\s，,。．.；;：:、！!？?（）()\[\]【】“”"'‘’《》<>—\-…·~～\/\\|]+/g;
  var NEG_PREFIX_RE = /(?:不|没|未|无|非|别|勿|莫)(?:会|能|要|是|有|可|应|需|用|该|一定|必|曾|再|算|太|完全|都|可能|算)?$/;
  var SELF_NEG_START = '不没未无非别勿莫';

  function normText(text) {
    return String(text || '').replace(PUNCT_RE, '').toLowerCase();
  }

  function hasUnnegated(norm, keyword) {
    var kw = normText(keyword);
    if (!kw || !norm) return false;
    var start = 0;
    while (true) {
      var idx = norm.indexOf(kw, start);
      if (idx === -1) return false;
      if (SELF_NEG_START.indexOf(kw[0]) !== -1) return true;
      var prefix = norm.slice(Math.max(0, idx - 5), idx);
      if (!NEG_PREFIX_RE.test(prefix)) return true;
      start = idx + 1;
    }
  }

  function groupMatch(norm, group) {
    var alts = [];
    if (typeof group === 'string') {
      alts = [group];
    } else if (Array.isArray(group)) {
      alts = group.map(function (a) { return String(a); }).filter(function (a) { return a.trim(); });
    }
    for (var i = 0; i < alts.length; i += 1) {
      if (hasUnnegated(norm, alts[i])) return alts[i];
    }
    return null;
  }

  function levelFor(score, maxScore) {
    if (maxScore <= 0) return '待加强';
    var ratio = score / maxScore;
    if (ratio >= 0.999) return '完全达成';
    if (ratio >= 0.6) return '基本达成';
    if (ratio > 0) return '部分达成';
    return '待加强';
  }

  function localGradeOpen(question, currentAnswer) {
    var norm = normText(currentAnswer);
    var rubricOut = [];
    var score = 0;
    var points = Array.isArray(question.rubric) ? question.rubric : [];
    points.forEach(function (point, idx) {
      var groups = Array.isArray(point.keywords) ? point.keywords : [];
      var required = parseInt(point.required === undefined ? (groups.length || 1) : point.required, 10);
      if (Number.isNaN(required)) required = groups.length || 1;
      required = groups.length ? Math.max(1, Math.min(groups.length, required)) : 0;
      var matchedGroups = [];
      groups.forEach(function (group) {
        var matched = groupMatch(norm, group);
        if (matched) matchedGroups.push(matched);
      });
      var hit;
      if (groups.length) {
        hit = matchedGroups.length >= required;
      } else {
        var fallback = (String(point.point || '').match(/[一-鿿]{2,}/g) || []).slice(0, 3);
        hit = fallback.length ? fallback.some(function (w) { return hasUnnegated(norm, w); }) : false;
      }
      if (hit) score += 1;
      rubricOut.push({
        id: point.id || ('r' + (idx + 1)),
        point: point.point || '',
        hit: hit,
        evidence: hit ? matchedGroups.slice(0, 4).join('、') : '',
        comment: hit ? '答到了这个评分点。' : '还没有答到。',
        hint: point.hint || '',
      });
    });
    var misconceptions = [];
    (question.misconceptions || []).forEach(function (mis) {
      var kws = Array.isArray(mis && mis.keywords) ? mis.keywords : [];
      var triggered = kws.filter(function (kw) { return hasUnnegated(norm, kw); });
      if (triggered.length) misconceptions.push({ feedback: mis.feedback || '', triggered_by: triggered[0] });
    });
    return { rubric: rubricOut, score: score, max_score: rubricOut.length, misconceptions: misconceptions };
  }

  function cleanPunct(text) {
    return String(text === undefined || text === null ? '' : text).replace(/[。；;. ]+$/g, '');
  }

  function localFeedback(question, ctx) {
    var baseResult = ctx.baseResult;
    var currentResult = ctx.currentResult;
    var isFollowup = ctx.isFollowup;
    var turn = ctx.turn;
    var rubric = currentResult.rubric;
    var hitItems = rubric.filter(function (r) { return r.hit; });
    var missingItems = rubric.filter(function (r) { return !r.hit; });
    var baseHits = {};
    baseResult.rubric.forEach(function (r) { if (r.hit) baseHits[r.id] = true; });
    var newlyHit = isFollowup ? hitItems.filter(function (r) { return !baseHits[r.id]; }) : [];
    var score = currentResult.score;
    var maxScore = currentResult.max_score;

    function quotePoints(items) {
      return items.map(function (r) { return '「' + cleanPunct(r.point) + '」'; }).join('；');
    }

    var strengthsParts = [];
    if (isFollowup && newlyHit.length) {
      strengthsParts.push('这次补充得很到位，新答到了：' + quotePoints(newlyHit) + '。');
    } else if (isFollowup && !newlyHit.length) {
      strengthsParts.push('你在继续思考并补充回答，这很好。');
    } else {
      strengthsParts.push('你已经动笔表达了自己的想法，这是很好的开始。');
    }
    if (hitItems.length) {
      strengthsParts.push('答到的评分点：' + quotePoints(hitItems) + '。');
    }

    var gapsParts = [];
    if (missingItems.length) {
      gapsParts.push('还没答到：' + quotePoints(missingItems) + '。');
    }
    var misFeedback = (currentResult.misconceptions || []).map(function (m) { return m.feedback; }).filter(Boolean);
    var hints = (question.hints || []).map(function (h) { return String(h); }).filter(function (h) { return h.trim(); });

    var feedback;
    var followUp = '';
    if (!missingItems.length && maxScore > 0) {
      feedback = strengthsParts.join(' ') + ' 关键点都齐了，而且表述清楚。';
      if (misFeedback.length) feedback += ' 另外提醒：' + misFeedback.join(' ');
      followUp = question.follow_up_correct || '你已经把关键点说清楚了。再追问一步：你能用材料中的证据或一个生活中的例子，再说明一次吗？';
    } else if (hitItems.length) {
      feedback = strengthsParts.join(' ') + ' ' + gapsParts.join(' ');
      if (misFeedback.length) feedback += ' 需要特别留意：' + misFeedback.join(' ');
      followUp = '';
    } else {
      feedback = '你的回答还没有点到评分点。不要着急，我们一步一步来。';
      if (gapsParts.length) feedback += ' ' + gapsParts.join(' ');
      if (misFeedback.length) feedback += ' 你的回答里有一个需要澄清的地方：' + misFeedback.join(' ');
      followUp = '';
    }

    if (missingItems.length) {
      var firstMissing = missingItems[0];
      var pointHint = firstMissing.hint || '';
      if (isFollowup && !newlyHit.length) {
        var hintIdx = hints.length ? Math.min(Math.max(turn - 1, 0), hints.length - 1) : -1;
        var chosenHint = hintIdx >= 0 ? hints[hintIdx] : pointHint;
        followUp = '这次还没有补到「' + cleanPunct(firstMissing.point) + '」。换个角度想一想：' + (chosenHint || '回到材料里找一找与题目有关的句子。');
      } else if (hitItems.length) {
        var fallbackHint = hints.length ? hints[Math.min(Math.max(turn, 0), hints.length - 1)] : '';
        followUp = ('还差「' + cleanPunct(firstMissing.point) + '」没有说到。' + (pointHint || fallbackHint) + ' 把你的想法再补充一句吧。').trim();
      } else {
        var firstHint = hints.length ? hints[0] : pointHint;
        if (firstHint) {
          followUp = /^(先|别|试着|回到|想一想)/.test(firstHint) ? firstHint : '先想一个小问题：' + firstHint;
        } else {
          followUp = '先别急着写完整答案：回到材料中，找出与题目关键词有关的那句话，再试着用“因为……所以……”说一说。';
        }
      }
    }

    return {
      score: score,
      max_score: maxScore,
      level: levelFor(score, maxScore),
      rubric: rubric,
      strengths: strengthsParts.join(' '),
      gaps: gapsParts.join(' '),
      feedback: String(feedback || '').trim(),
      follow_up: String(followUp || '').trim(),
      misconceptions: (currentResult.misconceptions || []).filter(function (m) { return m.feedback; }).map(function (m) { return { feedback: m.feedback }; }),
      newly_hit: newlyHit.map(function (r) { return { id: r.id, point: r.point }; }),
    };
  }

  function gradeOpen(pack, question, opts) {
    var history = Array.isArray(opts.history) ? opts.history : [];
    var isFollowup = Boolean(opts.reply && String(opts.reply).trim());
    var baseAnswer = String(opts.answer === undefined || opts.answer === null ? '' : opts.answer).trim();
    var currentReply = String(opts.reply === undefined || opts.reply === null ? '' : opts.reply).trim();

    var priorStudentReplies = [];
    history.forEach(function (item) {
      if (item && typeof item === 'object' && item.role === 'student') {
        var content = String(item.content === undefined || item.content === null ? '' : item.content).trim();
        if (content) priorStudentReplies.push(content);
      }
    });
    var turn = priorStudentReplies.length + (isFollowup ? 1 : 0);

    var currentAnswer;
    if (isFollowup) {
      currentAnswer = [baseAnswer].concat(priorStudentReplies, [currentReply]).filter(Boolean).join('\n');
    } else {
      currentAnswer = baseAnswer;
    }
    var baseResult = localGradeOpen(question, baseAnswer);
    var currentResult = localGradeOpen(question, currentAnswer);
    var localOut = localFeedback(question, {
      baseResult: baseResult,
      currentResult: currentResult,
      isFollowup: isFollowup,
      turn: turn,
    });
    return Object.assign({ graded_by: 'local', type: 'open', is_followup: isFollowup, can_retry: true }, localOut);
  }

  function gradeSingleChoice(pack, question, selectedIndex) {
    var options = Array.isArray(question.options) ? question.options : [];
    if (typeof selectedIndex !== 'number' || !Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex >= options.length) {
      var err = new Error('请选择一个选项后再提交。');
      err.status = 400;
      throw err;
    }
    var answerIndex = Number.isInteger(question.answer) ? question.answer : parseInt(question.answer || 0, 10) || 0;
    var correct = selectedIndex === answerIndex;
    function letterOf(i) { return String.fromCharCode(65 + i); }
    var chosenText = options.length ? String(options[selectedIndex]) : '';
    var explanation = question.explanation || '';
    var matchedError = '';
    (question.common_errors || []).forEach(function (item) {
      if (matchedError) return;
      var errText = String((item && item.error) || '');
      if (errText && (errText === chosenText || chosenText.indexOf(errText) !== -1 || (chosenText.length > 3 && errText.indexOf(chosenText) !== -1))) {
        matchedError = String(item.feedback || '');
      }
    });
    var feedback;
    var followUp;
    var level;
    var point = '选出正确选项 ' + letterOf(answerIndex);
    if (correct) {
      feedback = '回答正确！' + explanation;
      followUp = '追问一步：你能不只看选项，用一句话说出选择它的依据吗？';
      level = '完全正确';
    } else {
      var hint = matchedError || '这个选项还不对。回到材料中找一找关键数据或关键词，再重新读一遍题目。';
      feedback = '再想一想。' + hint;
      followUp = '你可以先回到材料中找出关键句，或者说说你是怎么想的，再重新选择一次。';
      level = '再想一想';
    }
    return {
      graded_by: 'local',
      type: 'single_choice',
      correct: correct,
      selected_index: selectedIndex,
      correct_index: answerIndex,
      selected_letter: letterOf(selectedIndex),
      correct_letter: letterOf(answerIndex),
      score: correct ? 1 : 0,
      max_score: 1,
      level: level,
      rubric: [{
        id: 'choice',
        point: point,
        hit: correct,
        evidence: correct ? ('选择了 ' + letterOf(selectedIndex)) : ('选择了 ' + letterOf(selectedIndex) + '，正确答案是 ' + letterOf(answerIndex)),
        comment: correct ? '选择正确。' : '再读一读材料和解析，重新选择。',
      }],
      strengths: correct ? '你选出了正确选项。' : '你完成了这次选择，接下来我们一起找原因。',
      gaps: correct ? '' : point + '。',
      feedback: feedback,
      follow_up: followUp,
      misconceptions: [],
      newly_hit: [],
      is_followup: false,
      can_retry: !correct,
      explanation: explanation,
    };
  }

  // ==========================================================================
  // 教师修改后的结构归一化（与 app/pack_utils.py 的 normalize_rubric / normalize_question 对齐）
  // ==========================================================================
  var LEVELS = ['基础', '进阶', '挑战'];
  var STOP_TOKENS = {};
  ['我们', '可以', '能够', '通过', '进行', '以及', '或者', '一个', '一些', '这种', '这个', '那个',
    '因为', '所以', '如果', '那么', '就是', '不是', '还是', '为了', '对于', '关于', '主要', '重要',
    '说明', '知道', '认识', '理解', '说出', '举例', '描述', '解释', '比较', '分析', '学会'].forEach(function (t) { STOP_TOKENS[t] = true; });

  function autoKeywordGroups(point) {
    if (!point) return [];
    var chunks = String(point).match(/[一-鿿A-Za-z0-9%]{2,}/g) || [];
    var groups = [];
    var seen = {};
    for (var i = 0; i < chunks.length; i += 1) {
      var chunk = chunks[i];
      if (STOP_TOKENS[chunk] || seen[chunk]) continue;
      if (chunk.length > 6) {
        var pieces = chunk.match(/[一-鿿]{2,4}/g) || [];
        pieces.forEach(function (piece) {
          if (!STOP_TOKENS[piece] && !seen[piece]) {
            groups.push([piece]);
            seen[piece] = true;
          }
        });
      } else {
        groups.push([chunk]);
        seen[chunk] = true;
      }
      if (groups.length >= 4) break;
    }
    return groups;
  }

  function normalizeRubric(rawPoints, fallbackText) {
    fallbackText = fallbackText || '';
    var points = [];
    var raws = rawPoints;
    if (raws && typeof raws === 'object' && !Array.isArray(raws)) raws = [raws];
    if (!Array.isArray(raws)) raws = [];
    if (!raws.length && fallbackText) raws = [{ point: fallbackText }];
    raws.forEach(function (raw0, idx) {
      var raw = raw0;
      if (typeof raw === 'string') raw = { point: raw };
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      var text = String(raw.point || raw.text || raw.desc || '').trim();
      if (!text) return;
      var groupsRaw = raw.keywords || raw.keyword_groups || [];
      var defaultRequired = 1;
      var groups = [];
      if (Array.isArray(groupsRaw)) {
        var allStrings = groupsRaw.length > 0 && groupsRaw.every(function (g) { return typeof g === 'string'; });
        if (allStrings) {
          groups = groupsRaw.filter(function (g) { return g.trim(); }).map(function (g) { return [g.trim()]; });
          defaultRequired = Math.max(1, groups.length);
        } else {
          groupsRaw.forEach(function (group) {
            var alts = [];
            if (typeof group === 'string') alts = group.split(/[|｜/]/).map(function (a) { return a.trim(); }).filter(Boolean);
            else if (Array.isArray(group)) alts = group.map(function (a) { return String(a).trim(); }).filter(Boolean);
            if (alts.length) groups.push(alts);
          });
          defaultRequired = Math.max(1, groups.length);
        }
      }
      if (!groups.length) {
        groups = autoKeywordGroups(text);
        defaultRequired = groups.length ? 1 : 0;
      }
      var required = raw.required === undefined || raw.required === null ? defaultRequired : parseInt(raw.required, 10);
      if (Number.isNaN(required)) required = defaultRequired;
      required = groups.length ? Math.max(1, Math.min(groups.length, required)) : 0;
      points.push({
        id: String(raw.id || ('r' + (idx + 1))),
        point: text,
        keywords: groups,
        required: required,
        hint: String(raw.hint || '').trim(),
      });
    });
    var seenIds = {};
    points.forEach(function (p, idx) {
      if (seenIds[p.id]) p.id = 'r' + (idx + 1);
      seenIds[p.id] = true;
    });
    return points;
  }

  function normalizeQuestion(raw, idx, usedIds) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    var q = deepClone(raw);
    var qid = String(q.id || ('q' + (idx + 1)));
    var base = qid;
    var counter = 2;
    while (usedIds[qid]) { qid = base + '_' + counter; counter += 1; }
    usedIds[qid] = true;
    q.id = qid;

    var options = Array.isArray(q.options) ? q.options : [];
    if (!options.length && q.type === 'single_choice') q.type = 'open';
    if (!q.type) q.type = options.length ? 'single_choice' : 'open';
    if (q.type !== 'single_choice' && q.type !== 'open') q.type = options.length ? 'single_choice' : 'open';

    q.stem = String(q.stem || q.question || '').trim();
    if (!q.stem) return null;
    q.level = String(q.level || '基础');
    if (LEVELS.indexOf(q.level) === -1) q.level = '基础';
    q.kind = String(q.kind || '解释');
    q.explanation = String(q.explanation || '').trim();
    q.source_ref = String(q.source_ref || '').trim();

    var errors = q.common_errors || [];
    var normErrors = [];
    if (Array.isArray(errors)) {
      errors.forEach(function (err) {
        if (typeof err === 'string' && err.trim()) normErrors.push({ error: err.trim(), feedback: err.trim() });
        else if (err && typeof err === 'object' && (err.error || err.feedback)) {
          normErrors.push({
            error: String(err.error || err.feedback || '').trim(),
            feedback: String(err.feedback || err.error || '').trim(),
          });
        }
      });
    }
    q.common_errors = normErrors;

    if (q.type === 'single_choice') {
      q.options = options.map(function (o) { return String(o); });
      var answer = q.answer === undefined || q.answer === null ? 0 : q.answer;
      if (typeof answer === 'string') {
        var up = answer.trim().toUpperCase();
        if (up.length === 1 && up >= 'A' && up <= 'F') answer = up.charCodeAt(0) - 65;
        else { var n = parseInt(up, 10); answer = Number.isNaN(n) ? 0 : n; }
      } else {
        var num = Number(answer);
        answer = Number.isInteger(num) ? num : 0;
      }
      if (q.options.length) answer = answer >= 0 && answer < q.options.length ? answer : 0;
      else answer = 0;
      q.answer = answer;
      if (q.reference_answer === undefined) q.reference_answer = q.options.length ? q.options[answer] : '';
      q.rubric = normalizeRubric(q.rubric || []);
    } else {
      delete q.options;
      q.answer = null;
      q.reference_answer = String(q.reference_answer || q.answer_text || '').trim();
      q.rubric = normalizeRubric(q.rubric || [], q.reference_answer);
      q.hints = Array.isArray(q.hints) ? q.hints.map(function (h) { return String(h); }).filter(function (h) { return h.trim(); }) : [];
      if (q.follow_up_correct === undefined) q.follow_up_correct = '';
      if (q.follow_up_hint === undefined) q.follow_up_hint = '';
      var misconceptions = Array.isArray(q.misconceptions) ? q.misconceptions : [];
      var normMis = [];
      misconceptions.forEach(function (mis) {
        if (mis && typeof mis === 'object') {
          var kws = mis.keywords || [];
          if (typeof kws === 'string') kws = [kws];
          if (!Array.isArray(kws)) kws = [];
          kws = kws.map(function (k) { return String(k).trim(); }).filter(Boolean);
          var fb = String(mis.feedback || mis.error || '').trim();
          if (kws.length && fb) normMis.push({ keywords: kws, feedback: fb });
        }
      });
      q.misconceptions = normMis;
    }
    return q;
  }

  function normalizePack(merged, original) {
    var data = deepClone(merged);
    data.id = original.id;
    if (original.material_id) data.material_id = original.material_id;
    if (!data.material_id) data.material_id = null;
    data.title = String(data.title || '小学科学互动学习包').trim();
    data.subtitle = String(data.subtitle || '小学科学 · 互动探究学习包').trim();
    data.subject = String(data.subject || '小学科学');
    var dur = parseInt(data.duration, 10);
    data.duration = Math.max(10, Math.min(60, Number.isFinite(dur) ? dur : 25));
    data.icon = String(data.icon || '🔬');
    data.topic = String(data.topic || '小学科学');
    data.overview = String(data.overview || '').trim();

    var objectives = [];
    (data.objectives || []).forEach(function (obj) {
      if (typeof obj === 'string' && obj.trim()) objectives.push({ text: obj.trim(), tag: '' });
      else if (obj && typeof obj === 'object' && (obj.text || obj.content)) {
        objectives.push({ text: String(obj.text || obj.content).trim(), tag: String(obj.tag || '') });
      }
    });
    data.objectives = objectives;

    var flow = Array.isArray(data.lesson_flow) ? data.lesson_flow : [];
    var cleanFlow = [];
    flow.forEach(function (item, idx) {
      if (!item || typeof item !== 'object') return;
      cleanFlow.push({
        step: idx + 1,
        title: String(item.title || ('环节 ' + (idx + 1))),
        minutes: item.minutes === undefined ? 1 : item.minutes,
        summary: String(item.summary || ''),
        section: String(item.section || ''),
      });
    });
    data.lesson_flow = scaleFlow(cleanFlow, data.duration);

    data.cases = (data.cases || []).filter(function (c) { return c && typeof c === 'object'; }).map(function (c) { return deepClone(c); });
    var rawQuestions = Array.isArray(data.questions) ? data.questions : [];
    var usedIds = {};
    var normQuestions = [];
    rawQuestions.forEach(function (raw, idx) {
      var q = normalizeQuestion(raw, idx, usedIds);
      if (q) normQuestions.push(q);
    });
    data.questions = normQuestions;

    var summary = data.summary && typeof data.summary === 'object' ? data.summary : {};
    data.summary = {
      takeaways: Array.isArray(summary.takeaways) ? summary.takeaways.map(String).filter(function (t) { return t.trim(); }) : [],
      homework: String(summary.homework || '').trim(),
      challenge: String(summary.challenge || '').trim(),
    };
    var notes = data.teacher_notes && typeof data.teacher_notes === 'object' ? data.teacher_notes : {};
    data.teacher_notes = {
      tips: Array.isArray(notes.tips) ? notes.tips.map(String).filter(function (t) { return t.trim(); }) : [],
      differentiation: String(notes.differentiation || '').trim(),
      materials: Array.isArray(notes.materials) ? notes.materials.map(String).filter(function (t) { return t.trim(); }) : [],
      safety: String(notes.safety || '').trim(),
      answer_key: Array.isArray(notes.answer_key) ? notes.answer_key : [],
    };
    data.generated_by = 'demo';
    return data;
  }

  // ==========================================================================
  // TXT / MD 文本导入（浏览器内解析；照片 / PDF / Word 需完整版）
  // ==========================================================================
  function guessPlainTitle(text, fallback) {
    var lines = String(text || '').split('\n').map(function (l) { return l.trim().replace(/^[#*\s]+/, ''); }).filter(Boolean);
    for (var i = 0; i < Math.min(lines.length, 5); i += 1) {
      var line = lines[i];
      if (line.length >= 2 && line.length <= 30 && !/[|｜]/.test(line) && !/[？?]$/.test(line) &&
        ['聚焦', '探索', '资料', '研讨', '拓展', '记录单', '实验提示'].indexOf(line) === -1) {
        return line;
      }
    }
    return fallback || '页面';
  }

  function splitTextToPages(text) {
    var normalized = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    if (!normalized) return [];
    var parts = normalized.split(/\n\s*(?:-{3,}|={3,}|【第\s*\d+\s*页】|第\s*\d+\s*页\s*[-—]?)\s*\n?/)
      .map(function (p) { return p.trim(); }).filter(Boolean);
    if (parts.length <= 1 && normalized.length > 1500) {
      var paragraphs = normalized.split(/\n\s*\n|\n(?=[#第])/).map(function (p) { return p.trim(); }).filter(Boolean);
      if (paragraphs.length <= 1) paragraphs = normalized.split('\n').map(function (p) { return p.trim(); }).filter(Boolean);
      var chunks = [];
      var buf = '';
      paragraphs.forEach(function (para) {
        if (buf && buf.length + para.length > 1400) {
          chunks.push(buf.trim());
          buf = para;
        } else {
          buf = buf ? (buf + '\n' + para) : para;
        }
      });
      if (buf) chunks.push(buf.trim());
      parts = chunks.length ? chunks : [normalized];
    }
    return parts.length ? parts : [normalized];
  }

  function extractPlainText(filename, text) {
    var titleHint = filename.replace(/\.(txt|md|markdown)$/i, '');
    var parts = splitTextToPages(text);
    var pages = parts.map(function (part, idx) {
      var pageNo = idx + 1;
      var title = idx === 0 ? guessPlainTitle(part, titleHint) : ((titleHint || '续页') + '（' + pageNo + '）');
      return {
        id: newId('page'),
        page_no: pageNo,
        label: '第 ' + pageNo + ' 页',
        title: title,
        text: part,
        sections: [],
        confidence: 1,
        low_confidence_lines: [],
        warnings: [],
        image_url: null,
      };
    });
    var warnings = pages.length
      ? ['单文件分享版：文本文件' + (pages.length > 1 ? '按分页符/段落分成 ' + pages.length + ' 页' : '导入为 1 页') + '，未做栏目自动切分；识别结果可直接修改。']
      : ['文本文件是空的。'];
    return { filename: filename, source_type: 'text', pages: pages, warnings: warnings };
  }

  // ==========================================================================
  // 路由：把 /api/* 映射到上述本地实现
  // ==========================================================================
  function jsonResponse(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
    });
  }

  function errorResponse(status, detail) {
    return jsonResponse({ detail: detail }, status);
  }

  function parseJsonBody(init) {
    try {
      var raw = init && init.body;
      if (typeof raw !== 'string') return {};
      var data = JSON.parse(raw);
      return data && typeof data === 'object' ? data : {};
    } catch (err) {
      return {};
    }
  }

  var materials = {};

  function summarizePack(p) {
    return {
      id: p.id,
      title: p.title || '未命名学习包',
      subtitle: p.subtitle || '',
      grade: p.grade || '',
      duration: p.duration || 25,
      icon: p.icon || '🔬',
      topic: p.topic || '',
      generated_by: p.generated_by || 'demo',
      updated_at: p.updated_at || '',
      review_status: p.review_status || 'pending',
      question_count: (p.questions || []).length,
      activity_count: (p.activities || []).length,
    };
  }

  function logAttempt(store, packId, questionId, answer, result) {
    store.attempts.push({
      pack_id: packId,
      question_id: questionId,
      answer: String(answer).slice(0, 2000),
      result: deepClone(result),
      created_at: nowIso(),
    });
  }

  async function handleApi(method, rawUrl, init) {
    init = init || {};
    var parts = rawUrl.split('?');
    var path = parts[0];
    var query = new URLSearchParams(parts[1] || '');
    var match;

    // ---------- 健康检查与示范材料 ----------
    if (method === 'GET' && path === '/api/health') {
      var hLlm = LLM_DEMO ? getLlmState(loadStore()) : { configured: false, provider: 'openai', base_url: '', model: '' };
      return jsonResponse({
        ok: true,
        version: LLM_DEMO ? 'share-llm-demo' : 'share-1.0',
        share_mode: true,
        llm_demo: LLM_DEMO,
        llm: {
          configured: !!hLlm.configured,
          source: hLlm.configured ? 'saved' : 'offline',
          provider: hLlm.provider || 'openai',
          model: hLlm.configured ? (hLlm.model || '') : '',
          base_url: hLlm.base_url || llmDefaults(hLlm.provider).base_url,
        },
        ocr: { available: false },
      });
    }
    if (method === 'GET' && path === '/api/samples') {
      return jsonResponse({ samples: DATA.sample_summaries });
    }
    match = path.match(/^\/api\/samples\/([^/]+)$/);
    if (method === 'GET' && match) {
      var sample = DATA.samples[decodeURIComponent(match[1])];
      if (!sample) return errorResponse(404, '没有找到这个示范材料。');
      return jsonResponse(sample);
    }

    // ---------- 文件提取：分享版只支持 TXT / MD ----------
    if (method === 'POST' && path === '/api/extract/file') {
      var filename = String(query.get('filename') || '未命名文件').trim() || '未命名文件';
      var extMatch = filename.match(/\.[^.]+$/);
      var ext = extMatch ? extMatch[0].toLowerCase() : '';
      if (['.txt', '.md', '.markdown'].indexOf(ext) === -1) {
        return errorResponse(
          400,
          '单文件分享版无法识别 ' + (ext || '该类型') + ' 文件：照片 OCR、PDF、Word 解析需要在本机运行完整版，或直接点“直接粘贴文字”。'
        );
      }
      var text = '';
      try {
        var body = init.body;
        if (body && typeof body.text === 'function') text = await body.text();
        else if (typeof body === 'string') text = body;
      } catch (err) {
        text = '';
      }
      text = String(text || '').replace(/^\uFEFF/, '');
      if (!text.trim()) return errorResponse(400, '文件里没有可用的文字内容。');
      return jsonResponse(extractPlainText(filename, text));
    }

    // ---------- 接入大模型（单文件效果演示：仅模拟，不联网） ----------
    if (LLM_DEMO && path === '/api/llm/settings' && (method === 'GET' || method === 'PUT' || method === 'DELETE')) {
      var llmStore = loadStore();
      var llmState = getLlmState(llmStore);
      if (method === 'GET') return jsonResponse(publicLlmSettings(llmState));
      if (method === 'PUT') {
        var llmIn = parseJsonBody(init);
        var nextProvider = String(llmIn.provider || llmState.provider || 'openai').toLowerCase() === 'anthropic' ? 'anthropic' : 'openai';
        var nextKey = String(llmIn.api_key || '').trim();
        if (!nextKey && !llmState.has_key) return errorResponse(400, '请填写大模型 API Key。');
        var llmDefs = llmDefaults(nextProvider);
        var sameProvider = (llmState.provider || 'openai') === nextProvider;
        var nextBase = String(llmIn.base_url || '').trim() || (sameProvider && llmState.base_url) || llmDefs.base_url;
        var nextModel = String(llmIn.model || '').trim() || (sameProvider && llmState.model) || llmDefs.model;
        var nextVision = llmIn.vision_model === undefined
          ? (sameProvider ? (llmState.vision_model || '') : '')
          : String(llmIn.vision_model || '').trim();
        llmStore.llm = {
          configured: true,
          provider: nextProvider,
          base_url: nextBase.replace(/\/+$/, ''),
          model: nextModel,
          vision_model: nextVision,
          api_key_masked: nextKey ? maskKey(nextKey) : (llmState.api_key_masked || ''),
          has_key: true,
          updated_at: nowIso(),
        };
        saveStore();
        return jsonResponse(publicLlmSettings(llmStore.llm));
      }
      llmStore.llm = {
        configured: false,
        provider: llmState.provider || 'openai',
        base_url: llmState.base_url || '',
        model: '',
        vision_model: '',
        api_key_masked: '',
        has_key: false,
        updated_at: nowIso(),
      };
      saveStore();
      return jsonResponse(publicLlmSettings(llmStore.llm));
    }

    if (LLM_DEMO && method === 'POST' && path === '/api/llm/test') {
      var testIn = parseJsonBody(init);
      var testState = getLlmState(loadStore());
      var testProvider = String(testIn.provider || testState.provider || 'openai').toLowerCase() === 'anthropic' ? 'anthropic' : 'openai';
      var testKey = String(testIn.api_key || '').trim() || (testState.has_key ? '__saved__' : '');
      if (!testKey) return errorResponse(400, '请先填写 API Key，再测试连接。');
      var testDefs = llmDefaults(testProvider);
      var sameTest = (testState.provider || 'openai') === testProvider;
      var testModel = String(testIn.model || '').trim() || (sameTest && testState.model) || testDefs.model;
      await sleep(520);
      return jsonResponse({ ok: true, latency_ms: 528, reply: '连接成功', model: testModel, provider: testProvider, demo: true });
    }

    // ---------- 材料 ----------
    if (method === 'POST' && path === '/api/materials') {
      var matIn = parseJsonBody(init);
      var matPages = (Array.isArray(matIn.pages) ? matIn.pages : []).filter(function (p) {
        return p && typeof p.text === 'string' && p.text.trim();
      });
      if (!matPages.length) {
        return errorResponse(400, '材料里没有可用的文字内容。请至少保留一页有文字的页面，或先手动输入/粘贴内容。');
      }
      var title = String(matIn.title || '未命名材料').trim().slice(0, 120) || '未命名材料';
      var material = {
        id: newId('mat'),
        title: title,
        source_type: matIn.source_type || 'text',
        pages: matPages,
        warnings: Array.isArray(matIn.warnings) ? matIn.warnings : [],
        created_at: nowIso(),
      };
      materials[material.id] = material;
      return jsonResponse(material);
    }

    // ---------- 生成学习包 ----------
    if (method === 'POST' && path === '/api/packs/generate') {
      var genIn = parseJsonBody(init);
      var mat = materials[genIn.material_id];
      if (!mat) return errorResponse(404, '找不到这份学习材料，请重新上传或选择示范材料。');
      if (!mat.pages.some(function (p) { return String(p.text || '').trim(); })) {
        return errorResponse(400, '所选材料没有可用的文字内容。');
      }
      var options = genIn.options && typeof genIn.options === 'object' ? genIn.options : {};
      var focus = String(options.focus || '').trim();
      var fullText = mat.pages.map(function (p) { return String(p.text || ''); }).join('\n');
      var scored = scoreTopics(fullText, focus);
      var demoLlm = LLM_DEMO ? getLlmState(loadStore()) : null;
      var usingLlm = !!(demoLlm && demoLlm.configured);
      if (!scored.length || scored[0].score < 3) {
        if (usingLlm) {
          if (OFFTOPIC_RE.test(fullText) || OFFTOPIC_RE.test(String(mat.title || ''))) {
            return errorResponse(502, '大模型生成失败：这份材料不属于小学科学课堂内容（模拟判定：内容与小学科学课程无关）。本工具只用于小学科学课程的学习，请换成小学科学教材或相关文字。');
          }
          return errorResponse(502, '大模型生成失败：单文件效果演示版只内置 5 个示范主题（膳食健康、生长发育、水循环、光合作用、光的传播）的模拟生成结果。其他小学科学主题请在电脑完整版接入真实模型后生成。');
        }
        return errorResponse(400, GENERIC_UNSUPPORTED_MSG);
      }
      if (usingLlm) await sleep(3200);
      var top = scored[0];
      var bp = top.bp;
      var template = DATA.templates[bp.id];
      if (!template) return errorResponse(500, '分享版缺少该主题的内置模板。');
      var pack = deepClone(template);
      var stamp = nowIso();
      pack.id = newId('pack');
      pack.material_id = mat.id;
      pack.generated_at = stamp;
      pack.created_at = stamp;
      pack.updated_at = stamp;
      var gradeOpt = String(options.grade || '自动');
      if (gradeOpt && gradeOpt !== '自动') pack.grade = gradeOpt;
      var duration = parseInt(options.duration, 10);
      if (!Number.isFinite(duration)) duration = parseInt(pack.duration || 25, 10) || 25;
      duration = Math.max(10, Math.min(60, duration));
      pack.duration = duration;
      pack.lesson_flow = scaleFlow(pack.lesson_flow, duration);
      var topScore = top.score;
      var detectThreshold = Math.max(6.0, topScore * 0.35);
      var detected = scored.filter(function (it) { return it.score >= detectThreshold && it.score >= 3; })
        .map(function (it) { return it.bp.name; });
      pack.detected_topics = detected.slice(0, 5);
      pack.source = {
        title: mat.title || '未命名材料',
        source_type: mat.source_type || 'text',
        page_count: mat.pages.length,
        pages: mat.pages.map(function (p, idx) {
          return {
            label: p.label || ('第 ' + (p.page_no || idx + 1) + ' 页'),
            title: p.title || '',
            page_no: p.page_no === undefined ? null : p.page_no,
          };
        }),
        excerpt: fullText.replace(/\s+/g, ' ').slice(0, 220),
      };
      pack.demo_blueprint = bp.id;
      if (usingLlm) {
        pack.generated_by = 'llm';
        pack.llm_model = demoLlm.model;
        pack.demo_label = '大模型生成（效果演示 · 模拟）· ' + bp.name;
        pack.mode_note = '由大模型（模拟效果 · ' + demoLlm.model + '）依据所选材料生成。请教师审核后使用；AI 生成内容可能存在疏漏。本文件为单文件效果演示：响应为内置模拟，未连接真实模型。';
      } else {
        pack.demo_label = '离线演示生成器 · ' + bp.name + '主题蓝图';
        pack.mode_note = shareModeNote(bp.id);
      }
      if (detected.length > 1) {
        pack.topic_note = '所选材料涉及多个主题（' + detected.slice(0, 3).join('、') + '），本学习包聚焦「' + bp.name +
          '」。如果想生成其他主题，可以缩小选页范围，或在“学习侧重点”里填写主题。';
      } else {
        delete pack.topic_note;
      }
      if (!usingLlm) pack.generated_by = 'demo';
      pack.review_status = 'pending';
      pack.review_note = '';
      delete pack.reviewed_at;
      var genStore = loadStore();
      genStore.packs[pack.id] = pack;
      if (genStore.order.indexOf(pack.id) === -1) genStore.order.push(pack.id);
      saveStore();
      return jsonResponse(pack);
    }

    // ---------- 学习包列表 / 详情 / 修改 / 删除 ----------
    if (method === 'GET' && path === '/api/packs') {
      var listStore = loadStore();
      var packs = Object.keys(listStore.packs).map(function (id) { return listStore.packs[id]; })
        .sort(function (a, b) {
          var ta = new Date(a.updated_at || a.created_at || 0).getTime() || 0;
          var tb = new Date(b.updated_at || b.created_at || 0).getTime() || 0;
          return tb - ta;
        })
        .slice(0, 30)
        .map(summarizePack);
      return jsonResponse({ packs: packs });
    }

    match = path.match(/^\/api\/packs\/([^/]+)$/);
    if (match) {
      var pid = decodeURIComponent(match[1]);
      var packStore = loadStore();
      var existing = packStore.packs[pid];
      if (method === 'GET') {
        if (!existing) return errorResponse(404, '学习包不存在或已被删除。');
        return jsonResponse(existing);
      }
      if (method === 'PATCH') {
        if (!existing) return errorResponse(404, '学习包不存在或已被删除。');
        var patch = parseJsonBody(init);
        var updates = {};
        Object.keys(patch).forEach(function (k) {
          if (patch[k] !== null && patch[k] !== undefined) updates[k] = patch[k];
        });
        if (Object.prototype.hasOwnProperty.call(updates, 'review_status') &&
          ['pending', 'approved', 'needs_revision'].indexOf(updates.review_status) === -1) {
          return errorResponse(400, '审核状态不合法。');
        }
        var merged = Object.assign({}, deepClone(existing), updates);
        var normalized = normalizePack(merged, existing);
        normalized.created_at = existing.created_at || normalized.created_at;
        normalized.review_status = merged.review_status || existing.review_status || 'pending';
        normalized.review_note = String(merged.review_note || '');
        if (merged.review_status === 'approved') normalized.reviewed_at = nowIso();
        normalized.updated_at = nowIso();
        packStore.packs[pid] = normalized;
        saveStore();
        return jsonResponse(normalized);
      }
      if (method === 'DELETE') {
        if (!existing) return errorResponse(404, '学习包不存在或已被删除。');
        delete packStore.packs[pid];
        packStore.order = packStore.order.filter(function (x) { return x !== pid; });
        packStore.attempts = packStore.attempts.filter(function (a) { return a.pack_id !== pid; });
        if (packStore.progress) delete packStore.progress[pid];
        saveStore();
        return jsonResponse({ ok: true });
      }
    }

    // ---------- 学习进度（分享版存在浏览器 localStorage） ----------
    match = path.match(/^\/api\/packs\/([^/]+)\/progress$/);
    if (match && (method === 'GET' || method === 'PUT')) {
      var prpid = decodeURIComponent(match[1]);
      var prStore = loadStore();
      if (!prStore.packs[prpid]) return errorResponse(404, '学习包不存在或已被删除。');
      if (!prStore.progress || typeof prStore.progress !== 'object') prStore.progress = {};
      if (method === 'GET') {
        var prExisting = prStore.progress[prpid];
        return jsonResponse({
          pack_id: prpid,
          progress: {
            activities: prExisting && prExisting.activities && typeof prExisting.activities === 'object' ? prExisting.activities : {},
            questions: prExisting && prExisting.questions && typeof prExisting.questions === 'object' ? prExisting.questions : {},
          },
        });
      }
      var prIn = parseJsonBody(init);
      prStore.progress[prpid] = {
        activities: prIn.activities && typeof prIn.activities === 'object' ? prIn.activities : {},
        questions: prIn.questions && typeof prIn.questions === 'object' ? prIn.questions : {},
      };
      saveStore();
      return jsonResponse({ ok: true, pack_id: prpid, progress: prStore.progress[prpid] });
    }

    // ---------- 批改与追问 ----------
    match = path.match(/^\/api\/packs\/([^/]+)\/questions\/([^/]+)\/grade$/);
    if (method === 'POST' && match) {
      var gpid = decodeURIComponent(match[1]);
      var gqid = decodeURIComponent(match[2]);
      var gStore = loadStore();
      var gPack = gStore.packs[gpid];
      if (!gPack) return errorResponse(404, '学习包不存在或已被删除。');
      var question = (gPack.questions || []).find(function (q) { return q.id === gqid; });
      if (!question) return errorResponse(404, '题目不存在，可能已被老师删除，请刷新页面。');
      var gradeIn = parseJsonBody(init);

      if (question.type === 'single_choice') {
        var selected = gradeIn.selected_index;
        if ((selected === null || selected === undefined) && /^\d+$/.test(String(gradeIn.answer === undefined || gradeIn.answer === null ? '' : gradeIn.answer).trim())) {
          selected = parseInt(String(gradeIn.answer).trim(), 10);
        }
        var choiceResult;
        try {
          choiceResult = gradeSingleChoice(gPack, question, selected);
        } catch (err) {
          return errorResponse(err.status || 400, err.message || '请选择一个选项后再提交。');
        }
        logAttempt(gStore, gpid, gqid, String(selected), choiceResult);
        saveStore();
        return jsonResponse(Object.assign({ question_id: gqid }, choiceResult));
      }

      var answerText = String(gradeIn.answer === undefined || gradeIn.answer === null ? '' : gradeIn.answer).trim();
      var replyText = gradeIn.reply === undefined || gradeIn.reply === null ? '' : String(gradeIn.reply).trim();
      if (!answerText && !replyText) return errorResponse(400, '请先写下你的想法，再提交批改。');
      if (replyText && !answerText) return errorResponse(400, '缺少最初的作答，请刷新页面后重试。');
      var openResult = gradeOpen(gPack, question, {
        answer: answerText,
        reply: replyText || null,
        history: Array.isArray(gradeIn.history) ? gradeIn.history : [],
      });
      var gradeLlm = LLM_DEMO ? getLlmState(gStore) : null;
      if (gradeLlm && gradeLlm.configured) {
        await sleep(800);
        openResult.graded_by = 'llm';
        openResult.llm_model = gradeLlm.model;
        openResult.demo = true;
      }
      logAttempt(gStore, gpid, gqid, answerText + (replyText ? ('\n补充：' + replyText) : ''), openResult);
      saveStore();
      return jsonResponse(Object.assign({ question_id: gqid }, openResult));
    }

    // ---------- 匿名练习统计（本机浏览器数据） ----------
    match = path.match(/^\/api\/packs\/([^/]+)\/stats$/);
    if (method === 'GET' && match) {
      var spid = decodeURIComponent(match[1]);
      var sStore = loadStore();
      var sPack = sStore.packs[spid];
      if (!sPack) return errorResponse(404, '学习包不存在或已被删除。');
      var grouped = {};
      var order = [];
      sStore.attempts.forEach(function (row) {
        if (row.pack_id !== spid) return;
        var qid = row.question_id;
        if (!grouped[qid]) {
          grouped[qid] = { question_id: qid, attempts: 0, graded: 0, score_sum: 0, max_sum: 0, misconceptions: {} };
          order.push(qid);
        }
        var item = grouped[qid];
        item.attempts += 1;
        var result = row.result || {};
        var sc = result.score;
        var ms = result.max_score;
        if (typeof sc === 'number' && typeof ms === 'number' && ms > 0) {
          item.graded += 1;
          item.score_sum += sc;
          item.max_sum += ms;
        }
        (result.misconceptions || []).forEach(function (mis) {
          var key = mis && typeof mis === 'object' ? mis.feedback : String(mis);
          if (key) item.misconceptions[key] = (item.misconceptions[key] || 0) + 1;
        });
      });
      var rawStats = {};
      order.forEach(function (qid) {
        var it = grouped[qid];
        var average = it.max_sum ? round1(it.score_sum / it.max_sum * 100) : null;
        var top = Object.keys(it.misconceptions).map(function (k) { return [k, it.misconceptions[k]]; })
          .sort(function (a, b) { return b[1] - a[1]; }).slice(0, 2);
        rawStats[qid] = {
          question_id: qid,
          attempts: it.attempts,
          graded_attempts: it.graded,
          average_percent: average,
          top_misconceptions: top.map(function (pair) { return { text: pair[0], count: pair[1] }; }),
        };
      });
      var rows = (sPack.questions || []).map(function (q) {
        var stat = rawStats[q.id] || { question_id: q.id, attempts: 0, graded_attempts: 0, average_percent: null, top_misconceptions: [] };
        return Object.assign({ question_id: q.id, stem: q.stem || '', type: q.type || '', level: q.level || '' }, stat);
      });
      return jsonResponse({
        pack_id: spid,
        note: '统计仅来自本机、匿名记录，用于了解题目作答情况，不显示学生姓名，也不进行学生排名。',
        questions: rows,
      });
    }

    return errorResponse(404, '单文件分享版不支持该操作。');
  }

  // ==========================================================================
  // 拦截 fetch：只接管 /api/*，其余照常
  // ==========================================================================
  var realFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;

  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : ((input && input.url) || '');
    if (!/^\/api\//.test(url)) {
      if (realFetch) return realFetch(input, init);
      return Promise.reject(new Error('单文件分享版不发起网络请求。'));
    }
    var method = String((init && init.method) || 'GET').toUpperCase();
    return handleApi(method, url, init).catch(function (err) {
      return errorResponse(500, '分享版本地处理出错：' + (err && err.message ? err.message : String(err)));
    });
  };
})();
