"""SQLite database layer for question bank, mistake tracking, and study sessions."""

import json
import re
import sqlite3
from contextlib import contextmanager
from typing import Any, Optional

from config import AUTO_LES_DEFAULT, DATA_DIR, DB_PATH


DEFAULT_SETTINGS = {
    "provider_mode": "auto",        # auto | local | cloud | demo
    "les_enabled": "true" if AUTO_LES_DEFAULT else "false",  # auto-enabled on <=12GB RAM Macs
    "les_slot_bank": "108",         # shared expert slot bank when LES is enabled
    "ctx_size": "16384",
    "thinking_mode": "balanced",    # fast | balanced | deep
    "math_font": "katex",           # katex (Computer Modern) | stix | sans
    "download_source": "auto",      # auto | modelscope | hf_mirror | huggingface
    "cloud_base_url": "",
    "cloud_api_key": "",
    "cloud_model": "",
}


def get_connection() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


@contextmanager
def db_session():
    conn = get_connection()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_db() -> None:
    with db_session() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS questions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL,
                content TEXT NOT NULL,
                subject TEXT NOT NULL DEFAULT '高中数学',
                chapter TEXT NOT NULL DEFAULT '函数与导数',
                knowledge_points TEXT NOT NULL DEFAULT '[]',
                difficulty INTEGER NOT NULL DEFAULT 3,
                answer TEXT NOT NULL DEFAULT '',
                solution TEXT NOT NULL DEFAULT '',
                hints_json TEXT NOT NULL DEFAULT '[]',
                source TEXT NOT NULL DEFAULT '预置真题',
                is_starred INTEGER NOT NULL DEFAULT 0,
                mistake_count INTEGER NOT NULL DEFAULT 0,
                correct_count INTEGER NOT NULL DEFAULT 0,
                error_tags TEXT NOT NULL DEFAULT '[]',
                mastery TEXT NOT NULL DEFAULT 'todo', -- todo | learning | wrong | mastered
                image_data TEXT NOT NULL DEFAULT '',
                last_practiced_at TEXT DEFAULT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
            );

            CREATE TABLE IF NOT EXISTS study_sessions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                mode TEXT NOT NULL DEFAULT 'study', -- study | solve
                question_id INTEGER DEFAULT NULL,
                title TEXT NOT NULL,
                question_text TEXT NOT NULL,
                question_image TEXT NOT NULL DEFAULT '',
                stage TEXT NOT NULL DEFAULT 'confirm', -- confirm | hint | grade | practice | solved
                hint_level INTEGER NOT NULL DEFAULT 0, -- 0..3
                student_work TEXT NOT NULL DEFAULT '',
                student_work_image TEXT NOT NULL DEFAULT '',
                grade_result_json TEXT NOT NULL DEFAULT '{}',
                practice_ids_json TEXT NOT NULL DEFAULT '[]',
                messages_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
                FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE SET NULL
            );

            CREATE TABLE IF NOT EXISTS collections (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                description TEXT NOT NULL DEFAULT '',
                color TEXT NOT NULL DEFAULT '#D97757',
                is_system INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
            );

            CREATE TABLE IF NOT EXISTS question_collections (
                question_id INTEGER NOT NULL,
                collection_id INTEGER NOT NULL,
                created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
                PRIMARY KEY (question_id, collection_id),
                FOREIGN KEY (question_id) REFERENCES questions(id) ON DELETE CASCADE,
                FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE CASCADE
            );
            """
        )
        for k, v in DEFAULT_SETTINGS.items():
            conn.execute("INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)", (k, v))

    # Seed initial high-school math question bank if empty
    with db_session() as conn:
        count = conn.execute("SELECT COUNT(*) FROM questions").fetchone()[0]
        if count == 0:
            from seed_data import SEED_QUESTIONS
            for q in SEED_QUESTIONS:
                conn.execute(
                    """
                    INSERT INTO questions (
                        title, content, subject, chapter, knowledge_points, difficulty,
                        answer, solution, hints_json, source, is_starred, mistake_count,
                        error_tags, mastery
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        q["title"],
                        q["content"],
                        q.get("subject", "高中数学"),
                        q["chapter"],
                        json.dumps(q["knowledge_points"], ensure_ascii=False),
                        q.get("difficulty", 3),
                        q["answer"],
                        q["solution"],
                        json.dumps(q.get("hints", []), ensure_ascii=False),
                        q.get("source", "高考高频母题"),
                        q.get("is_starred", 0),
                        q.get("mistake_count", 0),
                        json.dumps(q.get("error_tags", []), ensure_ascii=False),
                        q.get("mastery", "todo"),
                    ),
                )

        # Seed default starter collections & link existing questions once
        col_count = conn.execute("SELECT COUNT(*) FROM collections").fetchone()[0]
        if col_count == 0:
            starter_collections = [
                ("导数合集", "函数切线、单调性、恒成立与隐零点高频题", "#D97757", "函数与导数"),
                ("数列合集", "递推通项、错位相减与裂项相消核心母题", "#2F7D57", "数列"),
                ("三角与解三角形合集", "恒等变换、正余弦定理与范围最值", "#3B6EA5", "三角函数与解三角形"),
                ("圆锥曲线合集", "椭圆双曲线抛物线、弦长与点差法", "#8C569C", "解析几何"),
                ("高频易错冲刺合集", "已标星或高频出错的重点攻克题目", "#C1433A", "__MISTAKES__"),
            ]
            for name, desc, color, match_chap in starter_collections:
                cur = conn.execute(
                    "INSERT OR IGNORE INTO collections (name, description, color, is_system) VALUES (?, ?, ?, 1)",
                    (name, desc, color),
                )
                cid = cur.lastrowid
                if not cid:
                    row = conn.execute("SELECT id FROM collections WHERE name = ?", (name,)).fetchone()
                    cid = row["id"] if row else None
                if not cid:
                    continue
                if match_chap == "__MISTAKES__":
                    q_rows = conn.execute(
                        "SELECT id FROM questions WHERE is_starred = 1 OR mistake_count > 0 OR mastery = 'wrong'"
                    ).fetchall()
                else:
                    q_rows = conn.execute("SELECT id FROM questions WHERE chapter = ?", (match_chap,)).fetchall()
                for qr in q_rows:
                    conn.execute(
                        "INSERT OR IGNORE INTO question_collections (question_id, collection_id) VALUES (?, ?)",
                        (qr["id"], cid),
                    )


def row_to_question(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["knowledge_points"] = json.loads(d.get("knowledge_points") or "[]")
    d["hints"] = json.loads(d.pop("hints_json", "[]") or "[]")
    d["error_tags"] = json.loads(d.get("error_tags") or "[]")
    d["is_starred"] = bool(d.get("is_starred"))
    return d


def row_to_session(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["grade_result"] = json.loads(d.pop("grade_result_json", "{}") or "{}")
    d["practice_ids"] = json.loads(d.pop("practice_ids_json", "[]") or "[]")
    d["messages"] = json.loads(d.pop("messages_json", "[]") or "[]")
    return d


def get_settings() -> dict[str, str]:
    with db_session() as conn:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
        data = dict(DEFAULT_SETTINGS)
        for r in rows:
            data[r["key"]] = r["value"]
        return data


def update_settings(updates: dict[str, Any]) -> dict[str, str]:
    with db_session() as conn:
        for k, v in updates.items():
            if k in DEFAULT_SETTINGS:
                val = str(v).lower() if isinstance(v, bool) else str(v)
                conn.execute(
                    "INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (k, val),
                )
    return get_settings()


def list_collections() -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT c.*, COUNT(qc.question_id) AS question_count
            FROM collections c
            LEFT JOIN question_collections qc ON c.id = qc.collection_id
            GROUP BY c.id
            ORDER BY c.is_system DESC, c.id ASC
            """
        ).fetchall()
    result = []
    for r in rows:
        d = dict(r)
        d["is_system"] = bool(d.get("is_system"))
        result.append(d)
    return result


def create_collection(name: str, description: str = "", color: str = "#D97757") -> dict[str, Any]:
    clean_name = name.strip()
    if not clean_name:
        raise ValueError("合集名称不能为空")
    with db_session() as conn:
        exists = conn.execute("SELECT id FROM collections WHERE name = ?", (clean_name,)).fetchone()
        if exists:
            raise ValueError(f"已存在同名合集「{clean_name}」")
        cur = conn.execute(
            "INSERT INTO collections (name, description, color, is_system) VALUES (?, ?, ?, 0)",
            (clean_name, description.strip(), color or "#D97757"),
        )
        cid = cur.lastrowid
    for col in list_collections():
        if col["id"] == cid:
            return col
    raise RuntimeError("创建合集失败")


def update_collection(cid: int, data: dict[str, Any]) -> Optional[dict[str, Any]]:
    fields = []
    params: list[Any] = []
    if "name" in data and str(data["name"]).strip():
        fields.append("name = ?")
        params.append(str(data["name"]).strip())
    if "description" in data:
        fields.append("description = ?")
        params.append(str(data["description"]).strip())
    if "color" in data and str(data["color"]).strip():
        fields.append("color = ?")
        params.append(str(data["color"]).strip())
    if not fields:
        return next((c for c in list_collections() if c["id"] == cid), None)
    params.append(cid)
    with db_session() as conn:
        conn.execute(f"UPDATE collections SET {', '.join(fields)} WHERE id = ?", params)
    return next((c for c in list_collections() if c["id"] == cid), None)


def delete_collection(cid: int) -> bool:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM collections WHERE id = ?", (cid,))
        return cur.rowcount > 0


def set_question_collections(qid: int, collection_ids: list[int]) -> Optional[dict[str, Any]]:
    if not get_question(qid):
        return None
    with db_session() as conn:
        conn.execute("DELETE FROM question_collections WHERE question_id = ?", (qid,))
        for cid in collection_ids:
            conn.execute(
                "INSERT OR IGNORE INTO question_collections (question_id, collection_id) VALUES (?, ?)",
                (qid, int(cid)),
            )
    return get_question(qid)


def _attach_collections(conn: sqlite3.Connection, questions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not questions:
        return questions
    qids = [q["id"] for q in questions]
    placeholders = ",".join("?" for _ in qids)
    rows = conn.execute(
        f"""
        SELECT qc.question_id, c.id, c.name, c.color
        FROM question_collections qc
        JOIN collections c ON c.id = qc.collection_id
        WHERE qc.question_id IN ({placeholders})
        ORDER BY c.is_system DESC, c.id ASC
        """,
        qids,
    ).fetchall()
    by_q: dict[int, list[dict[str, Any]]] = {qid: [] for qid in qids}
    for r in rows:
        by_q[r["question_id"]].append({"id": r["id"], "name": r["name"], "color": r["color"]})
    for q in questions:
        q["collections"] = by_q.get(q["id"], [])
    return questions


def list_questions(
    filter_type: str = "all",
    chapter: str = "",
    error_tag: str = "",
    query: str = "",
    collection_id: Optional[int] = None,
) -> list[dict[str, Any]]:
    sql = "SELECT DISTINCT q.* FROM questions q"
    params: list[Any] = []
    if collection_id is not None:
        sql += " JOIN question_collections qc ON qc.question_id = q.id AND qc.collection_id = ?"
        params.append(int(collection_id))
    sql += " WHERE 1=1"
    if filter_type == "starred":
        sql += " AND q.is_starred = 1"
    elif filter_type == "mistakes":
        sql += " AND (q.mistake_count > 0 OR q.mastery = 'wrong')"
    elif filter_type == "mastered":
        sql += " AND q.mastery = 'mastered'"
    if chapter:
        sql += " AND q.chapter = ?"
        params.append(chapter)
    if error_tag:
        sql += " AND q.error_tags LIKE ?"
        params.append(f'%"{error_tag}"%')
    if query:
        sql += " AND (q.title LIKE ? OR q.content LIKE ? OR q.knowledge_points LIKE ? OR q.chapter LIKE ?)"
        like = f"%{query}%"
        params.extend([like, like, like, like])
    sql += " ORDER BY q.mistake_count DESC, q.is_starred DESC, q.id DESC"
    with db_session() as conn:
        rows = conn.execute(sql, params).fetchall()
        items = [row_to_question(r) for r in rows]
        return _attach_collections(conn, items)


def get_question(qid: int) -> Optional[dict[str, Any]]:
    with db_session() as conn:
        row = conn.execute("SELECT * FROM questions WHERE id = ?", (qid,)).fetchone()
        if not row:
            return None
        item = row_to_question(row)
        _attach_collections(conn, [item])
        return item


def create_question(data: dict[str, Any]) -> dict[str, Any]:
    with db_session() as conn:
        cur = conn.execute(
            """
            INSERT INTO questions (
                title, content, subject, chapter, knowledge_points, difficulty,
                answer, solution, hints_json, source, is_starred, mistake_count,
                error_tags, mastery, image_data
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                data.get("title") or (data.get("content", "")[:24] + "..."),
                data["content"],
                data.get("subject", "高中数学"),
                data.get("chapter", "综合练习"),
                json.dumps(data.get("knowledge_points", []), ensure_ascii=False),
                int(data.get("difficulty", 3)),
                data.get("answer", ""),
                data.get("solution", ""),
                json.dumps(data.get("hints", []), ensure_ascii=False),
                data.get("source", "用户自建"),
                1 if data.get("is_starred") else 0,
                int(data.get("mistake_count", 0)),
                json.dumps(data.get("error_tags", []), ensure_ascii=False),
                data.get("mastery", "todo"),
                data.get("image_data", ""),
            ),
        )
        qid = cur.lastrowid
        for cid in data.get("collection_ids") or []:
            conn.execute(
                "INSERT OR IGNORE INTO question_collections (question_id, collection_id) VALUES (?, ?)",
                (qid, int(cid)),
            )
    return get_question(qid)  # type: ignore[return-value]


def update_question(qid: int, data: dict[str, Any]) -> Optional[dict[str, Any]]:
    existing = get_question(qid)
    if not existing:
        return None
    fields = []
    params: list[Any] = []
    mapping = {
        "title": "title",
        "content": "content",
        "chapter": "chapter",
        "difficulty": "difficulty",
        "answer": "answer",
        "solution": "solution",
        "mastery": "mastery",
        "mistake_count": "mistake_count",
        "correct_count": "correct_count",
    }
    for key, col in mapping.items():
        if key in data:
            fields.append(f"{col} = ?")
            params.append(data[key])
    if "is_starred" in data:
        fields.append("is_starred = ?")
        params.append(1 if data["is_starred"] else 0)
    if "knowledge_points" in data:
        fields.append("knowledge_points = ?")
        params.append(json.dumps(data["knowledge_points"], ensure_ascii=False))
    if "error_tags" in data:
        fields.append("error_tags = ?")
        params.append(json.dumps(data["error_tags"], ensure_ascii=False))
    if "hints" in data:
        fields.append("hints_json = ?")
        params.append(json.dumps(data["hints"], ensure_ascii=False))
    if not fields:
        return existing
    fields.append("last_practiced_at = datetime('now', 'localtime')")
    params.append(qid)
    with db_session() as conn:
        conn.execute(f"UPDATE questions SET {', '.join(fields)} WHERE id = ?", params)
    return get_question(qid)


def record_mistake(qid: int, error_tags: list[str], is_correct: bool) -> Optional[dict[str, Any]]:
    q = get_question(qid)
    if not q:
        return None
    if is_correct:
        return update_question(
            qid,
            {
                "correct_count": q["correct_count"] + 1,
                "mastery": "mastered" if q["mistake_count"] == 0 or q["correct_count"] + 1 >= 2 else "learning",
            },
        )
    merged_tags = list(dict.fromkeys((q["error_tags"] or []) + (error_tags or [])))
    return update_question(
        qid,
        {
            "mistake_count": q["mistake_count"] + 1,
            "error_tags": merged_tags,
            "mastery": "wrong",
        },
    )


def delete_question(qid: int) -> bool:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM questions WHERE id = ?", (qid,))
        return cur.rowcount > 0


def list_sessions(limit: int = 40) -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            "SELECT * FROM study_sessions ORDER BY updated_at DESC, id DESC LIMIT ?", (limit,)
        ).fetchall()
    return [row_to_session(r) for r in rows]


def get_session(sid: int) -> Optional[dict[str, Any]]:
    with db_session() as conn:
        row = conn.execute("SELECT * FROM study_sessions WHERE id = ?", (sid,)).fetchone()
    return row_to_session(row) if row else None


def create_session(
    mode: str,
    question_text: str,
    title: str = "",
    question_id: Optional[int] = None,
    question_image: str = "",
    stage: str = "confirm",
) -> dict[str, Any]:
    clean_title = title.strip() or question_text.strip().replace("\n", " ")[:28]
    with db_session() as conn:
        cur = conn.execute(
            """
            INSERT INTO study_sessions (
                mode, question_id, title, question_text, question_image, stage
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            (mode, question_id, clean_title, question_text, question_image, stage),
        )
        sid = cur.lastrowid
    return get_session(sid)  # type: ignore[return-value]


def update_session(sid: int, updates: dict[str, Any]) -> Optional[dict[str, Any]]:
    fields = []
    params: list[Any] = []
    plain = ["mode", "question_id", "title", "question_text", "question_image", "stage", "hint_level", "student_work", "student_work_image"]
    for k in plain:
        if k in updates:
            fields.append(f"{k} = ?")
            params.append(updates[k])
    if "grade_result" in updates:
        fields.append("grade_result_json = ?")
        params.append(json.dumps(updates["grade_result"], ensure_ascii=False))
    if "practice_ids" in updates:
        fields.append("practice_ids_json = ?")
        params.append(json.dumps(updates["practice_ids"], ensure_ascii=False))
    if "messages" in updates:
        fields.append("messages_json = ?")
        params.append(json.dumps(updates["messages"], ensure_ascii=False))
    if not fields:
        return get_session(sid)
    fields.append("updated_at = datetime('now', 'localtime')")
    params.append(sid)
    with db_session() as conn:
        conn.execute(f"UPDATE study_sessions SET {', '.join(fields)} WHERE id = ?", params)
    return get_session(sid)


def delete_session(sid: int) -> bool:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM study_sessions WHERE id = ?", (sid,))
        return cur.rowcount > 0


def list_bank_tree() -> dict[str, Any]:
    """Return a lightweight tree structure of collections, quick groups, and chapters for the study/solve side dock."""
    from paper_parser import clean_stem_snippet

    with db_session() as conn:
        col_rows = conn.execute(
            """
            SELECT c.id, c.name, c.description, c.color, c.is_system, c.created_at
            FROM collections c
            ORDER BY c.is_system ASC, c.id DESC
            """
        ).fetchall()

        q_rows = conn.execute(
            """
            SELECT id, title, content, chapter, difficulty, mastery, mistake_count, is_starred
            FROM questions
            ORDER BY id ASC
            """
        ).fetchall()

        link_rows = conn.execute(
            """
            SELECT collection_id, question_id
            FROM question_collections
            ORDER BY created_at ASC, question_id ASC
            """
        ).fetchall()

    q_map: dict[int, dict[str, Any]] = {}
    for r in q_rows:
        q_map[r["id"]] = {
            "id": r["id"],
            "title": r["title"],
            "snippet": clean_stem_snippet(r["content"], max_len=46),
            "chapter": r["chapter"],
            "difficulty": r["difficulty"],
            "mastery": r["mastery"],
            "mistake_count": r["mistake_count"],
            "is_starred": bool(r["is_starred"]),
        }

    col_qids: dict[int, list[int]] = {}
    for lr in link_rows:
        col_qids.setdefault(lr["collection_id"], []).append(lr["question_id"])

    collections_tree: list[dict[str, Any]] = []
    for cr in col_rows:
        items = [q_map[qid] for qid in col_qids.get(cr["id"], []) if qid in q_map]
        collections_tree.append(
            {
                "id": cr["id"],
                "name": cr["name"],
                "description": cr["description"],
                "color": cr["color"],
                "is_system": bool(cr["is_system"]),
                "count": len(items),
                "questions": items,
            }
        )

    all_items = list(q_map.values())
    mistakes_items = [q for q in all_items if q["mistake_count"] > 0 or q["mastery"] == "wrong"]
    starred_items = [q for q in all_items if q["is_starred"]]

    chapters_map: dict[str, list[dict[str, Any]]] = {}
    for q in all_items:
        chapters_map.setdefault(q["chapter"], []).append(q)
    chapters_tree = [
        {"name": ch, "count": len(items), "questions": items}
        for ch, items in sorted(chapters_map.items(), key=lambda kv: kv[0])
    ]

    return {
        "total_questions": len(all_items),
        "collections": collections_tree,
        "quick_groups": [
            {"id": "mistakes", "name": "高频错题本", "color": "#C1433A", "count": len(mistakes_items), "questions": mistakes_items},
            {"id": "starred", "name": "我的收藏", "color": "#B76E1C", "count": len(starred_items), "questions": starred_items},
        ],
        "chapters": chapters_tree,
    }


def batch_import_paper(
    collection_name: str,
    questions: list[dict[str, Any]],
    description: str = "",
    color: str = "#D97757",
    collection_id: Optional[int] = None,
) -> dict[str, Any]:
    """Batch-insert parsed exam paper questions into SQLite and link them to a custom collection."""
    clean_name = (collection_name or "").strip()
    if not clean_name and not collection_id:
        raise ValueError("请输入整卷合集名称（例如：2024模考卷）")
    if not questions:
        raise ValueError("没有可导入的题目")

    with db_session() as conn:
        cid: Optional[int] = None
        if collection_id is not None:
            row = conn.execute("SELECT id FROM collections WHERE id = ?", (int(collection_id),)).fetchone()
            if row:
                cid = int(row["id"])
        if cid is None:
            row = conn.execute("SELECT id FROM collections WHERE name = ?", (clean_name,)).fetchone()
            if row:
                cid = int(row["id"])
            else:
                cur = conn.execute(
                    "INSERT INTO collections (name, description, color, is_system) VALUES (?, ?, ?, 0)",
                    (clean_name, (description or f"整卷导入 · 共 {len(questions)} 题").strip(), (color or "#D97757").strip()),
                )
                cid = int(cur.lastrowid)

        created_ids: list[int] = []
        for idx, q in enumerate(questions, start=1):
            content = (q.get("content") or "").strip()
            if not content:
                continue
            title = (q.get("title") or "").strip() or f"第{idx}题 · {content[:18]}"
            kps = q.get("knowledge_points") or []
            if isinstance(kps, str):
                kps = [x.strip() for x in re.split(r"[,，]", kps) if x.strip()]
            cur = conn.execute(
                """
                INSERT INTO questions (
                    title, content, subject, chapter, knowledge_points, difficulty,
                    answer, solution, hints_json, source, is_starred, mistake_count, error_tags, mastery
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, '[]', 'todo')
                """,
                (
                    title,
                    content,
                    q.get("subject", "高中数学"),
                    q.get("chapter") or "综合练习",
                    json.dumps(kps, ensure_ascii=False),
                    max(1, min(5, int(q.get("difficulty", 3)))),
                    (q.get("answer") or "").strip(),
                    (q.get("solution") or "").strip(),
                    json.dumps(q.get("hints") or [], ensure_ascii=False),
                    (q.get("source") or clean_name or "整卷导入").strip(),
                ),
            )
            qid = int(cur.lastrowid)
            created_ids.append(qid)
            conn.execute(
                "INSERT OR IGNORE INTO question_collections (question_id, collection_id) VALUES (?, ?)",
                (qid, cid),
            )

    all_cols = list_collections()
    target_col = next((c for c in all_cols if c["id"] == cid), None)
    return {
        "collection": target_col,
        "imported_count": len(created_ids),
        "question_ids": created_ids,
        "collections": all_cols,
    }
