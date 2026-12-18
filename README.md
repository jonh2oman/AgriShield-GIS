# AgriShield GIS — Farm Underwriting & Parcel Mapping

A GIS web application for farm insurance underwriting with user authentication, MySQL (cPanel) or SQLite (local) persistence, high-res satellite imagery, polygon drawing/editing, and layer-filtered exports.

## Features
- **User Accounts & Role-Based Login**: Secure password hashing (`werkzeug.security`), signed session cookies, first-run admin setup, and an Admin User Management panel.
- **High-Res Satellite Imagery**: Google Satellite (deepest zoom), Bing Aerial, Esri World Imagery, Esri Clarity, USGS NAIP, OpenStreetMap, plus optional Mapbox / Custom XYZ tile URLs.
- **Overzoom Cap**: Lock max native tile zoom (e.g., Zoom 17 for rural Esri areas) so Leaflet smoothly scales tiles up to Zoom 22 without placeholder errors.
- **Farm Identification**: Track Farm Name, Farm Type, Policy/Account #, Insured Name, Location, and Underwriting Notes.
- **Drawing & Editing**: Draw and edit polygons for **Buildings**, **Fields**, **Underwriting Zones**, and **Property Borders** with snapping and live measurements.
- **Dual Units**: Toggle between **Both**, **Imperial**, and **Metric** (`sq ft` / `m²` for buildings; `ac` / `ha` for fields, borders, and underwriting zones).
- **Identifiable Underwriting Zone Layers**: Each zone has its own visibility toggle, color, risk tier, coverage limit, and deductible.
- **Layer-Filtered Exports**: Export **Printable Underwriting Reports (PDF)**, **PNG Map Images**, or **GeoJSON** with per-layer and per-zone selection.

## Deploying to cPanel (Setup Python App + MySQL)
1. **Create a MySQL Database & User** in cPanel → *MySQL Databases*, and grant `ALL PRIVILEGES` to the user.
2. **Upload or Git-clone** this repo into your cPanel app folder (e.g. `/home/username/agrishield-gis`).
3. **Create `.env`** in the app root (copy `.env.example`) with your MySQL credentials and a strong `SECRET_KEY`.
4. In cPanel → **Setup Python App**:
   - Python version: `3.9+` (3.11 or 3.12 recommended)
   - Application root: `agrishield-gis`
   - Application startup file: `passenger_wsgi.py`
   - Application Entry point: `application`
   - Click **Create**, then click **Run Pip Install** on `requirements.txt`.
   - Restart the Python app and visit your URL — on first visit, you'll be prompted to create the primary **Admin** account, and all tables are auto-created in MySQL.

## Local Development
```bash
pip install -r requirements.txt
python3 app.py
```
Runs at **http://127.0.0.1:8765** using local SQLite (`farms.db`) unless `DB_ENGINE=mysql` is set.
