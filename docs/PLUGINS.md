# Gemini Atmos v2.0 — Veri Füzyonu, Gemini Advisor & Eklenti Mimarisi

Bu doküman, **Gemini Atmos v2.0** ile gelen hibrit çoklu kaynak füzyon katmanını (`WeatherFusionService`), yapılandırılmış JSON tabanlı eylem danışmanını (`GeminiAdvisorService`) ve modüler `plugins/` sistemini açıklar.

---

## 1. Veri Akışı Özeti

```text
Open-Meteo (ECMWF/GFS/ICON + Ensemble + AQ) ─┐
                                              ├─▶ WeatherFusionService.fetchFusedWeather()
MET Norway (api.met.no, 30 dk IDB TTL) ──────┘        │ (applyFusionLayer + fusionMeta)
                                                       ▼
                                          runAIForecastAnalysis() ──▶ state.analysis
                                                       │
       ┌───────────────────────────────────────────────┴───────────────────────────────────────┐
       ▼                                                                                       ▼
GeminiAdvisorService                                                                PluginRegistry.renderAll()
- buildGeminiStructuredPayload()                                                    - AirQualityPlugin (order: 10)
- synthesizeActionAdvice() (anlık yerel sentez)                                     - AstronomyPlugin (order: 20)
- generateGeminiActionSummary() (opsiyonel gemini-2.5-flash)                        - SmartCommutePlugin (order: 30)
```

---

## 2. `WeatherFusionService` (`services/weatherFusionService.js`)

`WeatherFusionService` (singleton: `weatherFusionService`), birincil **Open-Meteo** çoklu model paketini **MET Norway (`api.met.no`)** verisiyle paralel olarak çapraz doğrular ve tek kaynaklı model sapmalarını bastırır.

### Nasıl Çalışır?

1. **Bloklamayan Paralel Yarış (`fetchFusedWeather`):**
   - `fetchMultiModelWeather(lat, lon, ...)` ile Open-Meteo verisi çekilir.
   - Eşzamanlı olarak `fetchMetNoCached()` çağrısı **2600 ms** zaman aşımı (`Promise.race`) ile yarıştırılır; böylece ikincil servis yanıt vermezse açılış gecikmez.
   - MET Norway yanıtları `IndexedDB` içinde **30 dakika TTL** (`METNO_CACHE_TTL_MS`) ile `metno_xval_v2_<lat>_<lon>` anahtarında saklanır.
   - Arka plan SWR yenilemelerinde `onRevalidated` geri çağrısı `crossValidateAndEnrich(..., waitFull = false)` (`1500 ms` yarış bütçesi) üzerinden füzyon katmanını yeniden uygular.
2. **Ağırlıklı Aykırı Değer Bastırma (`applyFusionLayer`):**
   - `sourceMode` `metno-backup` veya `physics-fallback` değilse ve MET Norway verisi mevcutsa, sonraki **36 saat** boyunca tüm modeller (`primaryBundle.models`) zaman damgasına göre hizalanır (`alignMetNoSnapshot`):
     - **Sıcaklık (`temperature_2m`):** Fark `|ΔT| > 3.0°C` ise `%25` MET Norway + `%75` NWP, aksi halde `%16` MET Norway + `%84` NWP ağırlığı uygulanır.
     - **Bağıl Nem (`relative_humidity_2m`) & Rüzgar (`wind_speed_10m`):** `%84` NWP + `%16` MET Norway karışımı uygulanır.
3. **Tazelik ve Güven Metrikleri (`fusionMeta`):**
   - Dönen pakete `fusionMeta` eklenir: `{ sourcesUsed, crossValidated, fusionConfidencePct, deviations, freshnessState, freshnessBadge, ageLabel, cacheTimestamp }`.
   - `freshnessState` değerleri: `'live'`, `'cached'`, `'backup'`, `'offline-cache'`, `'fallback'`.
   - Çapraz doğrulama güven skoru (`fusionConfidencePct`, `58–98` aralığı), iki kaynak arasındaki sıcaklık, rüzgar ve nem farkından hesaplanır.
4. **6 Saatlik Trend Çıkarımı (`computeSixHourTrends`):**
   - `nowIdx` ile `Math.max(0, nowIdx - 6)` arasındaki basınç (`pressureDelta6hHpa`), nem (`humidityDelta6hPct`) ve sıcaklık (`tempDelta6hC`) değişimlerini çıkararak `"Hızlı Düşüş (Cephe Yaklaşımı)"` gibi etiketler üretir.

---

## 3. `GeminiAdvisorService` (`services/geminiAdvisorService.js`)

`GeminiAdvisorService`, ham meteorolojik dizileri doğrudan LLM'e göndermek yerine önce kompakt ve deterministik bir yapılandırılmış JSON telemetri paketi oluşturur.

### Temel Fonksiyonlar

- **`buildGeminiStructuredPayload(analysis, bundle, offset = 0)`:**
  Tek bir zaman adımı (`analysis.nowIdx + offset`) ve önümüzdeki 6/24 saatlik pencere için şu JSON şemasını üretir:
  - `location`, `timestamp`, `elevationM`
  - `rawMetrics`: `tempC`, `apparentTempC`, `high24hC`, `low24hC`, `humidityPct`, `pressureHpa`, `cloudCoverPct`, `phase`, `precipMmHr`, `precipProbPct`, `next6hMaxPopPct`, `next6hTotalPrecipMm`
  - `trend6h`: `computeSixHourTrends()` çıktısı
  - `windGusts`: `wind10mKmh`, `gust10mKmh`, `next6hMaxGustKmh`, `gustFactor`, `windDirDeg`
  - `uvAndAirQuality`: `uvIndex`, `uvCategory`, `eaqi`, `pm25`, `aqCategory`
  - `confidence`: `overallPct` (`0.55 * fusionConfidencePct + 0.45 * agreementPct`, `[50, 99]`), `label`, `sources`
- **`synthesizeActionAdvice(payload)` (Sıfır Anahtarlı Anlık Sentezleyici):**
  API anahtarı gerektirmeden aynı JSON yükünü tüketir (`source: 'gemini-structured-local'`). Zaman çizelgesi (*timeline slider*) her kaydırıldığında anlık olarak `oneLiner`, `walkScore`, `confidenceBadge` ve `actions` (`clothing`, `outdoorWalk`, `precipAlert`) alanlarını üretir.
- **`generateGeminiActionSummary(analysis, bundle, offset = 0)`:**
  `localStorage` içindeki `atmos_gemini_api_key_v2` (`getSavedGeminiApiKey` / `setSavedGeminiApiKey`) anahtarı tanımlıysa yapılandırılmış JSON yükünü **5500 ms** zaman aşımıyla `gemini-2.5-flash` uç noktasına (`responseMimeType: 'application/json'`) gönderir (`source: 'gemini-live-api'`). Anahtar yoksa, zaman aşımı veya ağ/JSON hatası oluşursa otomatik olarak `synthesizeActionAdvice()` sonucuna düşer.

---

## 4. Modüler `plugins/` Sistemi

Eklenti sistemi, çekirdek UI (`ui/dashboard.js`) dosyasına dokunmadan yeni meteoroloji veya yaşam tarzı kartları eklemeyi sağlar.

### `PluginRegistry` Sözleşmesi (`plugins/pluginRegistry.js`)

Her eklenti nesnesi aşağıdaki sözleşmeye uymalıdır:

| Alan / Metot | Zorunlu | Tip / Varsayılan | Açıklama |
| :--- | :---: | :--- | :--- |
| `id` | Evet | `string` | Benzersiz eklenti kimliği (örn. `'air-quality'`). |
| `compute(context)` | Evet | `(ctx) => object` | Hesaplama fonksiyonu. `badge` ve `tone` (`'good' \| 'neutral' \| 'warn' \| 'danger'`) döndürebilir. |
| `render(data, context)` | Evet | `(data, ctx) => string` | `.plugin-body` içine basılacak HTML string döndürür. |
| `title` | Önerilen | `string` | Kart başlığında gösterilen ad. |
| `icon` | Hayır | `string` (`'🧩'`) | Başlık ikonu. |
| `version` | Hayır | `string` (`'2.0.0'`) | Varsayılan rozet metni (`badge` verilmezse `v${version}`). |
| `order` | Hayır | `number` (`100`) | Kartların sıralama önceliği (küçükten büyüğe). |
| `description` | Hayır | `string` (`''`) | `listPlugins()` çıktısında görünen kısa açıklama. |

**`context` Parametresi:** `app.js` içinden `pluginRegistry.renderAll(pContainer, { analysis: state.analysis, bundle: state.bundle, offset, ui })` şeklinde geçirilir:
- `analysis`: `runAIForecastAnalysis()` çıktısı (`ensemble`, `simRows`, `nowIdx`, `curSim`, `locationName`, vb.)
- `bundle`: `weatherFusionService.fetchFusedWeather()` çıktısı (`latitude`, `longitude`, `airQuality`, `fusionMeta`, vb.)
- `offset`: Zaman çizelgesi saat kaydırma indeksi (`0` = şu an)
- `ui`: `DashboardUI` örneği (`ui.fmtSpeed()`, vb. biçimlendirme yardımcıları)

**Hata İzolasyonu ve Kalıcılık:**
- `evaluateAll(context)` her eklentiyi ayrı `try/catch` bloğunda çalıştırır; bir eklenti hata fırlatırsa diğer kartların render edilmesini engellemez.
- Devre dışı bırakılan eklenti kimlikleri `localStorage` altında `atmos_disabled_plugins_v2` anahtarıyla saklanır (`setEnabled(id, boolean)`, `isEnabled(id)`).
- Tarayıcı konsolunda `window.__ATMOS_PLUGINS__` üzerinden kayıtlı eklentiler incelenebilir veya açılıp kapatılabilir.

### Yerleşik Eklentiler

| Eklenti | Dosya | `id` | `order` | İşlevi |
| :--- | :--- | :--- | :---: | :--- |
| `AirQualityPlugin` | [`plugins/AirQualityPlugin.js`](../plugins/AirQualityPlugin.js) | `'air-quality'` | `10` | `bundle.airQuality` üzerinden EAQI, PM2.5, PM10, O₃, NO₂ ve havalandırma önerisi üretir. |
| `AstronomyPlugin` | [`plugins/AstronomyPlugin.js`](../plugins/AstronomyPlugin.js) | `'astronomy'` | `20` | `computeCelestialState()` ve düşük/yüksek bulutluluk ile gün doğumu/batımı, Altın/Mavi saat, Ay evresi ve gökyüzü netliğini hesaplar. |
| `SmartCommutePlugin` | [`plugins/SmartCommutePlugin.js`](../plugins/SmartCommutePlugin.js) | `'smart-commute'` | `30` | Yağış olasılığı, rüzgar hamlesi, buzlanma riski (`blackIce`), görüş mesafesi ve hissedilen sıcaklıktan `10–100` konfor skoru ile sonraki 12 saatin en uygun zaman penceresini bulur. |

---

## 5. Yeni Eklenti Ekleme Örneği (Kopyala-Yapıştır)

1. `plugins/UvProtectionPlugin.js` dosyasını oluşturun:

```js
/**
 * @file plugins/UvProtectionPlugin.js
 * Modular Plugin: UV Radiation Exposure & Sun Protection Window.
 */

import { clamp, safeNum } from '../services/weatherService.js';

export const UvProtectionPlugin = {
  id: 'uv-protection',
  title: 'UV & Güneş Koruması',
  icon: '☀️',
  version: '2.0.0',
  order: 40,
  description: 'Anlık UV indeksi ve SPF güneş koruma önerisi.',

  compute({ analysis, offset = 0 }) {
    const ens = analysis.ensemble;
    const idx = clamp(analysis.nowIdx + offset, 0, Math.max(0, (ens?.times?.length || 1) - 1));
    const uv = Number(safeNum(ens?.uv_index?.[idx], 0).toFixed(1));

    let tone = 'good';
    let level = 'Düşük';
    let advice = 'Ek güneş koruması gerekmiyor.';

    if (uv >= 8) {
      tone = 'danger';
      level = 'Çok Yüksek';
      advice = '11:00–16:00 arası gölgede kalın; SPF 50+ ve şapka kullanın.';
    } else if (uv >= 6) {
      tone = 'warn';
      level = 'Yüksek';
      advice = 'SPF 30+ güneş kremi ve UV400 gözlük önerilir.';
    } else if (uv >= 3) {
      tone = 'neutral';
      level = 'Orta';
      advice = 'Uzun süre açık alanda kalınacaksa güneş kremi uygulayın.';
    }

    return {
      uv,
      level,
      tone,
      badge: `UV ${uv} • ${level}`,
      advice
    };
  },

  render(d) {
    return `
      <div class="plugin-kpi-row">
        <div><span>UV İndeksi</span><strong>${d.uv}</strong></div>
        <div><span>Risk Seviyesi</span><strong>${d.level}</strong></div>
      </div>
      <p class="plugin-note">${d.advice}</p>
    `;
  }
};
```

2. `app.js` içinde eklentiyi içe aktarıp `pluginRegistry` zincirine ekleyin:

```js
import { UvProtectionPlugin } from './plugins/UvProtectionPlugin.js';

pluginRegistry
  .register(AirQualityPlugin)
  .register(AstronomyPlugin)
  .register(SmartCommutePlugin)
  .register(UvProtectionPlugin);
```

3. Paketi derleyip doğrulayın:

```bash
npm run build
npm test
```
