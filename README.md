# Gemini Atmos // Operasyonel Meteoroloji & Yol Analiz İstasyonu

<p align="center">
  <img src="./assets/icon.png" alt="Gemini Atmos Icon" width="108" />
</p>

<p align="center">
  <a href="https://github.com/batus80ef-ctrl/Atmos-weather/releases/latest/download/GeminiAtmos-release.apk">
    <strong>📲 Android APK İndir (Son Sürüm — R8 Üretim)</strong>
  </a>
  &nbsp;•&nbsp;
  <a href="https://github.com/batus80ef-ctrl/Atmos-weather/releases/latest">Son Sürüm Notları &amp; OTA</a>
  &nbsp;•&nbsp;
  <a href="https://github.com/batus80ef-ctrl/Atmos-weather/actions/workflows/build-apk.yml">CI/CD Build Durumu</a>
  &nbsp;•&nbsp;
  <a href="https://batu-portfolio-jet.vercel.app">🌐 Canlı Portfolyo Vitrini</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Platform-Android%20%7C%20Web-0ea5e9?style=flat-square" alt="Platform Android Web" />
  <img src="https://img.shields.io/github/actions/workflow/status/batus80ef-ctrl/Atmos-weather/build-apk.yml?branch=main&style=flat-square&label=APK%20%26%20OTA%20Build" alt="CI Status" />
  <img src="https://img.shields.io/badge/UI-Liquid%20Glass-38bdf8?style=flat-square" alt="Liquid Glass UI" />
  <img src="https://img.shields.io/badge/Build-R8%20Release-8b5cf6?style=flat-square" alt="R8 Release" />
  <img src="https://img.shields.io/badge/OTA-SHA--256%20Verified-10b981?style=flat-square" alt="SHA-256 Verified OTA" />
</p>

### 📱 Ekran Görüntüleri (390×844 Mobil Görünüm)

| Genel Bakış (`Standart` / Hero) | Canlı Radar &amp; Rüzgar Akışı | Atmosfer &amp; `Skew-T Log-P` |
| :---: | :---: | :---: |
| <img src="./docs/screenshots/overview.png" alt="Gemini Atmos Genel Bakış" width="240" /> | <img src="./docs/screenshots/radar.png" alt="Gemini Atmos Canlı Radar" width="240" /> | <img src="./docs/screenshots/atmosphere.png" alt="Gemini Atmos Skew-T Sounding" width="240" /> |

---

## 🇹🇷 Türkçe Özet

**Gemini Atmos**, günlük kullanıcılar için Apple Weather / iOS Liquid Glass estetiğinde sade bir deneyim (**Standart Mod**) sunarken, meteoroloji ve saha operasyonu kullanıcıları için çoklu NWP model füzyonu, Skew-T termodinamik sondaj, karayolu geçit meteorolojisi ve yer istasyonu doğrulaması (**Uzman Mod**) sağlayan yüksek doğruluklu bir mobil/web meteoroloji istasyonudur.

### Öne Çıkan Özellikler

- **Apple Weather / Liquid Glass Arayüz:** `Standart` (sade günlük özet) ve `Uzman` (tam termodinamik telemetri) modları, güneş yüksekliği/bulut/yağışa tepki veren `0.5x DPR` WebGL atmosfer shader'ı (bağlam kaybında otomatik CSS katmanlı gradyan yedeklemeli) ve saatlik/10 günlük interaktif kartlar.
- **Canlı Yağış Radarı & Sinoptik Rüzgar Akışı:** `RainViewer` canlı dBZ radar ekoları, Open-Meteo sinoptik ızgarasından `10m Yüzey`, `850 hPa` ve `500 hPa` akışkan rüzgar partikülleri, Marching Squares izobar eğrileri ve harita üzerinde nokta telemetri sorgusu.
- **Gerçek Karayolu & Geçit Meteorolojisi (4D ETA):** `OSRM` (ve yedek OpenStreetMap sunucusu) üzerinden gerçek karayolu rotası, otomatik zirve/geçit kilitleme, araç tipine göre yan rüzgar (`Crosswind Gust`), asfalt yüzeyi sıcaklığı, gizli buzlanma, Föhn/oroğrafik yağış düzeltmesi ve **En Güvenli Kalkış Saati Danışmanı**.
- **Skew-T Log-P Sondaj, 2.5D Dikey Kesit & Çoklu Model Savaş Odası:** HTML5 Canvas üzerinde canlı `Skew-T Log-P` diyagramı (`T`, `Td`, `LCL`, `CAPE`), iki nokta arası `500 hPa` dikey kesit tüneli ve `ECMWF IFS`, `NOAA GFS`, `DWD ICON` ayrışma saati (*Bifurcation Hour*) analizi.
- **Android Donanım Barometresi & Ana Ekran Widget'ı:** Cihazın `Sensor.TYPE_PRESSURE` donanım barometre sensöründen canlı `hPa` okuması, 4×2 ana ekran widget'ı, `WorkManager` + `BootCompletedReceiver` ile cihaz yeniden başlasa dahi çalışan arka plan kritik hava uyarıları.
- **Dayanıklı Çoklu Veri & SHA-256 OTA Güncelleme:**
  - `65 km` ve `±450 m` rakım uyumluluk filtreli **METAR** yer gözlemi karşılaştırması.
  - Open-Meteo erişilemez veya `429` döndürdüğünde otomatik **MET Norway (`api.met.no`)** yedek beslemesi ve `IndexedDB` çevrimdışı önbellek.
  - Uygulama içi **SHA-256 doğrulamalı**, `ota-staging` kontrollü ve açılış hatasında gömülü sürüme otomatik geri dönen (**Auto-Rollback**) OTA güncelleyici.

### 📲 Android Kurulum Adımları

1. **[Android APK İndir (GeminiAtmos-release.apk)](https://github.com/batus80ef-ctrl/Atmos-weather/releases/latest/download/GeminiAtmos-release.apk)** bağlantısına dokunarak R8 üretim `.apk` dosyasını cihazınıza indirin.
2. İndirilen APK dosyasını açıp yükleyin *(aynı kalıcı imza sertifikası kullanıldığı için mevcut uygulamayı silmeden doğrudan **Güncelle** diyerek üzerine kurabilirsiniz)*.
3. İlk açılışta **Konum** *(GPS & yerel tahmin)* ve **Bildirim** *(arka plan buzlanma/fırtına uyarıları)* izinlerini onaylayın.
4. Sonraki arayüz ve fizik motoru güncellemeleri uygulama içinden **SHA-256 doğrulamalı canlı OTA** ile APK indirmeden otomatik uygulanır.

---

## 🇬🇧 English Summary

**Gemini Atmos** is an operational weather and road-meteorology platform built with Capacitor Android + pure HTML5 Canvas & WebGL, combining an iOS Liquid Glass interface (**Standard Mode**) with multi-model NWP analytics (**Expert Mode**).

- **Multi-Model NWP & Probabilistic Physics:** Fuses `ECMWF IFS`, `NOAA GFS`, and `DWD ICON` with hindcast RMSE bias calibration, Bourgouin vertical phase energy, Nakaya snow crystal morphology, Skew-T Log-P thermodynamic diagrams, and 2.5D vertical cross-sections.
- **Live Radar & OSRM 4D Road Meteorology:** Interactive Leaflet synoptic map (`RainViewer` dBZ radar, multi-altitude wind streamlines, Marching Squares isobars) paired with OSRM highway pass-locked profiles, black-ice detection, crosswind risk, and departure window optimization.
- **Native Android Hardening:** Live `Sensor.TYPE_PRESSURE` barometer bridge, 4×2 Home Widget, boot-persistent `WorkManager` severe weather alerts (`BootCompletedReceiver`), MET Norway fallback + IndexedDB offline cache, and SHA-256 verified OTA bundles with automatic boot rollback.

### Local Web Development

```bash
npm ci
npm run build
npm test
npx cap sync android
```
