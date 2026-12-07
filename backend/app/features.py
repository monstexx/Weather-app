import numpy as np
import pandas as pd

FEATURE_LABELS_PL = {
    "temperature_2m": "Aktualna temperatura",
    "relative_humidity_2m": "Wilgotność względna",
    "dew_point_2m": "Punkt rosy",
    "surface_pressure": "Ciśnienie atmosferyczne",
    "precipitation": "Bieżące opady",
    "cloud_cover": "Zachmurzenie",
    "wind_speed_10m": "Prędkość wiatru",
    "shortwave_radiation": "Promieniowanie słoneczne",
    "dew_point_spread": "Bliskość punktu rosy (ryzyko kondensacji)",
    "pressure_change_3h": "Trend ciśnienia (3h)",
    "pressure_change_6h": "Trend ciśnienia (6h)",
    "temp_change_3h": "Dynamika temperatury (3h)",
    "precip_sum_6h": "Suma opadów z ostatnich 6h",
    "wind_u": "Składowa wiatru (zachód-wschód)",
    "wind_v": "Składowa wiatru (południe-północ)",
    "hour_sin": "Pora dnia (cykl dobowy)",
    "hour_cos": "Pora dnia (cykl dobowy)",
    "doy_sin": "Pora roku (cykl roczny)",
    "doy_cos": "Pora roku (cykl roczny)",
}

MODEL_FEATURES = list(FEATURE_LABELS_PL.keys())


def build_physical_features(df: pd.DataFrame) -> pd.DataFrame:
    """Tworzy fizyczne cechy pogodowe na podstawie surowych szeregów godzinowych."""
    feat = df.copy()

    # Różnica między temperaturą a punktem rosy (im mniejsza, tym bliżej mgły/opadu)
    feat["dew_point_spread"] = feat["temperature_2m"] - feat["dew_point_2m"]

    # Tendencja baryczna i termiczna (kluczowe dla nadchodzących frontów)
    feat["pressure_change_3h"] = feat["surface_pressure"].diff(3)
    feat["pressure_change_6h"] = feat["surface_pressure"].diff(6)
    feat["temp_change_3h"] = feat["temperature_2m"].diff(3)
    feat["precip_sum_6h"] = feat["precipitation"].rolling(6).sum()

    # Rozkład wiatru na składowe wektorowe (0° i 360° to ten sam kierunek)
    wind_rad = np.deg2rad(feat["wind_direction_10m"])
    feat["wind_u"] = -feat["wind_speed_10m"] * np.sin(wind_rad)
    feat["wind_v"] = -feat["wind_speed_10m"] * np.cos(wind_rad)

    # Cechy cykliczne czasu (dobowe i sezonowe)
    hour = feat.index.hour
    doy = feat.index.dayofyear
    feat["hour_sin"] = np.sin(2 * np.pi * hour / 24.0)
    feat["hour_cos"] = np.cos(2 * np.pi * hour / 24.0)
    feat["doy_sin"] = np.sin(2 * np.pi * doy / 365.25)
    feat["doy_cos"] = np.cos(2 * np.pi * doy / 365.25)

    return feat.dropna(subset=MODEL_FEATURES)
