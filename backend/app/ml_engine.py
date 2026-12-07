import gc
from pathlib import Path
import joblib
import lightgbm as lgb
import pandas as pd
from sklearn.metrics import mean_absolute_error, roc_auc_score

from app.data_fetcher import (
    fetch_ensemble_percentiles,
    fetch_era5_history,
    fetch_multimodel_forecast,
)
from app.features import FEATURE_LABELS_PL, MODEL_FEATURES, build_physical_features

MODELS_DIR = Path("models")
HORIZONS = [6, 24, 48]
NWP_WEIGHTS = {6: 0.85, 24: 0.75, 48: 0.70}
TRAINING_IN_PROGRESS: set[str] = set()


def location_key(lat: float, lon: float) -> str:
    return f"{round(lat, 1):.1f}_{round(lon, 1):.1f}"


def location_dir(lat: float, lon: float) -> Path:
    return MODELS_DIR / f"loc_{location_key(lat, lon)}"


def models_exist(lat: float, lon: float) -> bool:
    d = location_dir(lat, lon)
    return all(
        (d / f"temp_model_{h}h.joblib").exists()
        and (d / f"rain_model_{h}h.joblib").exists()
        for h in HORIZONS
    )


def train_era5_models(lat: float, lon: float, years_back: int = 1) -> dict:
    """Trenuje lekkie modele LightGBM (+6h/+24h/+48h) zoptymalizowane pod 512 MB RAM."""
    key = location_key(lat, lon)
    if key in TRAINING_IN_PROGRESS:
        return {"status": "already_training"}

    TRAINING_IN_PROGRESS.add(key)
    try:
        raw_df = fetch_era5_history(lat, lon, years_back=years_back)
        base_df = build_physical_features(raw_df)
        out_dir = location_dir(lat, lon)
        out_dir.mkdir(parents=True, exist_ok=True)

        metrics = {}
        for h in HORIZONS:
            df = base_df.copy()
            df["target_temp_delta"] = df["temperature_2m"].shift(-h) - df["temperature_2m"]
            rain_window = df["precipitation"].rolling(6).sum().shift(-h)
            df["target_rain"] = (rain_window > 0.2).astype(int)
            df = df.dropna(subset=["target_temp_delta", "target_rain"])

            split_idx = int(len(df) * 0.8)
            X_train, X_test = df[MODEL_FEATURES].iloc[:split_idx], df[MODEL_FEATURES].iloc[split_idx:]
            y_t_train, y_t_test = df["target_temp_delta"].iloc[:split_idx], df["target_temp_delta"].iloc[split_idx:]
            y_r_train, y_r_test = df["target_rain"].iloc[:split_idx], df["target_rain"].iloc[split_idx:]

            temp_model = lgb.LGBMRegressor(
                n_estimators=80,
                learning_rate=0.06,
                num_leaves=15,
                n_jobs=1,
                random_state=42,
                verbose=-1,
            )
            temp_model.fit(X_train, y_t_train)

            rain_model = lgb.LGBMClassifier(
                n_estimators=80,
                learning_rate=0.06,
                num_leaves=15,
                n_jobs=1,
                class_weight="balanced",
                random_state=42,
                verbose=-1,
            )
            rain_model.fit(X_train, y_r_train)

            joblib.dump(temp_model, out_dir / f"temp_model_{h}h.joblib")
            joblib.dump(rain_model, out_dir / f"rain_model_{h}h.joblib")

            metrics[f"{h}h"] = {
                "temp_mae_c": round(float(mean_absolute_error(y_t_test, temp_model.predict(X_test))), 2),
                "rain_roc_auc": round(float(roc_auc_score(y_r_test, rain_model.predict_proba(X_test)[:, 1])), 3),
            }
            del df, temp_model, rain_model
            gc.collect()

        return metrics
    finally:
        TRAINING_IN_PROGRESS.discard(key)


def _top_factors(model, X_row: pd.DataFrame, top_k: int = 3) -> list[dict]:
    contribs = model.predict(X_row, pred_contrib=True)[0][:-1]
    paired = sorted(zip(MODEL_FEATURES, contribs), key=lambda item: abs(item[1]), reverse=True)
    return [
        {
            "feature": name,
            "label": FEATURE_LABELS_PL[name],
            "impact": round(float(value), 3),
            "direction": "wzrost" if value > 0 else "spadek",
        }
        for name, value in paired[:top_k]
    ]


def _fallback_factors(row: pd.Series) -> list[dict]:
    """Tymczasowe czynniki fizyczne, gdy model LightGBM trenuje się w tle."""
    p_chg = float(row.get("pressure_change_6h", 0.0))
    spread = float(row.get("dew_point_spread", 5.0))
    clouds = float(row.get("cloud_cover", 0.0))
    return [
        {
            "feature": "pressure_change_6h",
            "label": FEATURE_LABELS_PL["pressure_change_6h"],
            "impact": round(-p_chg * 0.3, 3),
            "direction": "wzrost" if p_chg < 0 else "spadek",
        },
        {
            "feature": "dew_point_spread",
            "label": FEATURE_LABELS_PL["dew_point_spread"],
            "impact": round((5.0 - spread) * 0.25, 3),
            "direction": "wzrost" if spread < 3.0 else "spadek",
        },
        {
            "feature": "cloud_cover",
            "label": FEATURE_LABELS_PL["cloud_cover"],
            "impact": round((clouds - 50.0) * 0.02, 3),
            "direction": "wzrost" if clouds > 50 else "spadek",
        },
    ]


def predict_multi_horizon(lat: float, lon: float, elevation: float | None = None) -> dict:
    """Zwraca natychmiast prognozy +6h/+24h/+48h (z ML jeśli gotowy, lub z NWP+Ensemble)."""
    has_ml = models_exist(lat, lon)
    model_dir = location_dir(lat, lon)

    fc_raw, _ = fetch_multimodel_forecast(lat, lon, forecast_days=4, elevation=elevation)
    fc_feat = build_physical_features(fc_raw)

    try:
        ens_df = fetch_ensemble_percentiles(lat, lon, forecast_days=4, elevation=elevation)
    except Exception:
        ens_df = None

    now_utc = pd.Timestamp.now(tz="UTC").floor("h")
    now_idx = fc_feat.index.get_indexer([now_utc], method="nearest")[0]
    current_row = fc_feat[MODEL_FEATURES].iloc[[now_idx]]
    current_series = fc_feat.iloc[now_idx]
    current_temp = float(current_series["temperature_2m"])

    results = {}
    for h in HORIZONS:
        target_utc = now_utc + pd.Timedelta(hours=h)
        target_idx = fc_feat.index.get_indexer([target_utc], method="nearest")[0]
        nwp_target = fc_feat.iloc[target_idx]

        nwp_temp = float(nwp_target["temperature_2m"])
        nwp_std = float(nwp_target["temperature_2m_std"])

        if ens_df is not None and len(ens_df) > 0:
            ens_idx = ens_df.index.get_indexer([target_utc], method="nearest")[0]
            ens_row = ens_df.iloc[ens_idx]
            p10 = float(ens_row["temp_p10"])
            p50 = float(ens_row["temp_p50"])
            p90 = float(ens_row["temp_p90"])
            ens_rain = float(ens_row["ens_rain_prob"])
            member_count = int(ens_row["member_count"])
        else:
            p10, p50, p90 = nwp_temp - nwp_std, nwp_temp, nwp_temp + nwp_std
            ens_rain = 0.0
            member_count = 5

        if has_ml:
            temp_model = joblib.load(model_dir / f"temp_model_{h}h.joblib")
            rain_model = joblib.load(model_dir / f"rain_model_{h}h.joblib")
            ml_temp = current_temp + float(temp_model.predict(current_row)[0])
            ml_rain_prob = float(rain_model.predict_proba(current_row)[0, 1]) * 100.0
            w_nwp = NWP_WEIGHTS[h]
            fused_temp = w_nwp * nwp_temp + (1.0 - w_nwp) * ml_temp
            rain_prob = 0.5 * ml_rain_prob + 0.5 * ens_rain
            top_temp = _top_factors(temp_model, current_row)
            top_rain = _top_factors(rain_model, current_row)
        else:
            ml_temp = p50
            fused_temp = nwp_temp
            rain_prob = ens_rain
            top_temp = _fallback_factors(current_series)
            top_rain = _fallback_factors(current_series)

        spread = max(0.0, p90 - p10)
        confidence_pct = int(max(15, min(98, round(100 - spread * 9))))

        results[f"{h}h"] = {
            "horizon_hours": h,
            "forecast_time_utc": fc_feat.index[target_idx].isoformat(),
            "temperature_fused_c": round(fused_temp, 1),
            "temperature_range_c": [round(p10, 1), round(p90, 1)],
            "ensemble_p10_c": round(p10, 1),
            "ensemble_p50_c": round(p50, 1),
            "ensemble_p90_c": round(p90, 1),
            "ensemble_members": member_count,
            "confidence_pct": confidence_pct,
            "nwp_consensus_c": round(nwp_temp, 1),
            "ml_era5_c": round(ml_temp, 1),
            "rain_probability_pct": round(rain_prob, 1),
            "top_temp_factors": top_temp,
            "top_rain_factors": top_rain,
        }

    return results
