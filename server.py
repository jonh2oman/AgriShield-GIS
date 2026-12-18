import json
import mimetypes
import os
import sys
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

import db

PUBLIC_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "public")
PORT = int(os.environ.get("PORT", 8765))


class GISHandler(BaseHTTPRequestHandler):
    server_version = "AgriShieldGIS/1.0"

    def log_message(self, format, *args):
        sys.stderr.write("[GIS] %s - %s\n" % (self.address_string(), format % args))

    def _send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", 0))
        if length == 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _serve_static(self, rel_path):
        if rel_path == "/" or rel_path == "":
            rel_path = "/index.html"
        safe_path = os.path.normpath(os.path.join(PUBLIC_DIR, rel_path.lstrip("/")))
        if not safe_path.startswith(PUBLIC_DIR) or not os.path.isfile(safe_path):
            self.send_error(404, "Not found")
            return
        mime, _ = mimetypes.guess_type(safe_path)
        with open(safe_path, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            return self._send_json(200, {"ok": True})

        if path == "/api/settings":
            conn = db.get_conn()
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
            conn.close()
            return self._send_json(200, {r["key"]: r["value"] for r in rows})

        if path == "/api/farms":
            conn = db.get_conn()
            rows = conn.execute(
                """
                SELECT f.*,
                       (SELECT COUNT(*) FROM features WHERE farm_id = f.id AND feature_type = 'building') AS building_count,
                       (SELECT COUNT(*) FROM features WHERE farm_id = f.id AND feature_type = 'field') AS field_count,
                       (SELECT COUNT(*) FROM zones WHERE farm_id = f.id) AS zone_count
                FROM farms f
                ORDER BY f.updated_at DESC
                """
            ).fetchall()
            conn.close()
            return self._send_json(200, [dict(r) for r in rows])

        if path.startswith("/api/farms/"):
            parts = [p for p in path.split("/") if p]
            if len(parts) == 3:
                farm_id = parts[2]
                bundle = db.get_farm_bundle(farm_id)
                if not bundle:
                    return self._send_json(404, {"error": "Farm not found"})
                return self._send_json(200, bundle)

        return self._serve_static(path)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path
        try:
            data = self._read_json()
        except Exception as e:
            return self._send_json(400, {"error": f"Invalid JSON: {e}"})

        if path == "/api/farms":
            farm_id = str(uuid.uuid4())
            ts = db.now_iso()
            conn = db.get_conn()
            conn.execute(
                """
                INSERT INTO farms (id, name, policy_number, farm_type, insured_name, address,
                                   center_lat, center_lng, zoom, notes, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    farm_id,
                    data.get("name", "Untitled Farm"),
                    data.get("policy_number", ""),
                    data.get("farm_type", "Row Crop"),
                    data.get("insured_name", ""),
                    data.get("address", ""),
                    float(data.get("center_lat", 41.9779)),
                    float(data.get("center_lng", -93.6253)),
                    int(data.get("zoom", 16)),
                    data.get("notes", ""),
                    ts,
                    ts,
                ),
            )
            conn.commit()
            conn.close()
            return self._send_json(201, db.get_farm_bundle(farm_id))

        parts = [p for p in path.split("/") if p]
        # /api/farms/<farm_id>/zones
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "farms" and parts[3] == "zones":
            farm_id = parts[2]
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
            conn.commit()
            row = dict(conn.execute("SELECT * FROM zones WHERE id = ?", (zone_id,)).fetchone())
            conn.close()
            row["geojson"] = json.loads(row["geojson"])
            row["visible"] = bool(row["visible"])
            return self._send_json(201, row)

        # /api/farms/<farm_id>/features
        if len(parts) == 4 and parts[0] == "api" and parts[1] == "farms" and parts[3] == "features":
            farm_id = parts[2]
            feat_id = str(uuid.uuid4())
            ts = db.now_iso()
            conn = db.get_conn()
            conn.execute(
                """
                INSERT INTO features (id, farm_id, zone_id, feature_type, name, subtype,
                                      insured_value, construction_type, roof_type, year_built,
                                      irrigation, notes, color, geojson, area_sqm, perimeter_m, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                    data.get("notes", ""),
                    data.get("color", "#3b82f6"),
                    json.dumps(data["geojson"]),
                    float(data.get("area_sqm", 0) or 0),
                    float(data.get("perimeter_m", 0) or 0),
                    ts,
                ),
            )
            conn.execute("UPDATE farms SET updated_at = ? WHERE id = ?", (ts, farm_id))
            conn.commit()
            row = dict(conn.execute("SELECT * FROM features WHERE id = ?", (feat_id,)).fetchone())
            conn.close()
            row["geojson"] = json.loads(row["geojson"])
            return self._send_json(201, row)

        return self._send_json(404, {"error": "Endpoint not found"})

    def do_PUT(self):
        parsed = urlparse(self.path)
        path = parsed.path
        try:
            data = self._read_json()
        except Exception as e:
            return self._send_json(400, {"error": f"Invalid JSON: {e}"})

        if path == "/api/settings":
            conn = db.get_conn()
            for k, v in data.items():
                conn.execute(
                    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (k, str(v)),
                )
            conn.commit()
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
            conn.close()
            return self._send_json(200, {r["key"]: r["value"] for r in rows})

        parts = [p for p in path.split("/") if p]
        ts = db.now_iso()

        # /api/farms/<farm_id>
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "farms":
            farm_id = parts[2]
            allowed = [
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
                return self._send_json(400, {"error": "No valid fields"})
            updates["updated_at"] = ts
            set_clause = ", ".join(f"{k} = ?" for k in updates)
            conn = db.get_conn()
            conn.execute(
                f"UPDATE farms SET {set_clause} WHERE id = ?",
                list(updates.values()) + [farm_id],
            )
            conn.commit()
            conn.close()
            return self._send_json(200, db.get_farm_bundle(farm_id))

        # /api/zones/<zone_id>
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "zones":
            zone_id = parts[2]
            allowed = [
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
                return self._send_json(400, {"error": "No valid fields"})
            set_clause = ", ".join(f"{k} = ?" for k in updates)
            conn = db.get_conn()
            conn.execute(
                f"UPDATE zones SET {set_clause} WHERE id = ?",
                list(updates.values()) + [zone_id],
            )
            conn.commit()
            row = dict(conn.execute("SELECT * FROM zones WHERE id = ?", (zone_id,)).fetchone())
            conn.execute("UPDATE farms SET updated_at = ? WHERE id = ?", (ts, row["farm_id"]))
            conn.commit()
            conn.close()
            row["geojson"] = json.loads(row["geojson"])
            row["visible"] = bool(row["visible"])
            return self._send_json(200, row)

        # /api/features/<feat_id>
        if len(parts) == 3 and parts[0] == "api" and parts[1] == "features":
            feat_id = parts[2]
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
                    else:
                        updates[k] = data[k]
            if not updates:
                return self._send_json(400, {"error": "No valid fields"})
            set_clause = ", ".join(f"{k} = ?" for k in updates)
            conn = db.get_conn()
            conn.execute(
                f"UPDATE features SET {set_clause} WHERE id = ?",
                list(updates.values()) + [feat_id],
            )
            conn.commit()
            row = dict(conn.execute("SELECT * FROM features WHERE id = ?", (feat_id,)).fetchone())
            conn.execute("UPDATE farms SET updated_at = ? WHERE id = ?", (ts, row["farm_id"]))
            conn.commit()
            conn.close()
            row["geojson"] = json.loads(row["geojson"])
            return self._send_json(200, row)

        return self._send_json(404, {"error": "Endpoint not found"})

    def do_DELETE(self):
        parsed = urlparse(self.path)
        parts = [p for p in parsed.path.split("/") if p]
        conn = db.get_conn()

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "farms":
            conn.execute("DELETE FROM farms WHERE id = ?", (parts[2],))
            conn.commit()
            conn.close()
            return self._send_json(200, {"deleted": parts[2]})

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "zones":
            conn.execute("DELETE FROM zones WHERE id = ?", (parts[2],))
            conn.commit()
            conn.close()
            return self._send_json(200, {"deleted": parts[2]})

        if len(parts) == 3 and parts[0] == "api" and parts[1] == "features":
            conn.execute("DELETE FROM features WHERE id = ?", (parts[2],))
            conn.commit()
            conn.close()
            return self._send_json(200, {"deleted": parts[2]})

        conn.close()
        return self._send_json(404, {"error": "Endpoint not found"})


def main():
    db.init_db()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), GISHandler)
    print(f"AgriShield GIS running at http://127.0.0.1:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
