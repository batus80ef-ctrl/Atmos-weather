package com.batu.geminiatmos;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity implements SensorEventListener {

    private SensorManager sensorManager;
    private Sensor pressureSensor;
    private volatile boolean hasPressureSensor = false;
    private volatile float latestPressureHpa = -1.0f;

    public class AtmosNativeBridge {
        private final Context appCtx;

        AtmosNativeBridge(Context ctx) {
            this.appCtx = ctx.getApplicationContext();
        }

        @JavascriptInterface
        public boolean hasPressureSensor() {
            return hasPressureSensor;
        }

        @JavascriptInterface
        public boolean hasBarometer() {
            return hasPressureSensor;
        }

        @JavascriptInterface
        public float getPressureHpa() {
            return hasPressureSensor ? latestPressureHpa : -1.0f;
        }

        @JavascriptInterface
        public String getNativeVersionName() {
            return BuildConfig.VERSION_NAME;
        }

        @JavascriptInterface
        public int getNativeVersionCode() {
            return BuildConfig.VERSION_CODE;
        }

        @JavascriptInterface
        public void syncLocation(double lat, double lon, String cityName) {
            if (!Double.isFinite(lat) || !Double.isFinite(lon)) return;
            SharedPreferences prefs = appCtx.getSharedPreferences(AtmosWidgetProvider.PREFS_NAME, Context.MODE_PRIVATE);
            SharedPreferences.Editor editor = prefs.edit()
                    .putLong("last_lat_bits", Double.doubleToLongBits(lat))
                    .putLong("last_lon_bits", Double.doubleToLongBits(lon));
            if (cityName != null && !cityName.trim().isEmpty()) {
                editor.putString("widget_city", cityName.trim());
            }
            editor.apply();
        }

        @JavascriptInterface
        public void syncAppState(String jsonStr) {
            if (jsonStr == null || jsonStr.trim().isEmpty()) return;
            try {
                JSONObject obj = new JSONObject(jsonStr);
                double lat = obj.optDouble("lat", Double.NaN);
                double lon = obj.optDouble("lon", Double.NaN);
                String city = obj.optString("cityName", "");
                int elev = obj.optInt("elevation", Integer.MIN_VALUE);
                String unit = obj.optString("unitSystem", "C");
                String mode = obj.optString("experienceMode", "standard");

                SharedPreferences prefs = appCtx.getSharedPreferences(AtmosWidgetProvider.PREFS_NAME, Context.MODE_PRIVATE);
                SharedPreferences.Editor editor = prefs.edit();
                if (Double.isFinite(lat) && Double.isFinite(lon)) {
                    editor.putLong("last_lat_bits", Double.doubleToLongBits(lat));
                    editor.putLong("last_lon_bits", Double.doubleToLongBits(lon));
                }
                if (city != null && !city.trim().isEmpty()) {
                    editor.putString("widget_city", city.trim());
                }
                if (elev != Integer.MIN_VALUE) {
                    editor.putInt("last_elev_m", elev);
                }
                editor.putString("unit_system", unit);
                editor.putString("experience_mode", mode);
                editor.putString("unified_state_json", jsonStr);
                editor.apply();
                if (city != null && !city.trim().isEmpty()) {
                    AtmosWidgetProvider.updateAllWidgets(appCtx);
                }
            } catch (Exception ignored) {
                // Ignore malformed state payload
            }
        }

        @JavascriptInterface
        public void markOtaPending() {
            SharedPreferences prefs = appCtx.getSharedPreferences(AtmosWidgetProvider.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                    .putInt("ota_boot_attempts", 0)
                    .putBoolean("ota_pending", true)
                    .putBoolean("ota_rolled_back", false)
                    .commit();
        }

        @JavascriptInterface
        public void confirmBootSuccess() {
            SharedPreferences prefs = appCtx.getSharedPreferences(AtmosWidgetProvider.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                    .putInt("ota_boot_attempts", 0)
                    .putBoolean("ota_pending", false)
                    .putBoolean("ota_rolled_back", false)
                    .apply();
        }

        @JavascriptInterface
        public boolean wasOtaRolledBack() {
            SharedPreferences prefs = appCtx.getSharedPreferences(AtmosWidgetProvider.PREFS_NAME, Context.MODE_PRIVATE);
            return prefs.getBoolean("ota_rolled_back", false);
        }

        @JavascriptInterface
        public boolean isIgnoringBatteryOptimizations() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
            try {
                PowerManager pm = (PowerManager) appCtx.getSystemService(Context.POWER_SERVICE);
                return pm != null && pm.isIgnoringBatteryOptimizations(appCtx.getPackageName());
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean requestBatteryOptimizationExemption() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS);
                    intent.setData(Uri.parse("package:" + getPackageName()));
                    startActivity(intent);
                } catch (Exception e) {
                    try {
                        Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                        startActivity(fallback);
                    } catch (Exception ignored) {
                        // Settings unavailable
                    }
                }
            });
            return true;
        }

        @JavascriptInterface
        public void updateWidgetData(String city, String temp, String condition, String precip, String updatedTime, double lat, double lon) {
            SharedPreferences prefs = appCtx.getSharedPreferences(AtmosWidgetProvider.PREFS_NAME, Context.MODE_PRIVATE);
            prefs.edit()
                    .putString("widget_city", city != null ? city : "İstanbul")
                    .putString("widget_temp", temp != null ? temp : "--°")
                    .putString("widget_condition", condition != null ? condition : "--")
                    .putString("widget_precip", precip != null ? precip : "Yağış: --")
                    .putString("widget_updated", updatedTime != null ? updatedTime : "--:--")
                    .putLong("last_lat_bits", Double.doubleToLongBits(lat))
                    .putLong("last_lon_bits", Double.doubleToLongBits(lon))
                    .apply();
            AtmosWidgetProvider.updateAllWidgets(appCtx);
        }

        private byte[] fetchBytesFollowRedirects(String urlStr, int timeoutMs) throws Exception {
            String currentUrl = urlStr;
            for (int hop = 0; hop < 6; hop++) {
                HttpURLConnection conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setUseCaches(false);
                conn.setRequestProperty("Cache-Control", "no-cache");
                conn.setRequestProperty("User-Agent", "GeminiAtmos/1.0 (+https://github.com/batus80ef-ctrl/Atmos-weather)");
                int code = conn.getResponseCode();
                if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                    String next = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (next == null || next.isEmpty()) throw new Exception("Empty redirect");
                    currentUrl = new URL(new URL(currentUrl), next).toString();
                    continue;
                }
                if (code != 200) {
                    conn.disconnect();
                    throw new Exception("HTTP " + code);
                }
                try (InputStream is = conn.getInputStream();
                     ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                    byte[] buf = new byte[8192];
                    int n;
                    while ((n = is.read(buf)) != -1) {
                        bos.write(buf, 0, n);
                    }
                    return bos.toByteArray();
                } finally {
                    conn.disconnect();
                }
            }
            throw new Exception("Too many redirects");
        }

        @JavascriptInterface
        public String fetchTextNative(String urlStr) {
            try {
                byte[] data = fetchBytesFollowRedirects(urlStr, 6000);
                return new String(data, StandardCharsets.UTF_8);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public String downloadBinaryBase64(String urlStr) {
            try {
                byte[] data = fetchBytesFollowRedirects(urlStr, 15000);
                return Base64.encodeToString(data, Base64.NO_WRAP);
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean activateOtaAndReload() {
            File otaDir = new File(appCtx.getFilesDir(), "ota-dist");
            File otaIndex = new File(otaDir, "index.html");
            File otaBundle = new File(otaDir, "app.bundle.js");
            if (otaIndex.exists() && otaBundle.exists() && bridge != null) {
                runOnUiThread(() -> bridge.setServerBasePath(otaDir.getAbsolutePath()));
                return true;
            }
            return false;
        }
    }

    private void deleteRecursive(File target) {
        if (target == null || !target.exists()) return;
        File[] children = target.listFiles();
        if (children != null) {
            for (File c : children) deleteRecursive(c);
        }
        target.delete();
    }

    private boolean isOtaNewerOrEqualApk(File otaDir) {
        try {
            PackageInfo pInfo = getPackageManager().getPackageInfo(getPackageName(), 0);
            int apkCode = pInfo.versionCode;
            File metaFile = new File(otaDir, "ota-update.json");
            if (!metaFile.exists()) return true;
            try (FileInputStream fis = new FileInputStream(metaFile);
                 ByteArrayOutputStream bos = new ByteArrayOutputStream()) {
                byte[] buf = new byte[1024];
                int n;
                while ((n = fis.read(buf)) != -1) bos.write(buf, 0, n);
                JSONObject json = new JSONObject(bos.toString(StandardCharsets.UTF_8.name()));
                int otaBuild = json.optInt("buildNumber", 0);
                if (apkCode > 1 && otaBuild > 0 && apkCode > otaBuild) {
                    return false;
                }
            }
        } catch (Exception ignored) {
            // Keep existing OTA folder on parse errors
        }
        return true;
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        SharedPreferences prefs = getSharedPreferences(AtmosWidgetProvider.PREFS_NAME, Context.MODE_PRIVATE);
        int currentApkCode = BuildConfig.VERSION_CODE;
        int installedApkCode = prefs.getInt("installed_apk_version_code", 0);
        File otaDir = new File(getFilesDir(), "ota-dist");
        File otaStagingDir = new File(getFilesDir(), "ota-staging");

        // Purge any leftover OTA cache when a newer native APK is installed
        if (currentApkCode > installedApkCode) {
            if (otaDir.exists()) deleteRecursive(otaDir);
            if (otaStagingDir.exists()) deleteRecursive(otaStagingDir);
            prefs.edit()
                    .putInt("installed_apk_version_code", currentApkCode)
                    .putInt("ota_build_number", currentApkCode)
                    .putInt("ota_boot_attempts", 0)
                    .putBoolean("ota_pending", false)
                    .putBoolean("ota_rolled_back", false)
                    .commit();
        }

        // Automatic OTA validation & rollback guard: require both index.html + app.bundle.js
        // and rollback to embedded assets/public if ota_boot_attempts >= 2 without boot confirmation.
        File otaIndex = new File(otaDir, "index.html");
        File otaBundle = new File(otaDir, "app.bundle.js");
        if (otaDir.exists()) {
            boolean hasRequired = otaIndex.exists() && otaBundle.exists();
            if (!hasRequired || !isOtaNewerOrEqualApk(otaDir)) {
                deleteRecursive(otaDir);
                prefs.edit().putInt("ota_boot_attempts", 0).putBoolean("ota_pending", false).apply();
            } else {
                int attempts = prefs.getInt("ota_boot_attempts", 0) + 1;
                if (attempts >= 2) {
                    deleteRecursive(otaDir);
                    prefs.edit()
                            .putInt("ota_boot_attempts", 0)
                            .putBoolean("ota_pending", false)
                            .putBoolean("ota_rolled_back", true)
                            .commit();
                } else {
                    prefs.edit().putInt("ota_boot_attempts", attempts).commit();
                    if (this.bridge != null) {
                        this.bridge.setServerBasePath(otaDir.getAbsolutePath());
                    }
                }
            }
        }

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        // Register AndroidNativeBridge on WebView
        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().addJavascriptInterface(new AtmosNativeBridge(this), "AndroidNativeBridge");
        }

        // Hardware Barometer Sensor
        sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager != null) {
            pressureSensor = sensorManager.getDefaultSensor(Sensor.TYPE_PRESSURE);
            hasPressureSensor = (pressureSensor != null);
        }

        // Ensure high-priority Android 8+ notification channel exists at launch
        createCriticalNotificationChannel();

        // Request POST_NOTIFICATIONS runtime permission on Android 13+
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, 401);
            }
        }

        // Schedule periodic 60-minute background hazard check
        WeatherAlertWorker.schedulePeriodicAlerts(this);
    }

    private void createCriticalNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                NotificationChannel ch = new NotificationChannel(
                        "atmos_critical_alerts",
                        "Gemini Atmos Kritik Uyarılar",
                        NotificationManager.IMPORTANCE_HIGH
                );
                ch.setDescription("Gizli buzlanma, şiddetli hamle ve yoğun yağış alarmları");
                ch.enableVibration(true);
                nm.createNotificationChannel(ch);
            }
        }
    }

    @Override
    public void onResume() {
        super.onResume();
        if (sensorManager != null && pressureSensor != null) {
            sensorManager.registerListener(this, pressureSensor, SensorManager.SENSOR_DELAY_NORMAL);
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        if (sensorManager != null && pressureSensor != null) {
            sensorManager.unregisterListener(this);
        }
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (event != null && event.sensor.getType() == Sensor.TYPE_PRESSURE && event.values.length > 0) {
            float p = event.values[0];
            if (p > 500.0f && p < 1100.0f) {
                latestPressureHpa = p;
            }
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
        // No action required
    }
}
