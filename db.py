import json
import os
import sqlite3
import uuid
from datetime import datetime, timezone

try:
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "farms.db")


def is_mysql():
    engine = os.environ.get("DB_ENGINE", "").strip().lower()
    if engine == "mysql":
        return True
    if engine == "sqlite":
        return False
    return bool(os.environ.get("MYSQL_HOST") and os.environ.get("MYSQL_DATABASE"))


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def log_audit(conn, farm_id, username, action):
    conn.execute(
        "INSERT INTO audit_logs (id, farm_id, username, action, created_at) VALUES (?, ?, ?, ?, ?)",
        (str(uuid.uuid4()), farm_id, username or "system", action[:255], now_iso()),
    )


class DBConnection:
    """Unified thin wrapper over SQLite and PyMySQL using `?` placeholders."""

    def __init__(self):
        self.mysql = is_mysql()
        if self.mysql:
            import pymysql
            import pymysql.cursors

            self.conn = pymysql.connect(
                host=os.environ.get("MYSQL_HOST", "localhost"),
                port=int(os.environ.get("MYSQL_PORT", 3306)),
                user=os.environ.get("MYSQL_USER", ""),
                password=os.environ.get("MYSQL_PASSWORD", ""),
                database=os.environ.get("MYSQL_DATABASE", ""),
                charset="utf8mb4",
                cursorclass=pymysql.cursors.DictCursor,
                autocommit=False,
            )
        else:
            self.conn = sqlite3.connect(DB_PATH, check_same_thread=False)
            self.conn.row_factory = sqlite3.Row
            self.conn.execute("PRAGMA foreign_keys = ON")

    def _prep(self, sql):
        if self.mysql:
            return sql.replace("?", "%s")
        return sql

    def execute(self, sql, params=()):
        cur = self.conn.cursor()
        cur.execute(self._prep(sql), params)
        return cur

    def commit(self):
        self.conn.commit()

    def close(self):
        self.conn.close()


def get_conn():
    return DBConnection()


def row_to_dict(row):
    if row is None:
        return None
    return dict(row)


def init_db():
    conn = get_conn()
    mysql = conn.mysql

    text_type = "LONGTEXT" if mysql else "TEXT"
    engine_suffix = " ENGINE=InnoDB DEFAULT CHARSET=utf8mb4" if mysql else ""

    statements = [
        f"""
        CREATE TABLE IF NOT EXISTS users (
            id VARCHAR(36) PRIMARY KEY,
            username VARCHAR(191) NOT NULL UNIQUE,
            email VARCHAR(191) DEFAULT '',
            password_hash VARCHAR(255) NOT NULL,
            role VARCHAR(32) NOT NULL DEFAULT 'underwriter',
            totp_secret VARCHAR(64) DEFAULT '',
            totp_enabled INT NOT NULL DEFAULT 0,
            preferences_json {text_type},
            created_at VARCHAR(64) NOT NULL
        ){engine_suffix}
        """,
        f"""
        CREATE TABLE IF NOT EXISTS farms (
            id VARCHAR(36) PRIMARY KEY,
            work_order_id VARCHAR(64) DEFAULT '',
            name VARCHAR(255) NOT NULL,
            policy_number VARCHAR(128) DEFAULT '',
            farm_type VARCHAR(128) DEFAULT 'Row Crop',
            insured_name VARCHAR(255) DEFAULT '',
            address VARCHAR(255) DEFAULT '',
            center_lat DOUBLE DEFAULT 41.9779,
            center_lng DOUBLE DEFAULT -93.6253,
            zoom INT DEFAULT 16,
            notes {text_type},
            created_by VARCHAR(36) DEFAULT NULL,
            created_at VARCHAR(64) NOT NULL,
            updated_at VARCHAR(64) NOT NULL
        ){engine_suffix}
        """,
        f"""
        CREATE TABLE IF NOT EXISTS zones (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            name VARCHAR(255) NOT NULL,
            zone_type VARCHAR(128) DEFAULT 'Primary Coverage',
            risk_tier VARCHAR(64) DEFAULT 'Low',
            color VARCHAR(32) DEFAULT '#f59e0b',
            fill_opacity DOUBLE DEFAULT 0.22,
            visible INT DEFAULT 1,
            coverage_limit DOUBLE DEFAULT 0,
            deductible DOUBLE DEFAULT 0,
            notes {text_type},
            geojson {text_type} NOT NULL,
            area_sqm DOUBLE DEFAULT 0,
            perimeter_m DOUBLE DEFAULT 0,
            created_at VARCHAR(64) NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE
        ){engine_suffix}
        """,
        f"""
        CREATE TABLE IF NOT EXISTS features (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            zone_id VARCHAR(36) DEFAULT NULL,
            feature_type VARCHAR(64) NOT NULL,
            name VARCHAR(255) NOT NULL,
            subtype VARCHAR(128) DEFAULT '',
            insured_value DOUBLE DEFAULT 0,
            construction_type VARCHAR(128) DEFAULT '',
            roof_type VARCHAR(128) DEFAULT '',
            year_built VARCHAR(32) DEFAULT '',
            irrigation VARCHAR(128) DEFAULT '',
            capacity VARCHAR(128) DEFAULT '',
            silo_height VARCHAR(64) DEFAULT '',
            metadata_json {text_type},
            notes {text_type},
            color VARCHAR(32) DEFAULT '#3b82f6',
            geojson {text_type} NOT NULL,
            area_sqm DOUBLE DEFAULT 0,
            perimeter_m DOUBLE DEFAULT 0,
            created_at VARCHAR(64) NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE,
            FOREIGN KEY (zone_id) REFERENCES zones(id) ON DELETE SET NULL
        ){engine_suffix}
        """,
        f"""
        CREATE TABLE IF NOT EXISTS settings (
            `key` VARCHAR(64) PRIMARY KEY,
            `value` {text_type} NOT NULL
        ){engine_suffix}
        """,
        f"""
        CREATE TABLE IF NOT EXISTS photos (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            feature_id VARCHAR(36) DEFAULT NULL,
            zone_id VARCHAR(36) DEFAULT NULL,
            filename VARCHAR(255) DEFAULT '',
            caption VARCHAR(255) DEFAULT '',
            notes {text_type},
            data_url {text_type} NOT NULL,
            created_at VARCHAR(64) NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE
        ){engine_suffix}
        """,
        f"""
        CREATE TABLE IF NOT EXISTS snapshots (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            label VARCHAR(255) NOT NULL,
            created_by_name VARCHAR(191) DEFAULT '',
            bundle_json {text_type} NOT NULL,
            created_at VARCHAR(64) NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE
        ){engine_suffix}
        """,
        f"""
        CREATE TABLE IF NOT EXISTS audit_logs (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            username VARCHAR(191) DEFAULT '',
            action VARCHAR(255) NOT NULL,
            created_at VARCHAR(64) NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE
        ){engine_suffix}
        """,
        f"""
        CREATE TABLE IF NOT EXISTS login_attempts (
            ip VARCHAR(64) PRIMARY KEY,
            attempts INT NOT NULL DEFAULT 0,
            locked_until INT NOT NULL DEFAULT 0
        ){engine_suffix}
        """,
        f"""
        CREATE TABLE IF NOT EXISTS farm_shares (
            id VARCHAR(36) PRIMARY KEY,
            farm_id VARCHAR(36) NOT NULL,
            shared_with_user_id VARCHAR(36) NOT NULL,
            permission VARCHAR(16) NOT NULL DEFAULT 'view',
            created_at VARCHAR(64) NOT NULL,
            UNIQUE (farm_id, shared_with_user_id),
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE,
            FOREIGN KEY (shared_with_user_id) REFERENCES users(id) ON DELETE CASCADE
        ){engine_suffix}
        """,
    ]

    for stmt in statements:
        conn.execute(stmt)

    # Safe migrations for existing databases
    for col_def in ["capacity VARCHAR(128) DEFAULT ''", "silo_height VARCHAR(64) DEFAULT ''", f"metadata_json {text_type}"]:
        try:
            conn.execute(f"ALTER TABLE features ADD COLUMN {col_def}")
        except Exception:
            pass
    for col_def in ["totp_secret VARCHAR(64) DEFAULT ''", "totp_enabled INT NOT NULL DEFAULT 0"]:
        try:
            conn.execute(f"ALTER TABLE users ADD COLUMN {col_def}")
        except Exception:
            pass
    try:
        conn.execute(f"ALTER TABLE users ADD COLUMN preferences_json {text_type}")
    except Exception:
        pass
    try:
        conn.execute("ALTER TABLE farms ADD COLUMN work_order_id VARCHAR(64) DEFAULT ''")
    except Exception:
        pass
    try:
        conn.execute(f"ALTER TABLE photos ADD COLUMN notes {text_type}")
    except Exception:
        pass

    defaults = {
        "units": "both",
        "base_layer": "google_sat",
        "native_zoom_cap": "auto",
        "mapbox_token": "",
        "google_key": "",
        "custom_xyz_url": "",
    }
    for k, v in defaults.items():
        if mysql:
            conn.execute(
                "INSERT IGNORE INTO settings (`key`, `value`) VALUES (?, ?)",
                (k, v),
            )
        else:
            conn.execute(
                "INSERT OR IGNORE INTO settings (`key`, `value`) VALUES (?, ?)",
                (k, v),
            )

    row = conn.execute("SELECT COUNT(*) AS cnt FROM farms").fetchone()
    count = row["cnt"] if isinstance(row, dict) else row[0]
    if count == 0:
        _seed_sample_farm(conn)

    conn.commit()
    conn.close()


def _seed_sample_farm(conn):
    farm_id = str(uuid.uuid4())
    ts = now_iso()
    conn.execute(
        """
        INSERT INTO farms (id, name, policy_number, farm_type, insured_name, address,
                           center_lat, center_lng, zoom, notes, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            farm_id,
            "Heartland Heritage Farm (Sample)",
            "AG-2026-04182",
            "Row Crop",
            "Miller Family Farms LLC",
            "Story County, IA",
            42.0205,
            -93.7445,
            16,
            "Sample farm demonstrating buildings, fields, and underwriting zones. Edit or create your own farm anytime.",
            ts,
            ts,
        ),
    )

    zone1_id = str(uuid.uuid4())
    zone1_geo = {
        "type": "Feature",
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [
                [
                    [-93.7485, 42.0228],
                    [-93.7410, 42.0228],
                    [-93.7410, 42.0182],
                    [-93.7485, 42.0182],
                    [-93.7485, 42.0228],
                ]
            ],
        },
    }
    conn.execute(
        """
        INSERT INTO zones (id, farm_id, name, zone_type, risk_tier, color, fill_opacity,
                           visible, coverage_limit, deductible, notes, geojson, area_sqm, perimeter_m, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            zone1_id,
            farm_id,
            "Zone A - Primary Farmstead & North Fields",
            "Primary Coverage",
            "Low",
            "#10b981",
            0.18,
            1,
            2500000,
            10000,
            "Standard multi-peril crop & farmstead property coverage.",
            json.dumps(zone1_geo),
            317600.0,
            2260.0,
            ts,
        ),
    )

    zone2_id = str(uuid.uuid4())
    zone2_geo = {
        "type": "Feature",
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [
                [
                    [-93.7485, 42.0182],
                    [-93.7410, 42.0182],
                    [-93.7410, 42.0160],
                    [-93.7485, 42.0160],
                    [-93.7485, 42.0182],
                ]
            ],
        },
    }
    conn.execute(
        """
        INSERT INTO zones (id, farm_id, name, zone_type, risk_tier, color, fill_opacity,
                           visible, coverage_limit, deductible, notes, geojson, area_sqm, perimeter_m, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            zone2_id,
            farm_id,
            "Zone B - Lowland Floodplain Buffer",
            "High Risk / Flood",
            "High",
            "#ef4444",
            0.25,
            1,
            450000,
            25000,
            "Lower elevation drainage area; elevated water-damage deductible.",
            json.dumps(zone2_geo),
            151800.0,
            1730.0,
            ts,
        ),
    )

    bldg_geo = {
        "type": "Feature",
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [
                [
                    [-93.7453, 42.0209],
                    [-93.7446, 42.0209],
                    [-93.7446, 42.0205],
                    [-93.7453, 42.0205],
                    [-93.7453, 42.0209],
                ]
            ],
        },
    }
    conn.execute(
        """
        INSERT INTO features (id, farm_id, zone_id, feature_type, name, subtype, insured_value,
                              construction_type, roof_type, year_built, irrigation, notes,
                              color, geojson, area_sqm, perimeter_m, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            str(uuid.uuid4()),
            farm_id,
            zone1_id,
            "building",
            "Main Equipment & Grain Barn",
            "Machine Shed",
            425000,
            "Steel Frame",
            "Standing Seam Metal",
            "2018",
            "",
            "Houses combine, tractors, and grain handling controls.",
            "#3b82f6",
            json.dumps(bldg_geo),
            2580.0,
            205.0,
            ts,
        ),
    )

    field_geo = {
        "type": "Feature",
        "properties": {},
        "geometry": {
            "type": "Polygon",
            "coordinates": [
                [
                    [-93.7480, 42.0225],
                    [-93.7456, 42.0225],
                    [-93.7456, 42.0190],
                    [-93.7480, 42.0190],
                    [-93.7480, 42.0225],
                ]
            ],
        },
    }
    conn.execute(
        """
        INSERT INTO features (id, farm_id, zone_id, feature_type, name, subtype, insured_value,
                              construction_type, roof_type, year_built, irrigation, notes,
                              color, geojson, area_sqm, perimeter_m, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            str(uuid.uuid4()),
            farm_id,
            zone1_id,
            "field",
            "North-West Corn Parcel",
            "Corn",
            185000,
            "",
            "",
            "",
            "Center Pivot",
            "Tile-drained loam; 210 bu/ac APH yield.",
            "#22c55e",
            json.dumps(field_geo),
            77200.0,
            1180.0,
            ts,
        ),
    )


def get_farm_bundle(farm_id):
    conn = get_conn()
    farm = row_to_dict(
        conn.execute("SELECT * FROM farms WHERE id = ?", (farm_id,)).fetchone()
    )
    if not farm:
        conn.close()
        return None
    zones = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM zones WHERE farm_id = ? ORDER BY created_at ASC",
            (farm_id,),
        ).fetchall()
    ]
    for z in zones:
        z["geojson"] = json.loads(z["geojson"])
        z["visible"] = bool(z["visible"])
    features = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM features WHERE farm_id = ? ORDER BY created_at ASC",
            (farm_id,),
        ).fetchall()
    ]
    for f in features:
        f["geojson"] = json.loads(f["geojson"])
        f["metadata"] = json.loads(f["metadata_json"]) if f.get("metadata_json") else {}
    conn.close()
    farm["zones"] = zones
    farm["features"] = features
    return farm
