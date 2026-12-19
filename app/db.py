"""SQLite 持久层：学习材料、学习包和匿名练习记录。"""
from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone

from .config import DB_PATH, ensure_dirs


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


@contextmanager
def _conn():
    ensure_dirs()
    conn = sqlite3.connect(DB_PATH, timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    with _conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS materials (
                id TEXT PRIMARY KEY,
                created_at TEXT NOT NULL,
                payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS packs (
                id TEXT PRIMARY KEY,
                material_id TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                payload TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS attempts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                pack_id TEXT NOT NULL,
                question_id TEXT NOT NULL,
                answer TEXT,
                result TEXT,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_attempts_pack ON attempts(pack_id, question_id);
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS progress (
                pack_id TEXT PRIMARY KEY,
                payload TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )


# ---------- materials ----------
def save_material(material: dict) -> dict:
    now = _now()
    material.setdefault("created_at", now)
    with _conn() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO materials (id, created_at, payload) VALUES (?, ?, ?)",
            (material["id"], material["created_at"], json.dumps(material, ensure_ascii=False)),
        )
    return material


def get_material(material_id: str) -> dict | None:
    with _conn() as conn:
        row = conn.execute("SELECT payload FROM materials WHERE id = ?", (material_id,)).fetchone()
    return json.loads(row["payload"]) if row else None


# ---------- packs ----------
def save_pack(pack: dict) -> dict:
    now = _now()
    pack.setdefault("created_at", now)
    pack["updated_at"] = now
    with _conn() as conn:
        conn.execute(
            """
            INSERT INTO packs (id, material_id, created_at, updated_at, payload)
            VALUES (?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                material_id=excluded.material_id,
                updated_at=excluded.updated_at,
                payload=excluded.payload
            """,
            (
                pack["id"],
                pack.get("material_id"),
                pack["created_at"],
                pack["updated_at"],
                json.dumps(pack, ensure_ascii=False),
            ),
        )
    return pack


def get_pack(pack_id: str) -> dict | None:
    with _conn() as conn:
        row = conn.execute("SELECT payload FROM packs WHERE id = ?", (pack_id,)).fetchone()
    return json.loads(row["payload"]) if row else None


def list_packs(limit: int = 30) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT payload FROM packs ORDER BY updated_at DESC LIMIT ?", (limit,)
        ).fetchall()
    summaries = []
    for row in rows:
        pack = json.loads(row["payload"])
        summaries.append(
            {
                "id": pack.get("id"),
                "title": pack.get("title", "未命名学习包"),
                "subtitle": pack.get("subtitle", ""),
                "grade": pack.get("grade", ""),
                "duration": pack.get("duration", 25),
                "icon": pack.get("icon", "🔬"),
                "topic": pack.get("topic", ""),
                "generated_by": pack.get("generated_by", "demo"),
                "updated_at": pack.get("updated_at", ""),
                "review_status": pack.get("review_status", "pending"),
                "question_count": len(pack.get("questions", [])),
                "activity_count": len(pack.get("activities", [])),
            }
        )
    return summaries


def delete_pack(pack_id: str) -> bool:
    with _conn() as conn:
        cur = conn.execute("DELETE FROM packs WHERE id = ?", (pack_id,))
        conn.execute("DELETE FROM attempts WHERE pack_id = ?", (pack_id,))
        conn.execute("DELETE FROM progress WHERE pack_id = ?", (pack_id,))
    return cur.rowcount > 0


# ---------- attempts ----------
def log_attempt(pack_id: str, question_id: str, answer: str, result: dict) -> None:
    with _conn() as conn:
        conn.execute(
            "INSERT INTO attempts (pack_id, question_id, answer, result, created_at) VALUES (?, ?, ?, ?, ?)",
            (pack_id, question_id, str(answer)[:2000], json.dumps(result, ensure_ascii=False), _now()),
        )


def attempt_stats(pack_id: str) -> list[dict]:
    """按题目汇总本机匿名练习记录（不区分学生身份，不排名）。"""
    with _conn() as conn:
        rows = conn.execute(
            "SELECT question_id, answer, result FROM attempts WHERE pack_id = ? ORDER BY id",
            (pack_id,),
        ).fetchall()
    grouped: dict[str, dict] = {}
    for row in rows:
        qid = row["question_id"]
        item = grouped.setdefault(
            qid,
            {"question_id": qid, "attempts": 0, "graded": 0, "score_sum": 0.0, "max_sum": 0.0, "misconceptions": {}},
        )
        item["attempts"] += 1
        try:
            result = json.loads(row["result"] or "{}")
        except json.JSONDecodeError:
            result = {}
        score = result.get("score")
        max_score = result.get("max_score")
        if isinstance(score, (int, float)) and isinstance(max_score, (int, float)) and max_score > 0:
            item["graded"] += 1
            item["score_sum"] += float(score)
            item["max_sum"] += float(max_score)
        for misconception in result.get("misconceptions", []) or []:
            key = misconception.get("feedback") if isinstance(misconception, dict) else str(misconception)
            if key:
                item["misconceptions"][key] = item["misconceptions"].get(key, 0) + 1
    output = []
    for item in grouped.values():
        average = round(item["score_sum"] / item["max_sum"] * 100, 1) if item["max_sum"] else None
        top = sorted(item["misconceptions"].items(), key=lambda kv: kv[1], reverse=True)[:2]
        output.append(
            {
                "question_id": item["question_id"],
                "attempts": item["attempts"],
                "graded_attempts": item["graded"],
                "average_percent": average,
                "top_misconceptions": [{"text": t, "count": c} for t, c in top],
            }
        )
    return output


# ---------- settings（页面保存的配置，如大模型接入） ----------
def get_setting(key: str) -> str | None:
    try:
        with _conn() as conn:
            row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    except sqlite3.Error:
        return None
    return row["value"] if row else None


def set_setting(key: str, value: str) -> None:
    with _conn() as conn:
        conn.execute(
            """
            INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at
            """,
            (key, value, _now()),
        )


def delete_setting(key: str) -> None:
    with _conn() as conn:
        conn.execute("DELETE FROM settings WHERE key = ?", (key,))


# ---------- progress（学习进度 / 学习单，存本机数据库，清浏览器缓存也不丢） ----------
def _clean_progress(data: object) -> dict:
    if not isinstance(data, dict):
        return {"activities": {}, "questions": {}}
    activities = data.get("activities")
    questions = data.get("questions")
    return {
        "activities": activities if isinstance(activities, dict) else {},
        "questions": questions if isinstance(questions, dict) else {},
    }


def get_progress(pack_id: str) -> dict:
    with _conn() as conn:
        row = conn.execute("SELECT payload FROM progress WHERE pack_id = ?", (pack_id,)).fetchone()
    if not row:
        return {"activities": {}, "questions": {}}
    try:
        data = json.loads(row["payload"] or "{}")
    except json.JSONDecodeError:
        data = {}
    return _clean_progress(data)


def save_progress(pack_id: str, progress: object) -> dict:
    clean = _clean_progress(progress)
    with _conn() as conn:
        conn.execute(
            """
            INSERT INTO progress (pack_id, payload, updated_at) VALUES (?, ?, ?)
            ON CONFLICT(pack_id) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at
            """,
            (pack_id, json.dumps(clean, ensure_ascii=False), _now()),
        )
    return clean


# ---------- 本机数据概览（设置页“数据与备份”展示用） ----------
def data_counts() -> dict:
    with _conn() as conn:
        def _count(table: str) -> int:
            try:
                row = conn.execute(f"SELECT COUNT(*) AS c FROM {table}").fetchone()
                return int(row["c"]) if row else 0
            except sqlite3.Error:
                return 0

        return {
            "packs": _count("packs"),
            "materials": _count("materials"),
            "attempts": _count("attempts"),
            "progress": _count("progress"),
        }
