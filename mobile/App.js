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
} from 'react-native';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Svg, { Path, Polygon, Line, Circle, Text as SvgText } from 'react-native-svg';

const API_BASE = 'https://weather-app-nf81.onrender.com';
const GEOCODING_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FAVS_STORAGE_KEY = '@weather_ml_favorites_v1';
const UNIT_STORAGE_KEY = '@weather_ml_unit_v1';

// Pozwala wyświetlać powiadomienia nawet gdy aplikacja jest otwarta
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
});

const DEFAULT_CITIES = [
  { name: 'East Stroudsburg', lat: 40.9995, lon: -75.1813 },
  { name: 'Warszawa', lat: 52.2297, lon: 21.0122 },
  { name: 'Kraków', lat: 50.0647, lon: 19.9450 },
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
              <Line
                x1={padL}
                y1={y}
                x2={W - padR}
                y2={y}
                stroke="#334155"
                strokeWidth="1"
                strokeDasharray="3,3"
              />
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
            <Circle
              cx={getX(idx)}
              cy={getY(temps[idx])}
              r="3.2"
              fill="#f8fafc"
              stroke="#0284c7"
              strokeWidth="1.5"
            />
            <SvgText x={getX(idx)} y={H - 6} fill="#94a3b8" fontSize="10" textAnchor="middle">
              {formatLocalHour(hourly[idx].time_utc)}
            </SvgText>
          </React.Fragment>
        ))}
      </Svg>
      <Text style={styles.chartCaption}>
        Linia: mediana modeli NWP • Pasmo: rozrzut niepewności (±σ) w °{unit}
      </Text>
    </View>
  );
}

export default function App() {
  const [favorites, setFavorites] = useState(DEFAULT_CITIES);
  const [selectedCity, setSelectedCity] = useState(DEFAULT_CITIES[0]);
  const [horizon, setHorizon] = useState('6h');
  const [unit, setUnit] = useState('C');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(false);

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [retraining, setRetraining] = useState(false);
  const [error, setError] = useState(null);
  const notifiedIdsRef = useRef(new Set());

  // Uprawnienia powiadomień + kanał Android
  useEffect(() => {
    (async () => {
      try {
        if (Platform.OS === 'android') {
          await Notifications.setNotificationChannelAsync('weather-alerts', {
            name: 'Alerty pogodowe',
            importance: Notifications.AndroidImportance.HIGH,
            vibrationPattern: [0, 250, 250, 250],
          });
        }
        await Notifications.requestPermissionsAsync();
      } catch {}
    })();
  }, []);

  // Wczytaj zapisane ulubione i jednostkę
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
            setSelectedCity(parsed[0]);
          }
        }
        if (savedUnit === 'C' || savedUnit === 'F') {
          setUnit(savedUnit);
        }
      } catch {}
    })();
  }, []);

  const triggerSystemAlert = async (alert, cityName) => {
    try {
      await Notifications.scheduleNotificationAsync({
        content: {
          title: `Alert pogodowy (${cityName}): ${alert.title}`,
          body: `${alert.message} (ok. ${formatLocalHour(alert.peak_time_utc)})`,
          sound: true,
        },
        trigger: null, // natychmiast
      });
    } catch {}
  };

  const handleSetUnit = async (newUnit) => {
    setUnit(newUnit);
    try {
      await AsyncStorage.setItem(UNIT_STORAGE_KEY, newUnit);
    } catch {}
  };

  const isFavorite = favorites.some((c) => c.name === selectedCity.name);

  const toggleFavorite = async () => {
    let updated;
    if (isFavorite) {
      if (favorites.length <= 1) return;
      updated = favorites.filter((c) => c.name !== selectedCity.name);
    } else {
      updated = [selectedCity, ...favorites];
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

  const loadForecast = useCallback(async (city) => {
    setLoading(true);
    setError(null);
    try {
      const url = `${API_BASE}/api/forecast?lat=${city.lat}&lon=${city.lon}&city=${encodeURIComponent(city.name)}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`Błąd serwera: ${res.status}`);
      const json = await res.json();
      setData(json);

      // Wyślij powiadomienie systemowe dla każdego nowego alertu
      if (Array.isArray(json.alerts)) {
        for (const alert of json.alerts) {
          if (!notifiedIdsRef.current.has(alert.id)) {
            notifiedIdsRef.current.add(alert.id);
            triggerSystemAlert(alert, city.name);
          }
        }
      }
    } catch {
      setError(`Brak połączenia z backendem (${API_BASE}).`);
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
      const url = `${GEOCODING_URL}?name=${encodeURIComponent(text.trim())}&count=5&language=pl&format=json`;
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
    setSelectedCity({ name: label, lat: item.latitude, lon: item.longitude });
    setSearchQuery('');
    setSearchResults([]);
  };

  const handleUseGps = async () => {
    setGpsLoading(true);
    setError(null);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        setError('Brak zgody na dostęp do lokalizacji GPS.');
        return;
      }
      const pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      const { latitude, longitude } = pos.coords;

      let cityName = 'Moja lokalizacja (GPS)';
      try {
        const places = await Location.reverseGeocodeAsync({ latitude, longitude });
        if (places.length > 0) {
          const p = places[0];
          cityName = p.city || p.subregion || p.region || cityName;
        }
      } catch {}

      setSelectedCity({ name: cityName, lat: latitude, lon: longitude });
      setSearchResults([]);
    } catch {
      setError('Nie udało się pobrać pozycji GPS z telefonu.');
    } finally {
      setGpsLoading(false);
    }
  };

  const handleRetrain = async () => {
    setRetraining(true);
    try {
      const url = `${API_BASE}/api/retrain?lat=${selectedCity.lat}&lon=${selectedCity.lon}&years_back=1`;
      const res = await fetch(url, { method: 'POST' });
      if (!res.ok) throw new Error('Błąd treningu');
      await loadForecast(selectedCity);
    } catch {
      setError('Nie udało się uruchomić treningu dla tej lokalizacji.');
    } finally {
      setRetraining(false);
    }
  };

  useEffect(() => {
    loadForecast(selectedCity);
  }, [selectedCity, loadForecast]);

  const pred = data?.predictions?.[horizon] || data?.prediction_6h;
  const current = data?.hourly_24h?.[0];
  const alerts = data?.alerts || [];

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
          <RefreshControl
            refreshing={loading}
            onRefresh={() => loadForecast(selectedCity)}
            tintColor="#38bdf8"
          />
        }
      >
        <View style={styles.topBar}>
          <Text style={styles.header}>Pogoda ML + Ensemble</Text>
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
            placeholder="Szukaj dowolnego miasta..."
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
              <TouchableOpacity
                key={item.id}
                style={styles.dropdownItem}
                onPress={() => pickSearchResult(item)}
              >
                <Text style={styles.dropdownTitle}>{item.name}</Text>
                <Text style={styles.dropdownSub}>
                  {[item.admin1, item.country].filter(Boolean).join(', ')}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.cityRow}>
          {favorites.map((c) => {
            const active = c.name === selectedCity.name;
            return (
              <TouchableOpacity
                key={c.name}
                onPress={() => setSelectedCity(c)}
                style={[styles.cityChip, active && styles.cityChipActive]}
              >
                <Text style={[styles.cityText, active && styles.cityTextActive]}>{c.name}</Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        <View style={styles.locMetaRow}>
          <View style={{ flex: 1 }}>
            <Text style={styles.activeLocation}>
              {selectedCity.name} ({selectedCity.lat.toFixed(2)}, {selectedCity.lon.toFixed(2)})
            </Text>
            {data?.model_location_key && (
              <Text style={styles.cacheInfo}>
                Model ML: siatka {data.model_location_key} ({data.model_cached ? 'aktywny z cache' : 'trenuje się w tle'})
              </Text>
            )}
          </View>
          <TouchableOpacity
            onPress={toggleFavorite}
            style={[styles.favBtn, isFavorite && styles.favBtnSaved]}
          >
            <Text style={[styles.favBtnText, isFavorite && styles.favBtnTextSaved]}>
              {isFavorite ? '★ Zapisane' : '☆ Zapisz'}
            </Text>
          </TouchableOpacity>
        </View>

        {/* BANER ALERTÓW POGODOWYCH */}
        {alerts.length > 0 && (
          <View style={styles.alertsContainer}>
            {alerts.map((a) => (
              <View
                key={a.id}
                style={[
                  styles.alertCard,
                  a.severity === 'high' ? styles.alertHigh : styles.alertMedium,
                ]}
              >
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
            <View style={[styles.card, styles.currentCard]}>
              <Text style={styles.cardLabel}>
                TERAZ ({formatLocalHour(current.time_utc)}) • BIEŻĄCE WARUNKI
              </Text>
              <View style={styles.currentHeroRow}>
                <Text style={styles.currentTemp}>{fmtT(current.temp_c)}</Text>
                <View style={styles.currentSide}>
                  <Text style={styles.currentDetail}>Ciśnienie: {current.pressure_hpa} hPa</Text>
                  <Text style={styles.currentDetail}>Wiatr: {current.wind_kmh} km/h</Text>
                  <Text style={styles.currentDetail}>Zachmurzenie: {current.cloud_cover_pct}%</Text>
                  <Text style={styles.currentDetail}>Opad: {current.precipitation_mm} mm</Text>
                </View>
              </View>
            </View>

            <View style={styles.horizonRow}>
              {HORIZONS.map((h) => {
                const active = horizon === h;
                return (
                  <TouchableOpacity
                    key={h}
                    onPress={() => setHorizon(h)}
                    style={[styles.horizonTab, active && styles.horizonTabActive]}
                  >
                    <Text style={[styles.horizonText, active && styles.horizonTextActive]}>
                      +{h}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.card}>
              <View style={styles.cardHeaderRow}>
                <Text style={styles.cardLabel}>
                  PREDYKCJA +{horizon.toUpperCase()} ({formatLocalDateHour(pred.forecast_time_utc)})
                </Text>
                {pred.confidence_pct != null && (
                  <View style={styles.confBadge}>
                    <Text style={styles.confText}>Pewność {pred.confidence_pct}%</Text>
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
                    Rozkład {pred.ensemble_members} wiązek (ECMWF + GEFS)
                  </Text>
                  <View style={styles.percentileRow}>
                    <View style={styles.percentileCol}>
                      <Text style={styles.pLabel}>P10 (chłodniej)</Text>
                      <Text style={styles.pVal}>{fmtT(pred.ensemble_p10_c)}</Text>
                    </View>
                    <View style={styles.percentileCol}>
                      <Text style={styles.pLabel}>P50 (mediana)</Text>
                      <Text style={[styles.pVal, { color: '#38bdf8' }]}>
                        {fmtT(pred.ensemble_p50_c)}
                      </Text>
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
                  <Text style={styles.metricTitle}>Model ML (ERA5)</Text>
                  <Text style={styles.metricValue}>{fmtT(pred.ml_era5_c)}</Text>
                </View>
                <View style={styles.metricBox}>
                  <Text style={styles.metricTitle}>Szansa opadu</Text>
                  <Text style={[styles.metricValue, { color: '#38bdf8' }]}>
                    {pred.rain_probability_pct}%
                  </Text>
                </View>
              </View>
            </View>

            <View style={styles.card}>
              <Text style={styles.cardLabel}>WYKRES TEMPERATURY I NIEPEWNOŚCI (24H)</Text>
              <TempChart24h hourly={data.hourly_24h} unit={unit} />
            </View>

            <View style={styles.card}>
              <Text style={styles.cardLabel}>
                KLUCZOWE CZYNNIKI DLA OPADÓW (+{horizon.toUpperCase()} • SHAP)
              </Text>
              {pred.top_rain_factors.map((f, idx) => {
                const isUp = f.direction === 'wzrost';
                const barWidth = Math.min(100, Math.abs(f.impact) * 30);
                return (
                  <View key={idx} style={styles.factorRow}>
                    <View style={styles.factorHeader}>
                      <Text style={styles.factorLabel}>{f.label}</Text>
                      <Text style={{ color: isUp ? '#f87171' : '#34d399', fontWeight: '600' }}>
                        {isUp ? '▲ zwiększa' : '▼ zmniejsza'} ({f.impact})
                      </Text>
                    </View>
                    <View style={styles.barBg}>
                      <View
                        style={[
                          styles.barFill,
                          {
                            width: `${barWidth}%`,
                            backgroundColor: isUp ? '#f87171' : '#34d399',
                          },
                        ]}
                      />
                    </View>
                  </View>
                );
              })}
            </View>

            <View style={styles.card}>
              <Text style={styles.cardLabel}>KONSENSUS GODZINOWY (24H)</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                {data.hourly_24h.map((h, i) => (
                  <View key={i} style={styles.hourCard}>
                    <Text style={styles.hourTime}>{formatLocalHour(h.time_utc)}</Text>
                    <Text style={styles.hourTemp}>{toUnit(h.temp_c, unit).toFixed(0)}°</Text>
                    <Text style={styles.hourMeta}>±{toDelta(h.temp_std_c, unit).toFixed(1)}°</Text>
                    <Text style={styles.hourRain}>{h.precipitation_mm} mm</Text>
                    <Text style={styles.hourMeta}>{h.pressure_hpa} hPa</Text>
                  </View>
                ))}
              </ScrollView>
            </View>

            <TouchableOpacity style={styles.retrainBtn} onPress={handleRetrain} disabled={retraining}>
              <Text style={styles.retrainText}>
                {retraining
                  ? 'Uruchamianie treningu w tle...'
                  : `Odśwież trening ML (ERA5) dla: ${selectedCity.name}`}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.testAlertBtn}
              onPress={() =>
                triggerSystemAlert(
                  {
                    title: 'Test alertu (Silny wiatr / Burza)',
                    message: 'Powiadomienia o zagrożeniach pogodowych działają poprawnie.',
                    peak_time_utc: new Date().toISOString(),
                  },
                  selectedCity.name
                )
              }
            >
              <Text style={styles.testAlertText}>Testuj powiadomienie alertu</Text>
            </TouchableOpacity>
          </>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0f172a',
    paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0,
  },
  scroll: { padding: 18, paddingBottom: 40 },
  topBar: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  header: { color: '#f8fafc', fontSize: 22, fontWeight: '700' },
  unitToggle: { flexDirection: 'row', backgroundColor: '#1e293b', borderRadius: 10, padding: 3 },
  unitBtn: { paddingHorizontal: 11, paddingVertical: 5, borderRadius: 8 },
  unitBtnActive: { backgroundColor: '#38bdf8' },
  unitText: { color: '#94a3b8', fontWeight: '700', fontSize: 13 },
  unitTextActive: { color: '#0f172a' },
  searchRow: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  searchInput: {
    flex: 1,
    backgroundColor: '#1e293b',
    color: '#f8fafc',
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
  },
  gpsBtn: { backgroundColor: '#0284c7', borderRadius: 12, paddingHorizontal: 16, justifyContent: 'center' },
  gpsBtnText: { color: '#ffffff', fontWeight: '700', fontSize: 14 },
  dropdown: {
    backgroundColor: '#1e293b',
    borderRadius: 12,
    marginBottom: 12,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: '#334155',
  },
  dropdownItem: { paddingHorizontal: 14, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: '#0f172a' },
  dropdownTitle: { color: '#f8fafc', fontSize: 15, fontWeight: '600' },
  dropdownSub: { color: '#94a3b8', fontSize: 12, marginTop: 2 },
  cityRow: { marginBottom: 10 },
  cityChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, backgroundColor: '#1e293b', marginRight: 8 },
  cityChipActive: { backgroundColor: '#38bdf8' },
  cityText: { color: '#cbd5e1', fontWeight: '600' },
  cityTextActive: { color: '#0f172a' },
  locMetaRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, gap: 8 },
  activeLocation: { color: '#e2e8f0', fontSize: 13, fontWeight: '600' },
  cacheInfo: { color: '#64748b', fontSize: 11, marginTop: 2 },
  favBtn: { backgroundColor: '#1e293b', borderWidth: 1, borderColor: '#334155', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 10 },
  favBtnSaved: { backgroundColor: '#422006', borderColor: '#f59e0b' },
  favBtnText: { color: '#cbd5e1', fontSize: 12, fontWeight: '700' },
  favBtnTextSaved: { color: '#fcd34d' },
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
  currentTemp: { color: '#38bdf8', fontSize: 46, fontWeight: '800' },
  currentSide: { gap: 4, alignItems: 'flex-end' },
  currentDetail: { color: '#cbd5e1', fontSize: 13 },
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
  factorRow: { marginBottom: 12 },
  factorHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  factorLabel: { color: '#e2e8f0', fontSize: 13, flex: 1, marginRight: 8 },
  barBg: { height: 6, backgroundColor: '#0f172a', borderRadius: 4, overflow: 'hidden' },
  barFill: { height: 6, borderRadius: 4 },
  hourCard: {
    backgroundColor: '#0f172a',
    borderRadius: 12,
    padding: 10,
    marginRight: 8,
    alignItems: 'center',
    minWidth: 74,
  },
  hourTime: { color: '#94a3b8', fontSize: 12, marginBottom: 4 },
  hourTemp: { color: '#f8fafc', fontSize: 18, fontWeight: '700' },
  hourMeta: { color: '#64748b', fontSize: 10, marginTop: 2 },
  hourRain: { color: '#38bdf8', fontSize: 11, marginTop: 4 },
  retrainBtn: { backgroundColor: '#0284c7', borderRadius: 14, padding: 15, alignItems: 'center', marginBottom: 10 },
  retrainText: { color: '#ffffff', fontWeight: '700', fontSize: 14 },
  testAlertBtn: {
    backgroundColor: '#1e293b',
    borderWidth: 1,
    borderColor: '#f59e0b',
    borderRadius: 14,
    padding: 13,
    alignItems: 'center',
  },
  testAlertText: { color: '#fcd34d', fontWeight: '700', fontSize: 13 },
  errorBox: { backgroundColor: '#7f1d1d', borderRadius: 12, padding: 12, marginBottom: 14 },
  errorText: { color: '#fecaca', fontSize: 13 },
});
