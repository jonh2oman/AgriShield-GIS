import json
import os
import sqlite3
import uuid
from datetime import datetime, timezone

DB_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "farms.db")


def get_conn():
    conn = sqlite3.connect(DB_PATH, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def init_db():
    conn = get_conn()
    cur = conn.cursor()

    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS farms (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            policy_number TEXT DEFAULT '',
            farm_type TEXT DEFAULT 'Row Crop',
            insured_name TEXT DEFAULT '',
            address TEXT DEFAULT '',
            center_lat REAL DEFAULT 41.9779,
            center_lng REAL DEFAULT -93.6253,
            zoom INTEGER DEFAULT 16,
            notes TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS zones (
            id TEXT PRIMARY KEY,
            farm_id TEXT NOT NULL,
            name TEXT NOT NULL,
            zone_type TEXT DEFAULT 'Primary Coverage',
            risk_tier TEXT DEFAULT 'Low',
            color TEXT DEFAULT '#f59e0b',
            fill_opacity REAL DEFAULT 0.22,
            visible INTEGER DEFAULT 1,
            coverage_limit REAL DEFAULT 0,
            deductible REAL DEFAULT 0,
            notes TEXT DEFAULT '',
            geojson TEXT NOT NULL,
            area_sqm REAL DEFAULT 0,
            perimeter_m REAL DEFAULT 0,
            created_at TEXT NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS features (
            id TEXT PRIMARY KEY,
            farm_id TEXT NOT NULL,
            zone_id TEXT DEFAULT NULL,
            feature_type TEXT NOT NULL,
            name TEXT NOT NULL,
            subtype TEXT DEFAULT '',
            insured_value REAL DEFAULT 0,
            construction_type TEXT DEFAULT '',
            roof_type TEXT DEFAULT '',
            year_built TEXT DEFAULT '',
            irrigation TEXT DEFAULT '',
            notes TEXT DEFAULT '',
            color TEXT DEFAULT '#3b82f6',
            geojson TEXT NOT NULL,
            area_sqm REAL DEFAULT 0,
            perimeter_m REAL DEFAULT 0,
            created_at TEXT NOT NULL,
            FOREIGN KEY (farm_id) REFERENCES farms(id) ON DELETE CASCADE,
            FOREIGN KEY (zone_id) REFERENCES zones(id) ON DELETE SET NULL
        );

        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );
        """
    )

    # Default settings
    defaults = {
        "units": "both",
        "base_layer": "google_sat",
        "native_zoom_cap": "auto",
        "mapbox_token": "",
        "google_key": "",
        "custom_xyz_url": "",
    }
    for k, v in defaults.items():
        cur.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (k, v)
        )

    # Seed a sample farm if empty so first-time users see a working example
    count = cur.execute("SELECT COUNT(*) FROM farms").fetchone()[0]
    if count == 0:
        _seed_sample_farm(cur)

    conn.commit()
    conn.close()


def _seed_sample_farm(cur):
    farm_id = str(uuid.uuid4())
    ts = now_iso()
    # Real agricultural parcel near Ames, Iowa (high-res Esri + NAIP coverage)
    cur.execute(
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
    cur.execute(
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
    cur.execute(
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

    # Sample building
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
    cur.execute(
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

    # Sample field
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
    cur.execute(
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


def row_to_dict(row):
    return dict(row) if row is not None else None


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
    conn.close()
    farm["zones"] = zones
    farm["features"] = features
    return farm
