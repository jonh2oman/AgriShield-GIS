import base64
import hashlib
import hmac
import json
import os
import secrets
import struct
import time
import uuid
from functools import wraps
from urllib.parse import quote

from flask import Flask, jsonify, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash

import db

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
PUBLIC_DIR = os.path.join(BASE_DIR, "public")

app = Flask(__name__, static_folder=PUBLIC_DIR, static_url_path="")
app.secret_key = os.environ.get("SECRET_KEY", "dev-agrishield-change-in-production")
app.config["SESSION_COOKIE_HTTPONLY"] = True
app.config["SESSION_COOKIE_SAMESITE"] = "Lax"

_db_initialized = False


def ensure_db():
    global _db_initialized
    if not _db_initialized:
        db.init_db()
        _db_initialized = True


@app.before_request
def _init_before_request():
    ensure_db()


def login_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not session.get("user_id"):
            return jsonify({"error": "Authentication required"}), 401
        return fn(*args, **kwargs)

    return wrapper


def admin_required(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        if not session.get("user_id"):
            return jsonify({"error": "Authentication required"}), 401
        if session.get("role") != "admin":
            return jsonify({"error": "Admin privileges required"}), 403
        return fn(*args, **kwargs)

    return wrapper


# --- Static Frontend ---
@app.get("/")
def index():
    index_path = os.path.join(PUBLIC_DIR, "index.html")
    with open(index_path, "r", encoding="utf-8") as f:
        html = f.read()
    prefix = (request.script_root or "").rstrip("/")
    if prefix:
        html = html.replace('href="/styles.css"', f'href="{prefix}/styles.css"')
        html = html.replace('src="/app.js"', f'src="{prefix}/app.js"')
    return html


@app.get("/api/health")
def health():
    return jsonify({"ok": True, "engine": "mysql" if db.is_mysql() else "sqlite"})


# --- Authentication ---
@app.get("/api/auth/me")
def auth_me():
    conn = db.get_conn()
    row = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
    user_count = row["cnt"] if isinstance(row, dict) else row[0]

    if not session.get("user_id"):
        conn.close()
        return jsonify({"authenticated": False, "has_users": user_count > 0})

    u_row = db.row_to_dict(
        conn.execute("SELECT id, username, email, role, preferences_json FROM users WHERE id = ?", (session["user_id"],)).fetchone()
    )
    conn.close()
    prefs = {}
    if u_row and u_row.get("preferences_json"):
        try:
            prefs = json.loads(u_row["preferences_json"])
        except Exception:
            prefs = {}

    return jsonify(
        {
            "authenticated": True,
            "has_users": user_count > 0,
            "user": {
                "id": session["user_id"],
                "username": session["username"],
                "email": (u_row or {}).get("email", session.get("email", "")),
                "role": session.get("role", "underwriter"),
                "preferences": prefs,
            },
        }
    )


@app.route("/api/auth/preferences", methods=["GET", "PUT"])
@login_required
def auth_preferences():
    uid = session["user_id"]
    conn = db.get_conn()
    if request.method == "GET":
        row = db.row_to_dict(conn.execute("SELECT email, preferences_json FROM users WHERE id = ?", (uid,)).fetchone())
        conn.close()
        prefs = json.loads(row["preferences_json"]) if row and row.get("preferences_json") else {}
        return jsonify({"email": (row or {}).get("email", ""), "preferences": prefs})

    data = request.get_json(silent=True) or {}
    prefs = data.get("preferences") if isinstance(data.get("preferences"), dict) else {}
    if "email" in data:
        email = (data.get("email") or "").strip()
        session["email"] = email
        conn.execute("UPDATE users SET email = ?, preferences_json = ? WHERE id = ?", (email, json.dumps(prefs), uid))
    else:
        conn.execute("UPDATE users SET preferences_json = ? WHERE id = ?", (json.dumps(prefs), uid))
    conn.commit()
    conn.close()
    return jsonify({"email": session.get("email", ""), "preferences": prefs})


@app.post("/api/auth/change-password")
@login_required
def auth_change_password():
    uid = session["user_id"]
    data = request.get_json(silent=True) or {}
    cur_pw = data.get("current_password") or ""
    new_pw = data.get("new_password") or ""
    if len(new_pw) < 6:
        return jsonify({"error": "New password must be at least 6 characters"}), 400
    conn = db.get_conn()
    user = db.row_to_dict(conn.execute("SELECT password_hash FROM users WHERE id = ?", (uid,)).fetchone())
    if not user or not check_password_hash(user["password_hash"], cur_pw):
        conn.close()
        return jsonify({"error": "Current password is incorrect"}), 401
    conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (generate_password_hash(new_pw), uid))
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.post("/api/auth/register")
def auth_register():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""
    email = (data.get("email") or "").strip()

    if len(username) < 3 or len(password) < 6:
        return jsonify({"error": "Username (min 3 chars) and password (min 6 chars) are required"}), 400

    conn = db.get_conn()
    row = conn.execute("SELECT COUNT(*) AS cnt FROM users").fetchone()
    user_count = row["cnt"] if isinstance(row, dict) else row[0]

    # Only allow self-registration for the very first admin user; after that, admins create users
    if user_count > 0 and session.get("role") != "admin":
        conn.close()
        return jsonify({"error": "Registration is closed. Ask an administrator to create your account."}), 403

    existing = conn.execute("SELECT id FROM users WHERE username = ?", (username,)).fetchone()
    if existing:
        conn.close()
        return jsonify({"error": "Username already exists"}), 409

    role = "admin" if user_count == 0 else (data.get("role") or "underwriter")
    if role not in ("admin", "underwriter"):
        role = "underwriter"

    user_id = str(uuid.uuid4())
    pw_hash = generate_password_hash(password)
    conn.execute(
        "INSERT INTO users (id, username, email, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (user_id, username, email, pw_hash, role, db.now_iso()),
    )
    conn.commit()
    conn.close()

    if user_count == 0:
        secret = base64.b32encode(secrets.token_bytes(20)).decode("ascii")
        session["pending_2fa_user_id"] = user_id
        session["pending_2fa_setup"] = True
        session["pending_2fa_secret"] = secret
        issuer = quote("AgriShield GIS")
        acct = quote(username)
        return jsonify(
            {
                "requires_2fa": True,
                "setup_required": True,
                "secret": secret,
                "otpauth_uri": f"otpauth://totp/{issuer}:{acct}?secret={secret}&issuer={issuer}&digits=6&period=30",
            }
        ), 201

    return jsonify(
        {
            "user": {
                "id": user_id,
                "username": username,
                "email": email,
                "role": role,
                "totp_enabled": False,
            }
        }
    ), 201


def _totp_verify(secret, code, window=1):
    code = "".join(str(code or "").split())
    if not code.isdigit() or len(code) != 6 or not secret:
        return False
    key = base64.b32decode(secret.upper() + "=" * ((8 - len(secret) % 8) % 8))
    cur_slice = int(time.time() // 30)
    for i in range(-window, window + 1):
        msg = struct.pack(">Q", cur_slice + i)
        h = hmac.new(key, msg, hashlib.sha1).digest()
        offset = h[-1] & 0x0F
        val = (struct.unpack(">I", h[offset : offset + 4])[0] & 0x7FFFFFFF) % 1000000
        if hmac.compare_digest(f"{val:06d}", code):
            return True
    return False


@app.post("/api/auth/login")
def auth_login():
    data = request.get_json(silent=True) or {}
    username = (data.get("username") or "").strip()
    password = data.get("password") or ""

    conn = db.get_conn()
    user = db.row_to_dict(
        conn.execute("SELECT * FROM users WHERE username = ?", (username,)).fetchone()
    )
    conn.close()

    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify({"error": "Invalid username or password"}), 401

    session["pending_2fa_user_id"] = user["id"]
    if user.get("totp_enabled") and user.get("totp_secret"):
        session["pending_2fa_setup"] = False
        session.pop("pending_2fa_secret", None)
        return jsonify({"requires_2fa": True, "setup_required": False})

    secret = base64.b32encode(secrets.token_bytes(20)).decode("ascii")
    session["pending_2fa_setup"] = True
    session["pending_2fa_secret"] = secret
    issuer = quote("AgriShield GIS")
    acct = quote(user["username"])
    return jsonify(
        {
            "requires_2fa": True,
            "setup_required": True,
            "secret": secret,
            "otpauth_uri": f"otpauth://totp/{issuer}:{acct}?secret={secret}&issuer={issuer}&digits=6&period=30",
        }
    )


@app.post("/api/auth/verify-2fa")
def auth_verify_2fa():
    pending_id = session.get("pending_2fa_user_id")
    if not pending_id:
        return jsonify({"error": "No pending login session. Please sign in again."}), 401

    conn = db.get_conn()
    user = db.row_to_dict(
        conn.execute("SELECT * FROM users WHERE id = ?", (pending_id,)).fetchone()
    )
    if not user:
        conn.close()
        return jsonify({"error": "Account not found."}), 401

    data = request.get_json(silent=True) or {}
    code = data.get("code") or ""
    is_setup = bool(session.get("pending_2fa_setup"))
    secret = session.get("pending_2fa_secret", "") if is_setup else user.get("totp_secret", "")

    if not _totp_verify(secret, code, 1):
        conn.close()
        return jsonify({"error": "Invalid 6-digit authenticator code"}), 401

    if is_setup:
        conn.execute(
            "UPDATE users SET totp_secret = ?, totp_enabled = 1 WHERE id = ?",
            (secret, user["id"]),
        )
        conn.commit()
    conn.close()

    session.pop("pending_2fa_user_id", None)
    session.pop("pending_2fa_setup", None)
    session.pop("pending_2fa_secret", None)
    session["user_id"] = user["id"]
    session["username"] = user["username"]
    session["email"] = user.get("email", "")
    session["role"] = user["role"]

    return jsonify(
        {
            "user": {
                "id": user["id"],
                "username": user["username"],
                "email": user.get("email", ""),
                "role": user["role"],
            }
        }
    )


@app.post("/api/auth/logout")
def auth_logout():
    session.clear()
    return jsonify({"ok": True})


@app.get("/api/users")
@admin_required
def list_users():
    conn = db.get_conn()
    rows = [
        dict(r)
        for r in conn.execute(
            "SELECT id, username, email, role, totp_enabled, created_at FROM users ORDER BY created_at ASC"
        ).fetchall()
    ]
    conn.close()
    for r in rows:
        r["totp_enabled"] = bool(r.get("totp_enabled"))
    return jsonify(rows)


@app.post("/api/users/<user_id>/reset-2fa")
@admin_required
def reset_user_2fa(user_id):
    conn = db.get_conn()
    conn.execute("UPDATE users SET totp_secret = '', totp_enabled = 0 WHERE id = ?", (user_id,))
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.post("/api/users/<user_id>/reset-password")
@admin_required
def reset_user_password(user_id):
    data = request.get_json(silent=True) or {}
    pw = data.get("password") or ""
    if len(pw) < 6:
        return jsonify({"error": "Password must be at least 6 characters"}), 400
    conn = db.get_conn()
    conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (generate_password_hash(pw), user_id))
    conn.commit()
    conn.close()
    return jsonify({"ok": True})


@app.delete("/api/users/<user_id>")
@admin_required
def delete_user(user_id):
    if user_id == session.get("user_id"):
        return jsonify({"error": "Cannot delete your own active account"}), 400
    conn = db.get_conn()
    conn.execute("DELETE FROM users WHERE id = ?", (user_id,))
    conn.commit()
    conn.close()
    return jsonify({"deleted": user_id})


# --- Settings ---
@app.get("/api/settings")
@login_required
def get_settings():
    conn = db.get_conn()
    rows = conn.execute("SELECT `key`, `value` FROM settings").fetchall()
    conn.close()
    return jsonify({r["key"]: r["value"] for r in rows})


@app.put("/api/settings")
@login_required
def update_settings():
    data = request.get_json(silent=True) or {}
    conn = db.get_conn()
    for k, v in data.items():
        if conn.mysql:
            conn.execute(
                "INSERT INTO settings (`key`, `value`) VALUES (?, ?) ON DUPLICATE KEY UPDATE `value` = VALUES(`value`)",
                (k, str(v)),
            )
        else:
            conn.execute(
                "INSERT INTO settings (`key`, `value`) VALUES (?, ?) ON CONFLICT(`key`) DO UPDATE SET `value` = excluded.`value`",
                (k, str(v)),
            )
    conn.commit()
    rows = conn.execute("SELECT `key`, `value` FROM settings").fetchall()
    conn.close()
    return jsonify({r["key"]: r["value"] for r in rows})


# --- Farms ---
@app.get("/api/farms")
@login_required
def list_farms():
    conn = db.get_conn()
    rows = [
        dict(r)
        for r in conn.execute(
            """
            SELECT f.*,
                   (SELECT COUNT(*) FROM features WHERE farm_id = f.id AND feature_type = 'building') AS building_count,
                   (SELECT COUNT(*) FROM features WHERE farm_id = f.id AND feature_type = 'field') AS field_count,
                   (SELECT COUNT(*) FROM zones WHERE farm_id = f.id) AS zone_count
            FROM farms f
            ORDER BY f.updated_at DESC
            """
        ).fetchall()
    ]
    conn.close()
    return jsonify(rows)


@app.get("/api/farms/<farm_id>")
@login_required
def get_farm(farm_id):
    bundle = db.get_farm_bundle(farm_id)
    if not bundle:
        return jsonify({"error": "Farm not found"}), 404
    return jsonify(bundle)


@app.post("/api/farms")
@login_required
def create_farm():
    data = request.get_json(silent=True) or {}
    farm_id = str(uuid.uuid4())
    ts = db.now_iso()
    conn = db.get_conn()
    wo_id = (data.get("work_order_id") or "").strip()
    if not wo_id:
        cnt_row = conn.execute("SELECT COUNT(*) AS cnt FROM farms").fetchone()
        cnt = cnt_row["cnt"] if isinstance(cnt_row, dict) else cnt_row[0]
        wo_id = f"WO-{ts[:4]}-{cnt + 1:04d}"
    conn.execute(
        """
        INSERT INTO farms (id, work_order_id, name, policy_number, farm_type, insured_name, address,
                           center_lat, center_lng, zoom, notes, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            farm_id,
            wo_id,
            data.get("name", "Untitled Farm"),
            data.get("policy_number", ""),
            data.get("farm_type", "Row Crop"),
            data.get("insured_name", ""),
            data.get("address", ""),
            float(data.get("center_lat", 41.9779)),
            float(data.get("center_lng", -93.6253)),
            int(data.get("zoom", 16)),
            data.get("notes", ""),
            session.get("user_id"),
            ts,
            ts,
        ),
    )
    conn.commit()
    conn.close()
    return jsonify(db.get_farm_bundle(farm_id)), 201


@app.put("/api/farms/<farm_id>")
@login_required
def update_farm(farm_id):
    data = request.get_json(silent=True) or {}
    allowed = [
        "work_order_id",
        "name",
        "policy_number",
        "farm_type",
        "insured_name",
        "address",
        "center_lat",
        "center_lng",
        "zoom",
        "notes",
    ]
    updates = {k: data[k] for k in allowed if k in data}
    if not updates:
        return jsonify({"error": "No valid fields"}), 400
    updates["updated_at"] = db.now_iso()
    set_clause = ", ".join(f"{k} = ?" for k in updates)
    conn = db.get_conn()
    conn.execute(
        f"UPDATE farms SET {set_clause} WHERE id = ?",
        list(updates.values()) + [farm_id],
    )
    conn.commit()
    conn.close()
    return jsonify(db.get_farm_bundle(farm_id))


@app.delete("/api/farms/<farm_id>")
@login_required
def delete_farm(farm_id):
    conn = db.get_conn()
    conn.execute("DELETE FROM farms WHERE id = ?", (farm_id,))
    conn.commit()
    conn.close()
    return jsonify({"deleted": farm_id})


# --- Underwriting Zones ---
@app.post("/api/farms/<farm_id>/zones")
@login_required
def create_zone(farm_id):
    data = request.get_json(silent=True) or {}
    zone_id = str(uuid.uuid4())
    ts = db.now_iso()
    conn = db.get_conn()
    conn.execute(
        """
        INSERT INTO zones (id, farm_id, name, zone_type, risk_tier, color, fill_opacity,
                           visible, coverage_limit, deductible, notes, geojson,
                           area_sqm, perimeter_m, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            zone_id,
            farm_id,
            data.get("name", "New Underwriting Zone"),
            data.get("zone_type", "Primary Coverage"),
            data.get("risk_tier", "Low"),
            data.get("color", "#f59e0b"),
            float(data.get("fill_opacity", 0.22)),
            1 if data.get("visible", True) else 0,
            float(data.get("coverage_limit", 0) or 0),
            float(data.get("deductible", 0) or 0),
            data.get("notes", ""),
            json.dumps(data["geojson"]),
            float(data.get("area_sqm", 0) or 0),
            float(data.get("perimeter_m", 0) or 0),
            ts,
        ),
    )
    conn.execute("UPDATE farms SET updated_at = ? WHERE id = ?", (ts, farm_id))
    db.log_audit(conn, farm_id, session.get("username"), f"Added {data.get('feature_type', 'asset')}: {data.get('name', 'Asset')}")
    conn.commit()
    row = dict(conn.execute("SELECT * FROM zones WHERE id = ?", (zone_id,)).fetchone())
    conn.close()
    row["geojson"] = json.loads(row["geojson"])
    row["visible"] = bool(row["visible"])
    return jsonify(row), 201


@app.put("/api/zones/<zone_id>")
@login_required
def update_zone(zone_id):
    data = request.get_json(silent=True) or {}
    allowed = [
        "work_order_id",
        "name",
        "zone_type",
        "risk_tier",
        "color",
        "fill_opacity",
        "visible",
        "coverage_limit",
        "deductible",
        "notes",
        "geojson",
        "area_sqm",
        "perimeter_m",
    ]
    updates = {}
    for k in allowed:
        if k in data:
            if k == "geojson":
                updates[k] = json.dumps(data[k])
            elif k == "visible":
                updates[k] = 1 if data[k] else 0
            else:
                updates[k] = data[k]
    if not updates:
        return jsonify({"error": "No valid fields"}), 400
    ts = db.now_iso()
    set_clause = ", ".join(f"{k} = ?" for k in updates)
    conn = db.get_conn()
    conn.execute(
        f"UPDATE zones SET {set_clause} WHERE id = ?",
        list(updates.values()) + [zone_id],
    )
    conn.commit()
    row = dict(conn.execute("SELECT * FROM zones WHERE id = ?", (zone_id,)).fetchone())
    conn.execute("UPDATE farms SET updated_at = ? WHERE id = ?", (ts, row["farm_id"]))
    db.log_audit(conn, row["farm_id"], session.get("username"), f"Updated {row['feature_type']}: {row['name']}")
    conn.commit()
    conn.close()
    row["geojson"] = json.loads(row["geojson"])
    row["visible"] = bool(row["visible"])
    return jsonify(row)


@app.delete("/api/zones/<zone_id>")
@login_required
def delete_zone(zone_id):
    conn = db.get_conn()
    conn.execute("DELETE FROM zones WHERE id = ?", (zone_id,))
    conn.commit()
    conn.close()
    return jsonify({"deleted": zone_id})


# --- Features (Buildings, Fields, Borders) ---
@app.post("/api/farms/<farm_id>/features")
@login_required
def create_feature(farm_id):
    data = request.get_json(silent=True) or {}
    feat_id = str(uuid.uuid4())
    ts = db.now_iso()
    conn = db.get_conn()
    conn.execute(
        """
        INSERT INTO features (id, farm_id, zone_id, feature_type, name, subtype,
                              insured_value, construction_type, roof_type, year_built,
                              irrigation, capacity, silo_height, metadata_json, notes, color, geojson, area_sqm, perimeter_m, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            feat_id,
            farm_id,
            data.get("zone_id") or None,
            data.get("feature_type", "building"),
            data.get("name", "Untitled Feature"),
            data.get("subtype", ""),
            float(data.get("insured_value", 0) or 0),
            data.get("construction_type", ""),
            data.get("roof_type", ""),
            data.get("year_built", ""),
            data.get("irrigation", ""),
            data.get("capacity", ""),
            data.get("silo_height", ""),
            json.dumps(data.get("metadata") or {}),
            data.get("notes", ""),
            data.get("color", "#3b82f6"),
            json.dumps(data["geojson"]),
            float(data.get("area_sqm", 0) or 0),
            float(data.get("perimeter_m", 0) or 0),
            ts,
        ),
    )
    conn.execute("UPDATE farms SET updated_at = ? WHERE id = ?", (ts, farm_id))
    db.log_audit(conn, farm_id, session.get("username"), f"Added {data.get('feature_type', 'asset')}: {data.get('name', 'Asset')}")
    conn.commit()
    row = dict(conn.execute("SELECT * FROM features WHERE id = ?", (feat_id,)).fetchone())
    conn.close()
    row["geojson"] = json.loads(row["geojson"])
    row["metadata"] = json.loads(row["metadata_json"]) if row.get("metadata_json") else {}
    return jsonify(row), 201


@app.put("/api/features/<feat_id>")
@login_required
def update_feature(feat_id):
    data = request.get_json(silent=True) or {}
    allowed = [
        "zone_id",
        "feature_type",
        "name",
        "subtype",
        "insured_value",
        "construction_type",
        "roof_type",
        "year_built",
        "irrigation",
        "capacity",
        "silo_height",
        "metadata",
        "notes",
        "color",
        "geojson",
        "area_sqm",
        "perimeter_m",
    ]
    updates = {}
    for k in allowed:
        if k in data:
            if k == "geojson":
                updates[k] = json.dumps(data[k])
            elif k == "zone_id" and not data[k]:
                updates[k] = None
            elif k == "metadata":
                updates["metadata_json"] = json.dumps(data[k] or {})
            else:
                updates[k] = data[k]
    if not updates:
        return jsonify({"error": "No valid fields"}), 400
    ts = db.now_iso()
    set_clause = ", ".join(f"{k} = ?" for k in updates)
    conn = db.get_conn()
    conn.execute(
        f"UPDATE features SET {set_clause} WHERE id = ?",
        list(updates.values()) + [feat_id],
    )
    conn.commit()
    row = dict(conn.execute("SELECT * FROM features WHERE id = ?", (feat_id,)).fetchone())
    conn.execute("UPDATE farms SET updated_at = ? WHERE id = ?", (ts, row["farm_id"]))
    db.log_audit(conn, row["farm_id"], session.get("username"), f"Updated {row['feature_type']}: {row['name']}")
    conn.commit()
    conn.close()
    row["geojson"] = json.loads(row["geojson"])
    row["metadata"] = json.loads(row["metadata_json"]) if row.get("metadata_json") else {}
    return jsonify(row)


@app.delete("/api/features/<feat_id>")
@login_required
def delete_feature(feat_id):
    conn = db.get_conn()
    row = db.row_to_dict(conn.execute("SELECT farm_id, name, feature_type FROM features WHERE id = ?", (feat_id,)).fetchone())
    conn.execute("DELETE FROM features WHERE id = ?", (feat_id,))
    if row:
        db.log_audit(conn, row["farm_id"], session.get("username"), f"Deleted {row['feature_type']}: {row['name']}")
    conn.commit()
    conn.close()
    return jsonify({"deleted": feat_id})


# --- Inspection Photos ---
@app.get("/api/farms/<farm_id>/photos")
@login_required
def list_photos(farm_id):
    feature_id = request.args.get("feature_id")
    zone_id = request.args.get("zone_id")
    conn = db.get_conn()
    if feature_id:
        rows = conn.execute(
            "SELECT * FROM photos WHERE farm_id = ? AND feature_id = ? ORDER BY created_at DESC",
            (farm_id, feature_id),
        ).fetchall()
    elif zone_id:
        rows = conn.execute(
            "SELECT * FROM photos WHERE farm_id = ? AND zone_id = ? ORDER BY created_at DESC",
            (farm_id, zone_id),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT * FROM photos WHERE farm_id = ? ORDER BY created_at DESC",
            (farm_id,),
        ).fetchall()
    conn.close()
    return jsonify([dict(r) for r in rows])


@app.post("/api/farms/<farm_id>/photos")
@login_required
def upload_photo(farm_id):
    data = request.get_json(silent=True) or {}
    if not data.get("data_url"):
        return jsonify({"error": "Missing image data"}), 400
    photo_id = str(uuid.uuid4())
    ts = db.now_iso()
    conn = db.get_conn()
    conn.execute(
        """
        INSERT INTO photos (id, farm_id, feature_id, zone_id, filename, caption, data_url, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            photo_id,
            farm_id,
            data.get("feature_id") or None,
            data.get("zone_id") or None,
            data.get("filename", "photo.jpg"),
            data.get("caption", ""),
            data["data_url"],
            ts,
        ),
    )
    db.log_audit(conn, farm_id, session.get("username"), f"Uploaded photo: {data.get('caption') or data.get('filename', 'photo')}")
    conn.commit()
    row = dict(conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone())
    conn.close()
    return jsonify(row), 201


@app.put("/api/photos/<photo_id>")
@login_required
def update_photo(photo_id):
    data = request.get_json(silent=True) or {}
    conn = db.get_conn()
    row = db.row_to_dict(conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone())
    if not row:
        conn.close()
        return jsonify({"error": "Photo not found"}), 404
    caption = data.get("caption", row.get("caption", ""))
    notes = data.get("notes", row.get("notes", ""))
    conn.execute("UPDATE photos SET caption = ?, notes = ? WHERE id = ?", (caption, notes, photo_id))
    db.log_audit(conn, row["farm_id"], session.get("username"), f"Updated photo notes: {caption or row.get('filename', 'photo')}")
    conn.commit()
    updated = dict(conn.execute("SELECT * FROM photos WHERE id = ?", (photo_id,)).fetchone())
    conn.close()
    return jsonify(updated)


@app.delete("/api/photos/<photo_id>")
@login_required
def delete_photo(photo_id):
    conn = db.get_conn()
    conn.execute("DELETE FROM photos WHERE id = ?", (photo_id,))
    conn.commit()
    conn.close()
    return jsonify({"deleted": photo_id})


# --- Policy Snapshots & Audit Log ---
@app.get("/api/farms/<farm_id>/snapshots")
@login_required
def list_snapshots(farm_id):
    conn = db.get_conn()
    rows = [
        dict(r)
        for r in conn.execute(
            "SELECT id, farm_id, label, created_by_name, bundle_json, created_at FROM snapshots WHERE farm_id = ? ORDER BY created_at DESC",
            (farm_id,),
        ).fetchall()
    ]
    conn.close()
    for r in rows:
        r["bundle"] = json.loads(r.pop("bundle_json"))
    return jsonify(rows)


@app.post("/api/farms/<farm_id>/snapshots")
@login_required
def create_snapshot(farm_id):
    data = request.get_json(silent=True) or {}
    label = (data.get("label") or "").strip() or f"Snapshot {db.now_iso()[:10]}"
    bundle = db.get_farm_bundle(farm_id)
    if not bundle:
        return jsonify({"error": "Farm not found"}), 404
    snap_id = str(uuid.uuid4())
    ts = db.now_iso()
    conn = db.get_conn()
    conn.execute(
        "INSERT INTO snapshots (id, farm_id, label, created_by_name, bundle_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        (snap_id, farm_id, label, session.get("username", ""), json.dumps(bundle), ts),
    )
    db.log_audit(conn, farm_id, session.get("username"), f"Saved policy snapshot: {label}")
    conn.commit()
    conn.close()
    return jsonify({"id": snap_id, "farm_id": farm_id, "label": label, "created_by_name": session.get("username", ""), "bundle": bundle, "created_at": ts}), 201


@app.delete("/api/snapshots/<snap_id>")
@login_required
def delete_snapshot(snap_id):
    conn = db.get_conn()
    conn.execute("DELETE FROM snapshots WHERE id = ?", (snap_id,))
    conn.commit()
    conn.close()
    return jsonify({"deleted": snap_id})


@app.get("/api/farms/<farm_id>/audit")
@login_required
def list_audit(farm_id):
    conn = db.get_conn()
    rows = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM audit_logs WHERE farm_id = ? ORDER BY created_at DESC LIMIT 100",
            (farm_id,),
        ).fetchall()
    ]
    conn.close()
    return jsonify(rows)


if __name__ == "__main__":
    ensure_db()
    port = int(os.environ.get("PORT", 8765))
    app.run(host="127.0.0.1", port=port, debug=False)
