import pandas as pd

THUNDERSTORM_CODES = {95, 96, 99}
FREEZING_RAIN_CODES = {56, 57, 66, 67}


def detect_weather_alerts(upcoming_24h: pd.DataFrame, elevation_m: float = 0.0) -> list[dict]:
    """Wykrywa zagrożenia górskie i pogodowe w najbliższych 24 godzinach."""
    if upcoming_24h.empty:
        return []

    alerts = []

    # 1. Oblodzenie / szczyt powyżej izotermy 0°C z opadem lub wilgocią
    ice_mask = (
        upcoming_24h["weather_code"].isin(FREEZING_RAIN_CODES)
        | (
            (elevation_m >= 500)
            & (upcoming_24h["freezing_level_height"] > 0)
            & (upcoming_24h["freezing_level_height"] <= elevation_m)
            & (upcoming_24h["precipitation"] >= 0.2)
        )
        | (
            (upcoming_24h["precipitation"] >= 0.2)
            & (upcoming_24h["temperature_2m"] >= -4.0)
            & (upcoming_24h["temperature_2m"] <= 1.0)
        )
    )
    if ice_mask.any():
        peak_ts = upcoming_24h[ice_mask].index[0]
        row = upcoming_24h.loc[peak_ts]
        fl = int(row["freezing_level_height"])
        alerts.append(
            {
                "id": f"ice_{peak_ts.strftime('%Y%m%d%H')}",
                "type": "ice",
                "severity": "high",
                "title": "Oblodzenie / marznący opad na szlaku",
                "message": f"Izoterma 0°C na {fl} m n.p.m., temp. {row['temperature_2m']:.1f}°C przy opadzie {row['precipitation']:.1f} mm/h.",
                "peak_time_utc": peak_ts.isoformat(),
            }
        )

    # 2. Burze na grani (niższy próg CAPE w górach: >= 600 J/kg)
    storm_mask = (
        upcoming_24h["weather_code"].isin(THUNDERSTORM_CODES)
        | (upcoming_24h["cape"] >= 600.0)
    )
    if storm_mask.any():
        peak_ts = upcoming_24h[storm_mask]["cape"].idxmax()
        peak_cape = float(upcoming_24h.loc[peak_ts, "cape"])
        alerts.append(
            {
                "id": f"storm_{peak_ts.strftime('%Y%m%d%H')}",
                "type": "storm",
                "severity": "high",
                "title": "Ryzyko burzy na grani",
                "message": f"Energia konwekcji CAPE {peak_cape:.0f} J/kg — unikaj eksponowanych szczytów.",
                "peak_time_utc": peak_ts.isoformat(),
            }
        )

    # 3. Silne porywy na grani
    max_gust_ts = upcoming_24h["wind_gusts_10m"].idxmax()
    max_gust = float(upcoming_24h.loc[max_gust_ts, "wind_gusts_10m"])
    if max_gust >= 55.0:
        alerts.append(
            {
                "id": f"wind_{max_gust_ts.strftime('%Y%m%d%H')}",
                "type": "wind",
                "severity": "high" if max_gust >= 80.0 else "medium",
                "title": "Silne porywy wiatru na grani",
                "message": f"Porywy do {max_gust:.0f} km/h — silne wychłodzenie i utrudniona równowaga.",
                "peak_time_utc": max_gust_ts.isoformat(),
            }
        )

    # 4. Ryzyko wejścia w chmurę / słaba widoczność (mgła / whiteout)
    spread = upcoming_24h["temperature_2m"] - upcoming_24h["dew_point_2m"]
    fog_mask = (spread <= 1.5) & (upcoming_24h["cloud_cover"] >= 85.0)
    if fog_mask.any():
        fog_ts = upcoming_24h[fog_mask].index[0]
        alerts.append(
            {
                "id": f"fog_{fog_ts.strftime('%Y%m%d%H')}",
                "type": "fog",
                "severity": "medium",
                "title": "Ryzyko mgły / chmury na szczycie",
                "message": "Niski rozrzut punktu rosy i pełne zachmurzenie — możliwa ograniczona widoczność.",
                "peak_time_utc": fog_ts.isoformat(),
            }
        )

    # 5. Gwałtowny spadek ciśnienia
    p_drop = upcoming_24h["surface_pressure"].diff(6)
    min_drop = float(p_drop.min()) if not p_drop.dropna().empty else 0.0
    if min_drop <= -6.0:
        drop_ts = p_drop.idxmin()
        alerts.append(
            {
                "id": f"pressure_drop_{drop_ts.strftime('%Y%m%d%H')}",
                "type": "pressure_drop",
                "severity": "medium",
                "title": "Załamanie pogody (spadek ciśnienia)",
                "message": f"Spadek ciśnienia o {abs(min_drop):.1f} hPa w 6h — nadchodzi front.",
                "peak_time_utc": drop_ts.isoformat(),
            }
        )

    return alerts
