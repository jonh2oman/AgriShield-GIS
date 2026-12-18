# AgriShield GIS — Farm Underwriting & Parcel Mapping

A local-first GIS web application for farm insurance underwriting, backed by SQLite (`farms.db`) for automatic persistence between loads.

## Features
- **High-Res Satellite Imagery**: Google Satellite (deepest zoom), Bing Aerial, Esri World Imagery, Esri Clarity, USGS NAIP, OpenStreetMap, plus optional Mapbox / Custom XYZ tile URLs.
- **Overzoom Cap**: Lock max native tile zoom (e.g., Zoom 17 for rural Esri areas) so Leaflet smoothly scales tiles up to Zoom 22 without placeholder errors.
- **Farm Identification**: Track Farm Name, Farm Type, Policy/Account #, Insured Name, Location, and Underwriting Notes.
- **Drawing & Editing**: Draw and edit polygons for **Buildings**, **Fields**, **Underwriting Zones**, and **Property Borders** with snapping and live measurements.
- **Dual Units**: Toggle between **Both**, **Imperial**, and **Metric** (`sq ft` / `m²` for buildings; `ac` / `ha` for fields, borders, and underwriting zones).
- **Identifiable Underwriting Zone Layers**: Each zone has its own visibility toggle, color, risk tier, coverage limit, and deductible.
- **Layer-Filtered Exports**: Export **Printable Underwriting Reports (PDF)**, **PNG Map Images**, or **GeoJSON** with per-layer and per-zone selection.

## Quick Start
```bash
python3 server.py
```
Then open **http://127.0.0.1:8765** in your browser. All farms, buildings, fields, and underwriting zones are automatically saved to `farms.db`.
