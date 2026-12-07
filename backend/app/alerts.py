import pandas as pd

THUNDERSTORM_CODES = {95, 96, 99}
FREEZING_RAIN_CODES = {56, 57, 66, 67}


def detect_weather_alerts(upcoming_24h: pd.DataFrame) -> list[dict]:
    """Wykrywa zagrożenia pogodowe w najbliższych 24 godzinach."""
    if upcoming_24h.empty:
        return []

    alerts = []

    # 1. Marznący deszcz / gołoledź
    freezing_mask = (
        upcoming_24h["weather_code"].isin(FREEZING_RAIN_CODES)
        | (
            (upcoming_24h["precipitation"] >= 0.2)
            & (upcoming_24h["temperature_2m"] >= -4.0)
            & (upcoming_24h["temperature_2m"] <= 1.0)
        )
    )
    if freezing_mask.any():
        peak_ts = upcoming_24h[freezing_mask].index[0]
        row = upcoming_24h.loc[peak_ts]
        alerts.append(
            {
                "id": f"freezing_rain_{peak_ts.strftime('%Y%m%d%H')}",
                "type": "freezing_rain",
                "severity": "high",
                "title": "Marznący deszcz / gołoledź",
                "message": f"Możliwe oblodzenie przy {row['temperature_2m']:.1f}°C i opadach {row['precipitation']:.1f} mm/h.",
                "peak_time_utc": peak_ts.isoformat(),
            }
        )

    # 2. Burze (kody WMO lub wysoka energia konwekcji CAPE)
    storm_mask = (
        upcoming_24h["weather_code"].isin(THUNDERSTORM_CODES)
        | (upcoming_24h["cape"] >= 800.0)
    )
    if storm_mask.any():
        peak_ts = upcoming_24h[storm_mask]["cape"].idxmax()
        peak_cape = float(upcoming_24h.loc[peak_ts, "cape"])
        alerts.append(
            {
                "id": f"storm_{peak_ts.strftime('%Y%m%d%H')}",
                "type": "storm",
                "severity": "high" if peak_cape >= 1500 else "medium",
                "title": "Ryzyko burz",
                "message": f"Podwyższona niestabilność atmosfery (CAPE {peak_cape:.0f} J/kg) — możliwe wyładowania.",
                "peak_time_utc": peak_ts.isoformat(),
            }
        )

    # 3. Silne porywy wiatru
    max_gust_ts = upcoming_24h["wind_gusts_10m"].idxmax()
    max_gust = float(upcoming_24h.loc[max_gust_ts, "wind_gusts_10m"])
    if max_gust >= 60.0:
        alerts.append(
            {
                "id": f"wind_{max_gust_ts.strftime('%Y%m%d%H')}",
                "type": "wind",
                "severity": "high" if max_gust >= 85.0 else "medium",
                "title": "Silny wiatr",
                "message": f"Prognozowane porywy wiatru do {max_gust:.0f} km/h.",
                "peak_time_utc": max_gust_ts.isoformat(),
            }
        )

    # 4. Intensywne opady (ulewa godzinowa lub suma 6h >= 15 mm)
    max_rain_ts = upcoming_24h["precipitation"].idxmax()
    max_rain_h = float(upcoming_24h.loc[max_rain_ts, "precipitation"])
    max_rain_6h = float(upcoming_24h["precipitation"].rolling(6).sum().max() or 0.0)
    if max_rain_h >= 5.0 or max_rain_6h >= 15.0:
        alerts.append(
            {
                "id": f"heavy_rain_{max_rain_ts.strftime('%Y%m%d%H')}",
                "type": "heavy_rain",
                "severity": "high" if max_rain_h >= 10.0 or max_rain_6h >= 25.0 else "medium",
                "title": "Intensywne opady",
                "message": f"Ulewa do {max_rain_h:.1f} mm/h (maks. {max_rain_6h:.1f} mm w 6h).",
                "peak_time_utc": max_rain_ts.isoformat(),
            }
        )

    # 5. Gwałtowny spadek ciśnienia (zbliżający się front)
    p_drop = upcoming_24h["surface_pressure"].diff(6)
    min_drop = float(p_drop.min()) if not p_drop.dropna().empty else 0.0
    if min_drop <= -6.0:
        drop_ts = p_drop.idxmin()
        alerts.append(
            {
                "id": f"pressure_drop_{drop_ts.strftime('%Y%m%d%H')}",
                "type": "pressure_drop",
                "severity": "medium",
                "title": "Gwałtowne pogorszenie pogody",
                "message": f"Szybki spadek ciśnienia o {abs(min_drop):.1f} hPa w 6h — nadchodzi front.",
                "peak_time_utc": drop_ts.isoformat(),
            }
        )

    return alerts
