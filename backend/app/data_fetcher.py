from datetime import date, timedelta
import httpx
import pandas as pd

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
ENSEMBLE_URL = "https://ensemble-api.open-meteo.com/v1/ensemble"

CORE_FEATURES = [
    "temperature_2m",
    "relative_humidity_2m",
    "dew_point_2m",
    "surface_pressure",
    "precipitation",
    "cloud_cover",
    "wind_speed_10m",
    "wind_direction_10m",
    "shortwave_radiation",
]

MOUNTAIN_FEATURES = [
    "apparent_temperature",
    "freezing_level_height",
    "wind_gusts_10m",
    "cape",
    "weather_code",
]

NWP_MODELS = [
    "best_match",
    "gfs_seamless",
    "gem_seamless",
    "ecmwf_ifs025",
    "icon_seamless",
]


def fetch_era5_history(lat: float, lon: float, years_back: int = 1) -> pd.DataFrame:
    end_date = date.today() - timedelta(days=5)
    start_date = end_date - timedelta(days=365 * years_back)

    params = {
        "latitude": lat,
        "longitude": lon,
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
        "hourly": ",".join(CORE_FEATURES),
        "models": "era5",
        "timezone": "UTC",
    }

    with httpx.Client(timeout=60.0) as client:
        resp = client.get(ARCHIVE_URL, params=params)
        resp.raise_for_status()
        data = resp.json()["hourly"]

    df = pd.DataFrame(data)
    df["time"] = pd.to_datetime(df["time"], utc=True)
    return df.set_index("time").dropna()


def fetch_multimodel_forecast(
    lat: float,
    lon: float,
    forecast_days: int = 4,
    elevation: float | None = None,
) -> tuple[pd.DataFrame, float]:
    params = {
        "latitude": lat,
        "longitude": lon,
        "hourly": ",".join(CORE_FEATURES + MOUNTAIN_FEATURES),
        "models": ",".join(NWP_MODELS),
        "past_days": 1,
        "forecast_days": forecast_days,
        "timezone": "UTC",
    }
    if elevation is not None:
        params["elevation"] = round(elevation)

    with httpx.Client(timeout=30.0) as client:
        resp = client.get(FORECAST_URL, params=params)
        resp.raise_for_status()
        payload = resp.json()

    resolved_elev = float(payload.get("elevation", elevation or 0.0))
    raw_df = pd.DataFrame(payload["hourly"])
    raw_df["time"] = pd.to_datetime(raw_df["time"], utc=True)
    raw_df = raw_df.set_index("time")

    consensus = pd.DataFrame(index=raw_df.index)
    for feature in CORE_FEATURES:
        model_cols = [
            f"{feature}_{m}" for m in NWP_MODELS if f"{feature}_{m}" in raw_df.columns
        ]
        if not model_cols:
            continue
        consensus[feature] = raw_df[model_cols].median(axis=1)
        consensus[f"{feature}_std"] = raw_df[model_cols].std(axis=1).fillna(0.0)

    # Mediana dla odczuwalnej i izotermy 0°C
    for feature in ("apparent_temperature", "freezing_level_height"):
        model_cols = [
            f"{feature}_{m}" for m in NWP_MODELS if f"{feature}_{m}" in raw_df.columns
        ]
        if model_cols:
            consensus[feature] = raw_df[model_cols].median(axis=1).fillna(0.0)
        else:
            consensus[feature] = 0.0

    # Maksimum dla czynników zagrożeń na grani
    for feature in ("wind_gusts_10m", "cape", "weather_code"):
        model_cols = [
            f"{feature}_{m}" for m in NWP_MODELS if f"{feature}_{m}" in raw_df.columns
        ]
        if model_cols:
            consensus[feature] = raw_df[model_cols].max(axis=1).fillna(0.0)
        else:
            consensus[feature] = 0.0

    return consensus.dropna(subset=CORE_FEATURES), resolved_elev


def fetch_ensemble_percentiles(
    lat: float,
    lon: float,
    forecast_days: int = 4,
    elevation: float | None = None,
) -> pd.DataFrame:
    params = {
        "latitude": lat,
        "longitude": lon,
        "hourly": "temperature_2m,precipitation",
        "models": "ecmwf_ifs025,gfs_seamless",
        "forecast_days": forecast_days,
        "timezone": "UTC",
    }
    if elevation is not None:
        params["elevation"] = round(elevation)

    with httpx.Client(timeout=30.0) as client:
        resp = client.get(ENSEMBLE_URL, params=params)
        resp.raise_for_status()
        data = resp.json()["hourly"]

    raw_df = pd.DataFrame(data)
    raw_df["time"] = pd.to_datetime(raw_df["time"], utc=True)
    raw_df = raw_df.set_index("time")

    temp_cols = [c for c in raw_df.columns if c.startswith("temperature_2m")]
    precip_cols = [c for c in raw_df.columns if c.startswith("precipitation")]

    ens = pd.DataFrame(index=raw_df.index)
    ens["temp_p10"] = raw_df[temp_cols].quantile(0.10, axis=1)
    ens["temp_p50"] = raw_df[temp_cols].quantile(0.50, axis=1)
    ens["temp_p90"] = raw_df[temp_cols].quantile(0.90, axis=1)
    ens["ens_rain_prob"] = (raw_df[precip_cols] > 0.1).mean(axis=1) * 100.0
    ens["member_count"] = len(temp_cols)

    return ens.dropna()
