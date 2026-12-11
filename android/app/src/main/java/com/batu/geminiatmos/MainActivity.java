package com.batu.geminiatmos;

import android.Manifest;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.util.concurrent.TimeUnit;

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
        public float getPressureHpa() {
            return hasPressureSensor ? latestPressureHpa : -1.0f;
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
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        // Hardware Barometer Sensor
        sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager != null) {
            pressureSensor = sensorManager.getDefaultSensor(Sensor.TYPE_PRESSURE);
            hasPressureSensor = (pressureSensor != null);
        }

        // Register AndroidNativeBridge on WebView
        if (this.bridge != null && this.bridge.getWebView() != null) {
            this.bridge.getWebView().addJavascriptInterface(new AtmosNativeBridge(this), "AndroidNativeBridge");
        }

        // Preserve OTA live directory routing
        File otaDir = new File(getFilesDir(), "ota-dist");
        File otaIndex = new File(otaDir, "index.html");
        if (otaIndex.exists() && this.bridge != null) {
            this.bridge.setServerBasePath(otaDir.getAbsolutePath());
        }

        // Request POST_NOTIFICATIONS runtime permission on Android 13+
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, 401);
            }
        }

        // Schedule periodic 60-minute background hazard check
        try {
            Constraints constraints = new Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build();
            PeriodicWorkRequest workReq = new PeriodicWorkRequest.Builder(WeatherAlertWorker.class, 60, TimeUnit.MINUTES)
                    .setConstraints(constraints)
                    .build();
            WorkManager.getInstance(this).enqueueUniquePeriodicWork(
                    "atmos_bg_weather_alert",
                    ExistingPeriodicWorkPolicy.KEEP,
                    workReq
            );
        } catch (Exception ignored) {
            // Do not crash launch if WorkManager fails on restricted ROMs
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
