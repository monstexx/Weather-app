import pandas as pd
from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware

from app.data_fetcher import fetch_multimodel_forecast
from app.ml_engine import (
    location_key,
    models_exist,
    predict_multi_horizon,
    train_era5_models,
)

app = FastAPI(title="Weather ML Consensus API", version="0.4.0")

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
    lat: float = Query(40.9995),
    lon: float = Query(-75.1813),
    years_back: int = Query(2, ge=1, le=5),
):
    try:
        metrics = train_era5_models(lat=lat, lon=lon, years_back=years_back)
        return {
            "status": "trained",
            "model_location_key": location_key(lat, lon),
            "metrics": metrics,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.get("/api/forecast")
def get_forecast(
    lat: float = Query(40.9995),
    lon: float = Query(-75.1813),
    city: str = Query("East Stroudsburg"),
):
    try:
        was_cached = models_exist(lat=lat, lon=lon)
        if not was_cached:
            train_era5_models(lat=lat, lon=lon, years_back=2)

        predictions = predict_multi_horizon(lat=lat, lon=lon)
        fc_df = fetch_multimodel_forecast(lat=lat, lon=lon, forecast_days=3)

        now_utc = pd.Timestamp.now(tz="UTC").floor("h")
        upcoming = fc_df[fc_df.index >= now_utc].head(24)

        hourly_24h = [
            {
                "time_utc": ts.isoformat(),
                "temp_c": round(float(row["temperature_2m"]), 1),
                "temp_std_c": round(float(row["temperature_2m_std"]), 2),
                "precipitation_mm": round(float(row["precipitation"]), 2),
                "pressure_hpa": round(float(row["surface_pressure"]), 1),
                "cloud_cover_pct": round(float(row["cloud_cover"]), 0),
                "wind_kmh": round(float(row["wind_speed_10m"]), 1),
            }
            for ts, row in upcoming.iterrows()
        ]

        return {
            "city": city,
            "coordinates": {"lat": lat, "lon": lon},
            "model_location_key": location_key(lat, lon),
            "model_cached": was_cached,
            "predictions": predictions,
            "prediction_6h": predictions["6h"],
            "hourly_24h": hourly_24h,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
