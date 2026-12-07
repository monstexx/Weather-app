import React, { useEffect, useState, useCallback, useRef } from 'react';
import {
  SafeAreaView,
  ScrollView,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  RefreshControl,
  StyleSheet,
  StatusBar,
  Platform,
  Image,
  Linking,
} from 'react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Svg, { Path, Polygon, Line, Circle, Text as SvgText } from 'react-native-svg';

const API_BASE = 'https://weather-app-nf81.onrender.com';
const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FAVS_STORAGE_KEY = '@summit_favorites_v2';
const UNIT_STORAGE_KEY = '@summit_unit_v2';

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

const DEFAULT_PEAKS = [
  { name: 'Rysy', lat: 49.1795, lon: 20.0881, elevation: 2499 },
  { name: 'Kasprowy Wierch', lat: 49.2317, lon: 19.9817, elevation: 1987 },
  { name: 'Mt. Washington', lat: 44.2706, lon: -71.3033, elevation: 1917 },
  { name: 'Mt. Marcy', lat: 44.1127, lon: -73.9237, elevation: 1629 },
  { name: 'Camelback (PA)', lat: 41.0512, lon: -75.3552, elevation: 650 },
];

const HORIZONS = ['6h', '24h', '48h'];

function toUnit(tempC, unit) {
  return unit === 'F' ? tempC * 1.8 + 32 : tempC;
}

function toDelta(deltaC, unit) {
  return unit === 'F' ? deltaC * 1.8 : deltaC;
}

function formatLocalHour(iso) {
  if (!iso) return '--:--';
  const d = new Date(iso);
  return `${d.getHours().toString().padStart(2, '0')}:00`;
}

function formatExactTime(dateObj) {
  const d = dateObj || new Date();
  const hh = d.getHours().toString().padStart(2, '0');
  const mm = d.getMinutes().toString().padStart(2, '0');
  return `${hh}:${mm}`;
}

function SummitTopoMap({ lat, lon, name, elevation }) {
  if (lat == null || lon == null) return null;

  const zoom = 12;
  const n = Math.pow(2, zoom);
  const xFloat = ((lon + 180) / 360) * n;
  const latRad = (lat * Math.PI) / 180;
  const yFloat = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;

  const xTile = Math.floor(xFloat);
  const yTile = Math.floor(yFloat);
  const xFrac = xFloat - xTile;
  const yFrac = yFloat - yTile;

  const offsetX = -Math.round((1 + xFrac) * 256);
  const offsetY = -Math.round((1 + yFrac) * 256);
  const rows = [yTile - 1, yTile, yTile + 1];
  const cols = [xTile - 1, xTile, xTile + 1];

  const openFullMap = () => {
    Linking.openURL(`https://opentopomap.org/#map=13/${lat.toFixed(4)}/${lon.toFixed(4)}`);
  };

  return (
    <TouchableOpacity activeOpacity={0.88} onPress={openFullMap} style={styles.mapCard}>
      <View style={styles.mapFrame}>
        <View
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: 768,
            height: 768,
            marginLeft: offsetX,
            marginTop: offsetY,
          }}
        >
          {rows.map((ty) => (
            <View key={ty} style={{ flexDirection: 'row', width: 768, height: 256 }}>
              {cols.map((tx) => (
                <Image
                  key={`${tx}_${ty}`}
                  source={{ uri: `https://a.tile.opentopomap.org/${zoom}/${tx}/${ty}.png` }}
                  style={{ width: 256, height: 256 }}
                />
              ))}
            </View>
          ))}
        </View>

        <View style={styles.mapPinWrap}>
          <View style={styles.mapPinDot} />
        </View>
        <View style={styles.mapBadge}>
          <Text style={styles.mapBadgeText}>
            ⛰ {name} • {elevation} m n.p.m.
          </Text>
        </View>
        <View style={styles.mapAttrib}>
          <Text style={styles.mapAttribText}>© OpenTopoMap • Kliknij, aby otworzyć pełną mapę</Text>
        </View>
      </View>
    </TouchableOpacity>
  );
}

function TempChart24h({ hourly, unit }) {
  if (!hourly || hourly.length < 2) return null;

  const W = 320;
  const H = 155;
  const padL = 34;
  const padR = 12;
  const padT = 16;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const temps = hourly.map((h) => toUnit(h.temp_c, unit));
  const lows = hourly.map((h) => toUnit(h.temp_c - h.temp_std_c, unit));
  const highs = hourly.map((h) => toUnit(h.temp_c + h.temp_std_c, unit));

  const minVal = Math.floor(Math.min(...lows) - 1);
  const maxVal = Math.ceil(Math.max(...highs) + 1);
  const span = Math.max(2, maxVal - minVal);

  const getX = (i) => padL + (i / (hourly.length - 1)) * plotW;
  const getY = (val) => padT + ((maxVal - val) / span) * plotH;

  const linePath = temps
    .map((v, i) => `${i === 0 ? 'M' : 'L'} ${getX(i).toFixed(1)} ${getY(v).toFixed(1)}`)
    .join(' ');

  const upperPts = highs.map((v, i) => `${getX(i).toFixed(1)},${getY(v).toFixed(1)}`);
  const lowerPts = lows
    .map((v, i) => `${getX(i).toFixed(1)},${getY(v).toFixed(1)}`)
    .reverse();
  const bandPoints = [...upperPts, ...lowerPts].join(' ');

  const midVal = (minVal + maxVal) / 2;
  const gridVals = [maxVal, midVal, minVal];
  const tickIndices = [0, 6, 12, 18, hourly.length - 1];

  return (
    <View style={styles.chartWrap}>
      <Svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`}>
        {gridVals.map((gv, idx) => {
          const y = getY(gv);
          return (
            <React.Fragment key={idx}>
              <Line x1={padL} y1={y} x2={W - padR} y2={y} stroke="#334155" strokeWidth="1" strokeDasharray="3,3" />
              <SvgText x={padL - 5} y={y + 4} fill="#94a3b8" fontSize="10" textAnchor="end">
                {gv.toFixed(0)}°
              </SvgText>
            </React.Fragment>
          );
        })}
        <Polygon points={bandPoints} fill="#38bdf8" fillOpacity="0.22" />
        <Path d={linePath} fill="none" stroke="#38bdf8" strokeWidth="2.5" />
        {tickIndices.map((idx) => (
          <React.Fragment key={idx}>
            <Circle cx={getX(idx)} cy={getY(temps[idx])} r="3.2" fill="#f8fafc" stroke="#0284c7" strokeWidth="1.5" />
            <SvgText x={getX(idx)} y={H - 6} fill="#94a3b8" fontSize="10" textAnchor="middle">
              {formatLocalHour(hourly[idx].time_utc)}
            </SvgText>
          </React.Fragment>
        ))}
      </Svg>
      <Text style={styles.chartCaption}>
        Linia: mediana modeli NWP na szczycie • Pasmo: niepewność (±σ) w °{unit}
      </Text>
    </View>
  );
}

export default function App() {
  const [favorites, setFavorites] = useState(DEFAULT_PEAKS);
  const [selectedPeak, setSelectedPeak] = useState(DEFAULT_PEAKS[0]);
  const [horizon, setHorizon] = useState('6h');
  const [unit, setUnit] = useState('C');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(false);

  const [data, setData] = useState(null);
  const [offlineSavedAt, setOfflineSavedAt] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const notifiedIdsRef = useRef(new Set());

  useEffect(() => {
    (async () => {
      try {
        if (Platform.OS === 'android') {
          await Notifications.setNotificationChannelAsync('weather-alerts', {
            name: 'Alerty górskie',
            importance: Notifications.AndroidImportance.HIGH,
          });
        }
        await Notifications.requestPermissionsAsync();
      } catch {}
    })();
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const [savedFavs, savedUnit] = await Promise.all([
          AsyncStorage.getItem(FAVS_STORAGE_KEY),
          AsyncStorage.getItem(UNIT_STORAGE_KEY),
        ]);
        if (savedFavs) {
          const parsed = JSON.parse(savedFavs);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setFavorites(parsed);
            setSelectedPeak(parsed[0]);
          }
        }
        if (savedUnit === 'C' || savedUnit === 'F') setUnit(savedUnit);
      } catch {}
    })();
  }, []);

  const triggerSystemAlert = async (alert, peakName) => {
    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: `Alert górski (${peakName}): ${alert.title}`,
          body: `${alert.message} (ok. ${formatLocalHour(alert.peak_time_utc)})`,
          sound: true,
        },
        trigger: null,
      });
    } catch {}
  };

  const handleSetUnit = async (newUnit) => {
    setUnit(newUnit);
    try {
      await AsyncStorage.setItem(UNIT_STORAGE_KEY, newUnit);
    } catch {}
  };

  const isFavorite = favorites.some((c) => c.name === selectedPeak.name);

  const toggleFavorite = async () => {
    let updated;
    if (isFavorite) {
      if (favorites.length <= 1) return;
      updated = favorites.filter((c) => c.name !== selectedPeak.name);
    } else {
      updated = [selectedPeak, ...favorites];
    }
    setFavorites(updated);
    try {
      await AsyncStorage.setItem(FAVS_STORAGE_KEY, JSON.stringify(updated));
    } catch {}
  };

  const fmtT = (c) => `${toUnit(c, unit).toFixed(1)}°${unit}`;
  const fmtD = (d) => {
    const val = toDelta(d, unit).toFixed(1);
    return Number(val) >= 0 ? `+${val}°${unit}` : `${val}°${unit}`;
  };

  const loadForecast = useCallback(async (peak) => {
    setLoading(true);
    setError(null);
    const cacheKey = `@summit_cache_${peak.name}`;
    try {
      const elevParam = peak.elevation ? `&elevation=${Math.round(peak.elevation)}` : '';
      const url = `${API_BASE}/api/forecast?lat=${peak.lat}&lon=${peak.lon}&city=${encodeURIComponent(peak.name)}${elevParam}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Status ${res.status}`);
      const json = await res.json();
      setData(json);
      setOfflineSavedAt(null);

      // Zapisz kopię offline na szlak bez zasięgu
      await AsyncStorage.setItem(
        cacheKey,
        JSON.stringify({ savedAt: new Date().toISOString(), payload: json })
      );

      if (Array.isArray(json.alerts)) {
        for (const alert of json.alerts) {
          if (!notifiedIdsRef.current.has(alert.id)) {
            notifiedIdsRef.current.add(alert.id);
            triggerSystemAlert(alert, peak.name);
          }
        }
      }
    } catch {
      // Fallback do trybu OFFLINE z pamięci telefonu!
      try {
        const cachedRaw = await AsyncStorage.getItem(cacheKey);
        if (cachedRaw) {
          const parsed = JSON.parse(cachedRaw);
          setData(parsed.payload);
          setOfflineSavedAt(parsed.savedAt);
          return;
        }
      } catch {}
      setError('Brak połączenia i brak zapisanej kopii offline dla tego szczytu. Pociągnij w dół, aby spróbować ponownie.');
    } finally {
      setLoading(false);
    }
  }, []);

  const handleSearch = async (text) => {
    setSearchQuery(text);
    if (text.trim().length < 2) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const url = `${GEOCODING_URL}?name=${encodeURIComponent(text.trim())}&count=6&language=pl&format=json`;
      const res = await fetch(url);
      const json = await res.json();
      setSearchResults(json.results || []);
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  };

  const pickSearchResult = (item) => {
    const label = item.admin1 ? `${item.name}, ${item.admin1}` : item.name;
    setSelectedPeak({
      name: label,
      lat: item.latitude,
      lon: item.longitude,
      elevation: item.elevation || null,
    });
    setSearchQuery('');
    setSearchResults([]);
  };

  const handleUseGps = async () => {
    setGpsLoading(true);
    setError(null);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        setError('Brak zgody na dostęp do GPS.');
        return;
      }
      const pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      const { latitude, longitude, altitude } = pos.coords;
      let label = 'Moja pozycja (GPS)';
      try {
        const places = await Location.reverseGeocodeAsync({ latitude, longitude });
        if (places.length > 0) label = places[0].city || places[0].subregion || label;
      } catch {}
      setSelectedPeak({
        name: label,
        lat: latitude,
        lon: longitude,
        elevation: altitude ? Math.round(altitude) : null,
      });
      setSearchResults([]);
    } catch {
      setError('Nie udało się pobrać pozycji GPS.');
    } finally {
      setGpsLoading(false);
    }
  };

  useEffect(() => {
    loadForecast(selectedPeak);
  }, [selectedPeak, loadForecast]);

  const pred = data?.predictions?.[horizon] || data?.prediction_6h;
  const rawCurrent = data?.hourly_24h?.[0];
  const nextHour = data?.hourly_24h?.[1];
  const minuteFrac = new Date().getMinutes() / 60;
  const current = rawCurrent
    ? {
        ...rawCurrent,
        temp_c: nextHour
          ? rawCurrent.temp_c + (nextHour.temp_c - rawCurrent.temp_c) * minuteFrac
          : rawCurrent.temp_c,
        wind_chill_c: nextHour && rawCurrent.wind_chill_c != null && nextHour.wind_chill_c != null
          ? rawCurrent.wind_chill_c + (nextHour.wind_chill_c - rawCurrent.wind_chill_c) * minuteFrac
          : rawCurrent.wind_chill_c,
      }
    : null;
  const alerts = data?.alerts || [];
  const summitElev = data?.elevation_m ?? selectedPeak.elevation ?? 0;
  const freezingBelowSummit = current?.freezing_level_m > 0 && current.freezing_level_m <= summitElev;

  const formatLocalDateHour = (iso) => {
    if (!iso) return '--';
    const d = new Date(iso);
    const day = d.toLocaleDateString('pl-PL', { weekday: 'short', day: 'numeric', month: 'short' });
    return `${day}, ${d.getHours().toString().padStart(2, '0')}:00`;
  };

  const tempDiffC = pred && current ? pred.temperature_fused_c - current.temp_c : null;

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" />
      <ScrollView
        contentContainerStyle={styles.scroll}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={loading} onRefresh={() => loadForecast(selectedPeak)} tintColor="#38bdf8" />
        }
      >
        <View style={styles.topBar}>
          <Text style={styles.header}>Summit ML Weather</Text>
          <View style={styles.unitToggle}>
            {['C', 'F'].map((u) => (
              <TouchableOpacity
                key={u}
                onPress={() => handleSetUnit(u)}
                style={[styles.unitBtn, unit === u && styles.unitBtnActive]}
              >
                <Text style={[styles.unitText, unit === u && styles.unitTextActive]}>°{u}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        <View style={styles.searchRow}>
          <TextInput
            style={styles.searchInput}
            placeholder="Szukaj szczytu (np. Śnieżka, Mont Blanc)..."
            placeholderTextColor="#64748b"
            value={searchQuery}
            onChangeText={handleSearch}
            autoCorrect={false}
          />
          <TouchableOpacity style={styles.gpsBtn} onPress={handleUseGps} disabled={gpsLoading}>
            <Text style={styles.gpsBtnText}>{gpsLoading ? '...' : 'GPS'}</Text>
          </TouchableOpacity>
        </View>

        {searching && <ActivityIndicator size="small" color="#38bdf8" style={{ marginBottom: 8 }} />}
        {searchResults.length > 0 && (
          <View style={styles.dropdown}>
            {searchResults.map((item) => (
              <TouchableOpacity key={item.id} style={styles.dropdownItem} onPress={() => pickSearchResult(item)}>
                <Text style={styles.dropdownTitle}>
                  {item.name} {item.elevation ? `• ${Math.round(item.elevation)} m n.p.m.` : ''}
                </Text>
                <Text style={styles.dropdownSub}>
                  {[item.admin1, item.country].filter(Boolean).join(', ')}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.cityRow}>
          {(isFavorite ? favorites : [selectedPeak, ...favorites]).map((c) => {
            const active = c.name === selectedPeak.name;
            return (
              <TouchableOpacity
                key={c.name}
                onPress={() => setSelectedPeak(c)}
                style={[styles.cityChip, active && styles.cityChipActive]}
              >
                <Text style={[styles.cityText, active && styles.cityTextActive]}>
                  {c.name}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        <View style={styles.locMetaRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.activeLocation}>
              ⛰ {selectedPeak.name} • {summitElev} m n.p.m.
            </Text>
            <Text style={styles.cacheInfo}>
              ({selectedPeak.lat.toFixed(2)}, {selectedPeak.lon.toFixed(2)}) • Kopia offline zapisywana automatycznie
            </Text>
          </View>
          <TouchableOpacity onPress={toggleFavorite} style={[styles.favBtn, isFavorite && styles.favBtnSaved]}>
            <Text style={[styles.favBtnText, isFavorite && styles.favBtnTextSaved]}>
              {isFavorite ? '★ Zapisane' : '☆ Zapisz'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* PASEK TRYBU OFFLINE */}
        {offlineSavedAt && (
          <View style={styles.offlineBanner}>
            <Text style={styles.offlineText}>
              TRYB OFFLINE • Dane z pamięci telefonu (zapisane: {formatLocalDateHour(offlineSavedAt)})
            </Text>
          </View>
        )}

        {/* ALERTY GÓRSKIE */}
        {alerts.length > 0 && (
          <View style={styles.alertsContainer}>
            {alerts.map((a) => (
              <View key={a.id} style={[styles.alertCard, a.severity === 'high' ? styles.alertHigh : styles.alertMedium]}>
                <Text style={styles.alertTitle}>
                  ⚠ {a.title} • ok. {formatLocalHour(a.peak_time_utc)}
                </Text>
                <Text style={styles.alertMsg}>{a.message}</Text>
              </View>
            ))}
          </View>
        )}

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {loading && !data ? (
          <ActivityIndicator size="large" color="#38bdf8" style={{ marginTop: 40 }} />
        ) : pred && current ? (
          <>
            {/* KARTA GÓRSKA: WARUNKI NA SZCZYCIE TERAZ */}
            <View style={[styles.card, styles.currentCard]}>
              <Text style={styles.peakHeroTitle}>
                ⛰ {data?.city || selectedPeak.name} • {summitElev} m n.p.m.
              </Text>
              <Text style={styles.cardLabel}>
                NA SZCZYCIE TERAZ ({formatExactTime()}) • {summitElev} M N.P.M.
              </Text>
              <View style={styles.currentHeroRow}>
                <View>
                  <Text style={styles.currentTemp}>{fmtT(current.temp_c)}</Text>
                  <Text style={styles.windChill}>
                    Odczuwalna (Wind Chill): {fmtT(current.wind_chill_c ?? current.temp_c)}
                  </Text>
                </View>
                <View style={styles.currentSide}>
                  <Text style={styles.currentDetail}>Porywy: {current.wind_gusts_kmh ?? current.wind_kmh} km/h</Text>
                  <Text style={styles.currentDetail}>Wiatr śr.: {current.wind_kmh} km/h</Text>
                  <Text style={styles.currentDetail}>Zachmurzenie: {current.cloud_cover_pct}%</Text>
                  <Text style={styles.currentDetail}>Ciśnienie: {current.pressure_hpa} hPa</Text>
                </View>
              </View>

              {/* IZOTERMA 0°C */}
              <View style={[styles.freezeBox, freezingBelowSummit && styles.freezeBoxDanger]}>
                <Text style={styles.freezeTitle}>
                  Izoterma 0°C: {current.freezing_level_m || '--'} m n.p.m.
                </Text>
                <Text style={[styles.freezeSub, freezingBelowSummit && { color: '#fca5a5' }]}>
                  {freezingBelowSummit
                    ? 'Szczyt POWYŻEJ granicy zamarzania — ryzyko lodu i śniegu!'
                    : 'Granica zamarzania powyżej szczytu.'}
                </Text>
              </View>
            </View>

            {/* MAPA TOPOGRAFICZNA SZCZYTU */}
            <SummitTopoMap
              lat={selectedPeak.lat}
              lon={selectedPeak.lon}
              name={data?.city || selectedPeak.name}
              elevation={summitElev}
            />

            {/* PRZEŁĄCZNIK HORYZONTU */}
            <View style={styles.horizonRow}>
              {HORIZONS.map((h) => {
                const active = horizon === h;
                return (
                  <TouchableOpacity
                    key={h}
                    onPress={() => setHorizon(h)}
                    style={[styles.horizonTab, active && styles.horizonTabActive]}
                  >
                    <Text style={[styles.horizonText, active && styles.horizonTextActive]}>+{h}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* PREDYKCJA WIELOMODELOWA + ENSEMBLE */}
            <View style={styles.card}>
              <View style={styles.cardHeaderRow}>
                <Text style={styles.cardLabel}>
                  PROGNOZA +{horizon.toUpperCase()} ({formatLocalDateHour(pred.forecast_time_utc)})
                </Text>
                {pred.confidence_pct != null && (
                  <View style={styles.confBadge}>
                    <Text style={styles.confText}>Zgodność {pred.confidence_pct}%</Text>
                  </View>
                )}
              </View>

              <View style={styles.predHeaderRow}>
                <Text style={styles.mainTemp}>{fmtT(pred.temperature_fused_c)}</Text>
                {tempDiffC !== null && (
                  <View style={styles.diffBadge}>
                    <Text style={styles.diffBadgeText}>{fmtD(tempDiffC)} vs teraz</Text>
                  </View>
                )}
              </View>

              {pred.ensemble_p10_c != null && (
                <View style={styles.percentileBox}>
                  <Text style={styles.percentileTitle}>
                    Rozkład {pred.ensemble_members} wiązek (ECMWF + GEFS) na wysokości szczytu
                  </Text>
                  <View style={styles.percentileRow}>
                    <View style={styles.percentileCol}>
                      <Text style={styles.pLabel}>P10 (zimniej)</Text>
                      <Text style={styles.pVal}>{fmtT(pred.ensemble_p10_c)}</Text>
                    </View>
                    <View style={styles.percentileCol}>
                      <Text style={styles.pLabel}>P50 (mediana)</Text>
                      <Text style={[styles.pVal, { color: '#38bdf8' }]}>{fmtT(pred.ensemble_p50_c)}</Text>
                    </View>
                    <View style={styles.percentileCol}>
                      <Text style={styles.pLabel}>P90 (cieplej)</Text>
                      <Text style={styles.pVal}>{fmtT(pred.ensemble_p90_c)}</Text>
                    </View>
                  </View>
                </View>
              )}

              <View style={styles.metricsRow}>
                <View style={styles.metricBox}>
                  <Text style={styles.metricTitle}>Konsensus NWP</Text>
                  <Text style={styles.metricValue}>{fmtT(pred.nwp_consensus_c)}</Text>
                </View>
                <View style={styles.metricBox}>
                  <Text style={styles.metricTitle}>Model ML</Text>
                  <Text style={styles.metricValue}>{fmtT(pred.ml_era5_c)}</Text>
                </View>
                <View style={styles.metricBox}>
                  <Text style={styles.metricTitle}>Szansa opadu</Text>
                  <Text style={[styles.metricValue, { color: '#38bdf8' }]}>{pred.rain_probability_pct}%</Text>
                </View>
              </View>
            </View>

            <View style={styles.card}>
              <Text style={styles.cardLabel}>WYKRES TEMPERATURY NA SZCZYCIE (24H)</Text>
              <TempChart24h hourly={data.hourly_24h} unit={unit} />
            </View>

            <View style={styles.card}>
              <Text style={styles.cardLabel}>PROGNOZA GODZINOWA NA GRANI (24H)</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {data.hourly_24h.map((h, i) => (
                  <View key={i} style={styles.hourCard}>
                    <Text style={styles.hourTime}>{formatLocalHour(h.time_utc)}</Text>
                    <Text style={styles.hourTemp}>{toUnit(h.temp_c, unit).toFixed(0)}°</Text>
                    <Text style={styles.hourMeta}>poryw {Math.round(h.wind_gusts_kmh ?? h.wind_kmh)}</Text>
                    <Text style={styles.hourRain}>{h.precipitation_mm} mm</Text>
                    <Text style={styles.hourMeta}>0°: {h.freezing_level_m || '--'}m</Text>
                  </View>
                ))}
              </ScrollView>
            </View>

            <Text style={styles.disclaimer}>
              Dane mają charakter pomocniczy. Pogoda w górach zmienia się gwałtownie — decyzję o wyjściu zawsze podejmuj na podstawie warunków w terenie i komunikatów służb ratunkowych.
            </Text>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0f172a', paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0 },
  scroll: { padding: 18, paddingBottom: 40, width: '100%', maxWidth: 560, alignSelf: 'center' },
  topBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  header: { color: '#f8fafc', fontSize: 22, fontWeight: '700' },
  unitToggle: { flexDirection: 'row', backgroundColor: '#1e293b', borderRadius: 10, padding: 3 },
  unitBtn: { paddingHorizontal: 11, paddingVertical: 5, borderRadius: 8 },
  unitBtnActive: { backgroundColor: '#38bdf8' },
  unitText: { color: '#94a3b8', fontWeight: '700', fontSize: 13 },
  unitTextActive: { color: '#0f172a' },
  searchRow: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  searchInput: { flex: 1, backgroundColor: '#1e293b', color: '#f8fafc', borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10, fontSize: 14 },
  gpsBtn: { backgroundColor: '#0284c7', borderRadius: 12, paddingHorizontal: 16, justifyContent: 'center' },
  gpsBtnText: { color: '#ffffff', fontWeight: '700', fontSize: 14 },
  dropdown: { backgroundColor: '#1e293b', borderRadius: 12, marginBottom: 12, overflow: 'hidden', borderWidth: 1, borderColor: '#334155' },
  dropdownItem: { paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#0f172a' },
  dropdownTitle: { color: '#f8fafc', fontSize: 14, fontWeight: '600' },
  dropdownSub: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  cityRow: { marginBottom: 10 },
  cityChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, backgroundColor: '#1e293b', marginRight: 8 },
  cityChipActive: { backgroundColor: '#38bdf8' },
  cityText: { color: '#cbd5e1', fontWeight: '600' },
  cityTextActive: { color: '#0f172a' },
  locMetaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, gap: 8 },
  activeLocation: { color: '#e2e8f0', fontSize: 14, fontWeight: '700' },
  cacheInfo: { color: '#64748b', fontSize: 11, marginTop: 2 },
  favBtn: { backgroundColor: '#1e293b', borderWidth: 1, borderColor: '#334155', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10 },
  favBtnSaved: { backgroundColor: '#422006', borderColor: '#f59e0b' },
  favBtnText: { color: '#cbd5e1', fontSize: 12, fontWeight: '700' },
  favBtnTextSaved: { color: '#fcd34d' },
  offlineBanner: { backgroundColor: '#451a03', borderWidth: 1, borderColor: '#f59e0b', borderRadius: 10, padding: 10, marginBottom: 12 },
  offlineText: { color: '#fde68a', fontSize: 12, fontWeight: '700', textAlign: 'center' },
  alertsContainer: { gap: 8, marginBottom: 12 },
  alertCard: { borderRadius: 12, padding: 12, borderLeftWidth: 4 },
  alertHigh: { backgroundColor: '#450a0a', borderLeftColor: '#ef4444' },
  alertMedium: { backgroundColor: '#451a03', borderLeftColor: '#f59e0b' },
  alertTitle: { color: '#fef2f2', fontSize: 14, fontWeight: '700', marginBottom: 3 },
  alertMsg: { color: '#fde68a', fontSize: 12 },
  horizonRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  horizonTab: { flex: 1, backgroundColor: '#1e293b', paddingVertical: 10, borderRadius: 12, alignItems: 'center' },
  horizonTabActive: { backgroundColor: '#38bdf8' },
  horizonText: { color: '#cbd5e1', fontWeight: '700', fontSize: 14 },
  horizonTextActive: { color: '#0f172a' },
  card: { backgroundColor: '#1e293b', borderRadius: 16, padding: 16, marginBottom: 14 },
  cardHeaderRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  confBadge: { backgroundColor: '#064e3b', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  confText: { color: '#6ee7b7', fontSize: 11, fontWeight: '700' },
  currentCard: { borderWidth: 1, borderColor: '#0284c7' },
  currentHeroRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  peakHeroTitle: { color: '#f8fafc', fontSize: 20, fontWeight: '800', marginBottom: 4 },
  currentTemp: { color: '#38bdf8', fontSize: 44, fontWeight: '800' },
  windChill: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  currentSide: { gap: 3, alignItems: 'flex-end' },
  currentDetail: { color: '#cbd5e1', fontSize: 12 },
  freezeBox: { backgroundColor: '#0f172a', borderRadius: 10, padding: 10, marginTop: 12 },
  freezeBoxDanger: { backgroundColor: '#450a0a', borderWidth: 1, borderColor: '#ef4444' },
  freezeTitle: { color: '#f8fafc', fontSize: 13, fontWeight: '700' },
  freezeSub: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  predHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 },
  diffBadge: { backgroundColor: '#0f172a', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 10 },
  diffBadgeText: { color: '#e2e8f0', fontSize: 12, fontWeight: '600' },
  percentileBox: { backgroundColor: '#0f172a', borderRadius: 12, padding: 12, marginBottom: 12 },
  percentileTitle: { color: '#94a3b8', fontSize: 11, fontWeight: '600', marginBottom: 8 },
  percentileRow: { flexDirection: 'row', justifyContent: 'space-between' },
  percentileCol: { alignItems: 'center', flex: 1 },
  pLabel: { color: '#64748b', fontSize: 11, marginBottom: 2 },
  pVal: { color: '#f8fafc', fontSize: 15, fontWeight: '700' },
  chartWrap: { marginTop: 6 },
  chartCaption: { color: '#64748b', fontSize: 11, textAlign: 'center', marginTop: 4 },
  cardLabel: { color: '#94a3b8', fontSize: 11, fontWeight: '700', letterSpacing: 0.8 },
  mainTemp: { color: '#f8fafc', fontSize: 40, fontWeight: '800' },
  metricsRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  metricBox: { flex: 1, backgroundColor: '#0f172a', borderRadius: 12, padding: 10, alignItems: 'center' },
  metricTitle: { color: '#94a3b8', fontSize: 11, marginBottom: 4 },
  metricValue: { color: '#f8fafc', fontSize: 15, fontWeight: '700' },
  hourCard: { backgroundColor: '#0f172a', borderRadius: 12, padding: 10, marginRight: 8, alignItems: 'center', minWidth: 78 },
  hourTime: { color: '#94a3b8', fontSize: 12, marginBottom: 4 },
  hourTemp: { color: '#f8fafc', fontSize: 18, fontWeight: '700' },
  hourMeta: { color: '#64748b', fontSize: 10, marginTop: 2 },
  hourRain: { color: '#38bdf8', fontSize: 11, marginTop: 4 },
  disclaimer: { color: '#64748b', fontSize: 11, textAlign: 'center', marginTop: 6, lineHeight: 16 },
  mapCard: { marginBottom: 14, borderRadius: 16, overflow: 'hidden', borderWidth: 1, borderColor: '#334155' },
  mapFrame: { width: '100%', height: 210, backgroundColor: '#1e293b', position: 'relative', overflow: 'hidden' },
  mapTileRow: { flexDirection: 'row', width: '100%', height: '100%' },
  mapTile: { flex: 1, height: '100%' },
  mapPinWrap: { position: 'absolute', left: '50%', top: '50%', marginLeft: -9, marginTop: -9 },
  mapPinDot: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#ef4444', borderWidth: 3, borderColor: '#ffffff' },
  mapBadge: { position: 'absolute', top: 8, left: 8, backgroundColor: 'rgba(15, 23, 42, 0.82)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8 },
  mapBadgeText: { color: '#f8fafc', fontSize: 11, fontWeight: '700' },
  mapAttrib: { position: 'absolute', bottom: 6, right: 8, backgroundColor: 'rgba(15, 23, 42, 0.72)', paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6 },
  mapAttribText: { color: '#cbd5e1', fontSize: 9 },
  errorBox: { backgroundColor: '#7f1d1d', borderRadius: 12, padding: 12, marginBottom: 14 },
  errorText: { color: '#fecaca', fontSize: 13 },
});
