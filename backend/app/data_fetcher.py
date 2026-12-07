from datetime import date, timedelta
import math
import time
import httpx
import pandas as pd

ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
ENSEMBLE_URL = "https://ensemble-api.open-meteo.com/v1/ensemble"
MET_NO_URL = "https://api.met.no/weatherapi/locationforecast/2.0/compact"
MET_NO_HEADERS = {"User-Agent": "SummitMLWeather/1.0 github.com/monstexx/Weather-app"}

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

# 2 najmocniejsze komplementarne modele zamiast 5 -> 60% mniejsze zużycie limitu API
NWP_MODELS = ["best_match", "ecmwf_ifs025"]

# Prosty cache w pamięci (TTL = 15 minut) chroniący przed limitem 429
_FORECAST_CACHE: dict[str, tuple[float, pd.DataFrame, float, str]] = {}
CACHE_TTL_SEC = 900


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


def _fetch_from_met_no(lat: float, lon: float, elevation: float | None = None) -> tuple[pd.DataFrame, float]:
    """Zapasowe źródło górskie: MET Norway (Yr.no) z natywną wysokością szczytu."""
    params = {"lat": round(lat, 4), "lon": round(lon, 4)}
    if elevation is not None:
        params["altitude"] = int(round(elevation))

    with httpx.Client(timeout=25.0, headers=MET_NO_HEADERS) as client:
        resp = client.get(MET_NO_URL, params=params)
        resp.raise_for_status()
        payload = resp.json()

    coords = payload.get("geometry", {}).get("coordinates", [])
    resolved_elev = float(coords[2]) if len(coords) >= 3 else float(elevation or 0.0)

    rows = []
    for item in payload["properties"]["timeseries"]:
        ts = item["time"]
        inst = item["data"]["instant"]["details"]
        next1 = item["data"].get("next_1_hours", {}).get("details", {})
        next6 = item["data"].get("next_6_hours", {}).get("details", {})

        temp = float(inst.get("air_temperature", 0.0))
        rh = float(inst.get("relative_humidity", 70.0))
        pressure = float(inst.get("air_pressure_at_sea_level", 1013.0))
        clouds = float(inst.get("cloud_area_fraction", 50.0))
        wind_kmh = float(inst.get("wind_speed", 0.0)) * 3.6
        wind_dir = float(inst.get("wind_from_direction", 0.0))
        precip = float(next1.get("precipitation_amount", next6.get("precipitation_amount", 0.0) / 6.0))

        dew_point = temp - ((100.0 - rh) / 5.0)
        if temp <= 10.0 and wind_kmh > 4.8:
            wind_chill = 13.12 + 0.6215 * temp - 11.37 * (wind_kmh ** 0.16) + 0.3965 * temp * (wind_kmh ** 0.16)
        else:
            wind_chill = temp

        # Szacowana wysokość izotermy 0°C (gradient 6.5°C / 1000 m)
        freezing_lvl = max(0.0, resolved_elev + (temp / 0.0065))

        rows.append(
            {
                "time": ts,
                "temperature_2m": temp,
                "temperature_2m_std": 1.1,
                "relative_humidity_2m": rh,
                "dew_point_2m": dew_point,
                "surface_pressure": pressure,
                "precipitation": precip,
                "cloud_cover": clouds,
                "wind_speed_10m": wind_kmh,
                "wind_direction_10m": wind_dir,
                "shortwave_radiation": 0.0,
                "apparent_temperature": wind_chill,
                "freezing_level_height": freezing_lvl,
                "wind_gusts_10m": wind_kmh * 1.45,
                "cape": 0.0,
                "weather_code": 0.0,
            }
        )

    df = pd.DataFrame(rows)
    df["time"] = pd.to_datetime(df["time"], utc=True)
    df = df.set_index("time").resample("1h").interpolate(method="linear")
    return df.dropna(subset=CORE_FEATURES), resolved_elev


def fetch_multimodel_forecast(
    lat: float,
    lon: float,
    forecast_days: int = 4,
    elevation: float | None = None,
) -> tuple[pd.DataFrame, float]:
    cache_key = f"{round(lat, 2)}_{round(lon, 2)}_{round(elevation or -1)}"
    now_ts = time.time()
    if cache_key in _FORECAST_CACHE:
        saved_ts, cached_df, cached_elev, _ = _FORECAST_CACHE[cache_key]
        if now_ts - saved_ts < CACHE_TTL_SEC:
            return cached_df.copy(), cached_elev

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

    try:
        with httpx.Client(timeout=20.0) as client:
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
            consensus[f"{feature}_std"] = raw_df[model_cols].std(axis=1).fillna(0.8)

        for feature in ("apparent_temperature", "freezing_level_height"):
            model_cols = [
                f"{feature}_{m}" for m in NWP_MODELS if f"{feature}_{m}" in raw_df.columns
            ]
            consensus[feature] = raw_df[model_cols].median(axis=1).fillna(0.0) if model_cols else 0.0

        for feature in ("wind_gusts_10m", "cape", "weather_code"):
            model_cols = [
                f"{feature}_{m}" for m in NWP_MODELS if f"{feature}_{m}" in raw_df.columns
            ]
            consensus[feature] = raw_df[model_cols].max(axis=1).fillna(0.0) if model_cols else 0.0

        result_df = consensus.dropna(subset=CORE_FEATURES)
        _FORECAST_CACHE[cache_key] = (now_ts, result_df, resolved_elev, "open-meteo")
        return result_df.copy(), resolved_elev

    except Exception:
        # Automatyczny fallback do MET Norway (Yr.no) przy błędzie 429 lub timeout!
        result_df, resolved_elev = _fetch_from_met_no(lat, lon, elevation=elevation)
        _FORECAST_CACHE[cache_key] = (now_ts, result_df, resolved_elev, "met-no")
        return result_df.copy(), resolved_elev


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
        "models": "ecmwf_ifs025",
        "forecast_days": forecast_days,
        "timezone": "UTC",
    }
    if elevation is not None:
        params["elevation"] = round(elevation)

    with httpx.Client(timeout=15.0) as client:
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
