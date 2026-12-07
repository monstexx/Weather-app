import pandas as pd
from fastapi import BackgroundTasks, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from app.alerts import detect_weather_alerts
from app.data_fetcher import fetch_multimodel_forecast
from app.ml_engine import (
    location_key,
    models_exist,
    predict_multi_horizon,
    train_era5_models,
)

app = FastAPI(title="Summit Weather ML API", version="0.7.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/retrain")
def retrain(
    background_tasks: BackgroundTasks,
    lat: float = Query(49.1795),
    lon: float = Query(20.0881),
    years_back: int = Query(1, ge=1, le=2),
):
    background_tasks.add_task(train_era5_models, lat, lon, years_back)
    return {
        "status": "training_started",
        "model_location_key": location_key(lat, lon),
    }


@app.get("/api/forecast")
def get_forecast(
    background_tasks: BackgroundTasks,
    lat: float = Query(49.1795),
    lon: float = Query(20.0881),
    city: str = Query("Rysy"),
    elevation: float | None = Query(None, description="Wysokość szczytu w m n.p.m."),
):
    try:
        was_cached = models_exist(lat=lat, lon=lon)
        if not was_cached:
            background_tasks.add_task(train_era5_models, lat, lon, 1)

        predictions = predict_multi_horizon(lat=lat, lon=lon, elevation=elevation)
        fc_df, resolved_elev = fetch_multimodel_forecast(
            lat=lat, lon=lon, forecast_days=3, elevation=elevation
        )

        now_utc = pd.Timestamp.now(tz="UTC").floor("h")
        upcoming = fc_df[fc_df.index >= now_utc].head(24)
        alerts = detect_weather_alerts(upcoming, elevation_m=resolved_elev)

        hourly_24h = [
            {
                "time_utc": ts.isoformat(),
                "temp_c": round(float(row["temperature_2m"]), 1),
                "wind_chill_c": round(float(row["apparent_temperature"]), 1),
                "temp_std_c": round(float(row["temperature_2m_std"]), 2),
                "precipitation_mm": round(float(row["precipitation"]), 2),
                "pressure_hpa": round(float(row["surface_pressure"]), 1),
                "cloud_cover_pct": round(float(row["cloud_cover"]), 0),
                "wind_kmh": round(float(row["wind_speed_10m"]), 1),
                "wind_gusts_kmh": round(float(row["wind_gusts_10m"]), 1),
                "freezing_level_m": round(float(row["freezing_level_height"]), 0),
            }
            for ts, row in upcoming.iterrows()
        ]

        return {
            "city": city,
            "elevation_m": round(resolved_elev),
            "coordinates": {"lat": lat, "lon": lon},
            "model_location_key": location_key(lat, lon),
            "model_cached": was_cached,
            "alerts": alerts,
            "predictions": predictions,
            "prediction_6h": predictions["6h"],
            "hourly_24h": hourly_24h,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))

from pathlib import Path
from fastapi.staticfiles import StaticFiles

if Path("static").exists():
    app.mount("/", StaticFiles(directory="static", html=True), name="static")
