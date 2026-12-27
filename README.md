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

### 🖥️ Masaüstü Ekran Görüntüleri (v4.0 Spatial Bento & VisionOS)

| Genel Bakış &amp; 12 Sütunlu Bento Kokpit | Canlı Enstrüman Kadranları &amp; Modüller | 4D Karayolu &amp; Geçit Meteorolojisi |
| :---: | :---: | :---: |
| <img src="./docs/screenshots/desktop_overview.png" alt="Gemini Atmos Masaüstü Genel Bakış" width="300" /> | <img src="./docs/screenshots/desktop_dials.png" alt="Gemini Atmos Masaüstü Enstrüman Kadranları" width="300" /> | <img src="./docs/screenshots/desktop_route.png" alt="Gemini Atmos Masaüstü Rota Analizi" width="300" /> |

### 📱 Ekran Görüntüleri (390×844 Mobil Görünüm)

| Genel Bakış (`Standart` / Hero) | Canlı Radar &amp; Rüzgar Akışı | Atmosfer &amp; `Skew-T Log-P` |
| :---: | :---: | :---: |
| <img src="./docs/screenshots/overview.png" alt="Gemini Atmos Genel Bakış" width="240" /> | <img src="./docs/screenshots/radar.png" alt="Gemini Atmos Canlı Radar" width="240" /> | <img src="./docs/screenshots/atmosphere.png" alt="Gemini Atmos Skew-T Sounding" width="240" /> |

---

## 🇹🇷 Türkçe Özet

**Gemini Atmos**, **v4.0 Spatial Bento & VisionOS** arayüz mimarisiyle günlük kullanıcılar için sade ve sinematik bir deneyim (**Standart Mod**) sunarken, meteoroloji ve saha operasyonu kullanıcıları için çoklu NWP model füzyonu, Skew-T termodinamik sondaj, karayolu geçit meteorolojisi ve yer istasyonu doğrulaması (**Uzman Mod**) sağlayan yüksek doğruluklu bir mobil/web meteoroloji istasyonudur.

### Öne Çıkan Özellikler

- **v4.0 Spatial Desktop Sidebar + 12 Sütunlu Bento Kokpit & Mobil 4 Sekmeli Kapsül Navigasyon:** Masaüstünde kalıcı sol navigasyon rayı (`v4-sidebar`) ve 12 sütunlu dinamik Bento kokpit düzeni (`v4-main-bento-grid`), mobilde ise 4 sekmeli kapsül alt navigasyon (`Özet`, `Radar`, `Atmosfer`, `Rota`); `Plus Jakarta Sans` tipografi, hava durumuna göre dinamik renk/ışık paleti (`clear-day`, `golden-hour`, `snow`, `storm`, `clear-night`, `rain`), `Standart`/`Uzman` mod geçişi ve tek tıkla **Saf Gökyüzü Panorama Modu** (`sky-immersion-btn`).
- **Figma AI 3D VisionOS Hava Durumu Heykelleri & Yeni Uygulama İkonu:** Şeffaf arka planlı, yüksek çözünürlüklü 3D VisionOS hava durumu heykelleri (`assets/weather3d/*.webp` — `sun.webp`, `moon.webp`, `partly.webp`, `rain.webp`, `snow.webp`, `storm.webp`) ve yenilenen **Gemini Atmos** uygulama ikonu (`assets/icon.png`).
- **Sinema Kalitesinde 3D WebGL Atmosfer & Natural Earth 3D Küre:**
  - `ThreeAtmosphereScene.js`: Rayleigh/Mie spektral gökyüzü, GPU `LineSegments` eğik yağış streak parçacıkları, ufukta katmanlı dağ silüeti & kıyı su yansıması ve WebGL bağlam kaybında otomatik CSS katmanlı gradyan yedeklemesi.
  - `ThreeWeatherGlobe.js` + `worldAtlasData.js`: **Natural Earth 110m** gerçek dünya ve Türkiye kıyı çizgisi ile ülke sınırlarına sahip 3D rüzgar akış küresi.
  - **ECharts 24 Saatlik Termal Eğri & Canvas Enstrüman Kadranları:** Tree-shaken `Apache ECharts` (`EChartsPanel.js`) üzerinde 24 saatlik interaktif termal/yağış eğrisi ile HTML5 Canvas rüzgar pusulası ve barometre/trend kadranları (`ui/dashboard.js`).
- **Canlı Yağış Radarı & Sinoptik Rüzgar Akışı:** `RainViewer` canlı dBZ radar ekoları, Open-Meteo sinoptik ızgarasından `10m Yüzey`, `850 hPa` ve `500 hPa` akışkan rüzgar partikülleri, Marching Squares izobar eğrileri ve harita üzerinde nokta telemetri sorgusu.
- **Gerçek Karayolu & Geçit Meteorolojisi (4D ETA):** `OSRM` (ve yedek OpenStreetMap sunucusu) üzerinden gerçek karayolu rotası, otomatik zirve/geçit kilitleme, araç tipine göre yan rüzgar (`Crosswind Gust`), asfalt yüzeyi sıcaklığı, gizli buzlanma, Föhn/oroğrafik yağış düzeltmesi ve **En Güvenli Kalkış Saati Danışmanı**.
- **Skew-T Log-P Sondaj, 2.5D Dikey Kesit & Çoklu Model Savaş Odası:** HTML5 Canvas üzerinde canlı `Skew-T Log-P` diyagramı (`T`, `Td`, `LCL`, `CAPE`), iki nokta arası `500 hPa` dikey kesit tüneli ve `ECMWF IFS`, `NOAA GFS`, `DWD ICON` ayrışma saati (*Bifurcation Hour*) analizi.
- **Android Donanım Barometresi & Ana Ekran Widget'ı:** Cihazın `Sensor.TYPE_PRESSURE` donanım barometre sensöründen canlı `hPa` okuması, 4×2 ana ekran widget'ı, `WorkManager` + `BootCompletedReceiver` ile cihaz yeniden başlasa dahi çalışan arka plan kritik hava uyarıları.
- **Dayanıklı Çoklu Veri & SHA-256 OTA Güncelleme:**
  - `65 km` ve `±450 m` rakım uyumluluk filtreli **METAR** yer gözlemi karşılaştırması.
  - Open-Meteo erişilemez veya `429` döndürdüğünde otomatik **MET Norway (`api.met.no`)** yedek beslemesi ve `IndexedDB` çevrimdışı önbellek.
  - Uygulama içi **SHA-256 doğrulamalı**, `ota-staging` kontrollü ve açılış hatasında gömülü sürüme otomatik geri dönen (**Auto-Rollback**) OTA güncelleyici.
- **v2.0 Veri Füzyonu, Gemini Yapılandırılmış JSON & Modüler Eklentiler:**
  - `WeatherFusionService`: Open-Meteo (`ECMWF`/`GFS`/`ICON`) ile **MET Norway (`api.met.no`)** verisini 2600 ms paralel yarışla çapraz doğrulayan, sonraki 36 saatte aykırı değerleri ağırlıklı olarak bastıran ve tazelik/güven rozetleri üreten füzyon katmanı.
  - `GeminiAdvisorService`: Ham telemetriyi, 6 saatlik basınç/nem trendlerini, rüzgar hamlesini, UV ve hava kalitesini yapılandırılmış JSON'a dönüştürerek anlık yerel eylem önerisi (*giyim, yürüyüş, yağış/fırtına*) üreten; isteğe bağlı kullanıcı API anahtarıyla `gemini-2.5-flash` üzerinden rafine eden danışman.
  - **Modüler `plugins/` Mimarisi:** `PluginRegistry` sözleşmesiyle izole çalışan yerleşik `AirQualityPlugin`, `AstronomyPlugin` ve `SmartCommutePlugin` kartları. Ayrıntılar ve yeni eklenti ekleme rehberi için bkz. **[docs/PLUGINS.md](./docs/PLUGINS.md)**.

### 📲 Android Kurulum Adımları

1. **[Android APK İndir (GeminiAtmos-release.apk)](https://github.com/batus80ef-ctrl/Atmos-weather/releases/latest/download/GeminiAtmos-release.apk)** bağlantısına dokunarak R8 üretim `.apk` dosyasını cihazınıza indirin.
2. İndirilen APK dosyasını açıp yükleyin *(aynı kalıcı imza sertifikası kullanıldığı için mevcut uygulamayı silmeden doğrudan **Güncelle** diyerek üzerine kurabilirsiniz)*.
3. İlk açılışta **Konum** *(GPS & yerel tahmin)* ve **Bildirim** *(arka plan buzlanma/fırtına uyarıları)* izinlerini onaylayın.
4. Sonraki arayüz ve fizik motoru güncellemeleri uygulama içinden **SHA-256 doğrulamalı canlı OTA** ile APK indirmeden otomatik uygulanır.

---

## 🇬🇧 English Summary

**Gemini Atmos** is an operational weather and road-meteorology platform built with Capacitor Android + Three.js WebGL, Apache ECharts, and HTML5 Canvas, combining a **v4.0 Spatial Bento & VisionOS** interface (**Standard Mode**) with multi-model NWP analytics (**Expert Mode**).

- **v4.0 Spatial Bento Cockpit, Mobile Capsule Nav & Figma AI 3D Sculptures:** Persistent desktop left navigation rail (`v4-sidebar`) + 12-column Bento grid (`v4-main-bento-grid`), 4-tab mobile capsule dock (`Özet`, `Radar`, `Atmosfer`, `Rota`), `Plus Jakarta Sans` typography, weather-reactive dynamic lighting/color moods, Pure Sky Panorama mode (`sky-immersion-btn`), transparent Figma AI 3D VisionOS weather sculptures (`assets/weather3d/*.webp`), and a refreshed app icon (`assets/icon.png`).
- **Cinema-Grade 3D WebGL Atmosphere, Natural Earth 3D Globe & Instrument Dials:** `ThreeAtmosphereScene.js` (GPU `LineSegments` slanted rain streaks, layered alpine horizon ridge & coastal water reflection, automatic CSS gradient fallback), `ThreeWeatherGlobe.js` + `worldAtlasData.js` (Natural Earth 110m world/Turkey coastlines & country borders with 3D wind flow arcs), tree-shaken `Apache ECharts` 24h thermal curve (`EChartsPanel.js`), and HTML5 Canvas wind compass & barometer dials (`ui/dashboard.js`).
- **Multi-Model NWP & Probabilistic Physics:** Fuses `ECMWF IFS`, `NOAA GFS`, and `DWD ICON` with hindcast RMSE bias calibration, Bourgouin vertical phase energy, Nakaya snow crystal morphology, Skew-T Log-P thermodynamic diagrams, and 2.5D vertical cross-sections.
- **Live Radar & OSRM 4D Road Meteorology:** Interactive Leaflet synoptic map (`RainViewer` dBZ radar, multi-altitude wind streamlines, Marching Squares isobars) paired with OSRM highway pass-locked profiles, black-ice detection, crosswind risk, and departure window optimization.
- **Native Android Hardening:** Live `Sensor.TYPE_PRESSURE` barometer bridge, 4×2 Home Widget, boot-persistent `WorkManager` severe weather alerts (`BootCompletedReceiver`), MET Norway fallback + IndexedDB offline cache, and SHA-256 verified OTA bundles with automatic boot rollback.
- **v2.0 WeatherFusionService, Gemini Structured JSON & Modular Plugins:** Hybrid Open-Meteo + MET Norway cross-validation (`services/weatherFusionService.js`), structured telemetry JSON action advisor with instant zero-key synthesis and optional `gemini-2.5-flash` refinement (`services/geminiAdvisorService.js`), and an isolated `PluginRegistry` (`AirQualityPlugin`, `AstronomyPlugin`, `SmartCommutePlugin`). See **[docs/PLUGINS.md](./docs/PLUGINS.md)** for contracts and examples.

### Local Web Development

```bash
npm ci
npm run build
npm test
npx cap sync android
```
