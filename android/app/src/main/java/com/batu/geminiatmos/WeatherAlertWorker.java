package com.batu.geminiatmos;

import android.Manifest;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.text.SimpleDateFormat;
import java.util.Calendar;
import java.util.Date;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONObject;

public class WeatherAlertWorker extends Worker {

    private static final String CHANNEL_ID = "atmos_critical_alerts";
    private static final long DEDUP_COOLDOWN_MS = 6L * 3600L * 1000L;

    public static void schedulePeriodicAlerts(Context ctx) {
        if (ctx == null) return;
        try {
            Constraints constraints = new Constraints.Builder()
                    .setRequiredNetworkType(NetworkType.CONNECTED)
                    .build();
            PeriodicWorkRequest workReq = new PeriodicWorkRequest.Builder(WeatherAlertWorker.class, 60, TimeUnit.MINUTES)
                    .setConstraints(constraints)
                    .build();
            WorkManager.getInstance(ctx.getApplicationContext()).enqueueUniquePeriodicWork(
                    "atmos_bg_weather_alert",
                    ExistingPeriodicWorkPolicy.KEEP,
                    workReq
            );
        } catch (Exception ignored) {
            // Avoid crashes on restricted manufacturer ROMs
        }
    }

    public WeatherAlertWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        Context ctx = getApplicationContext();
        SharedPreferences prefs = ctx.getSharedPreferences(AtmosWidgetProvider.PREFS_NAME, Context.MODE_PRIVATE);
        double lat = Double.longBitsToDouble(prefs.getLong("last_lat_bits", Double.doubleToLongBits(41.0082)));
        double lon = Double.longBitsToDouble(prefs.getLong("last_lon_bits", Double.doubleToLongBits(28.9784)));
        String rawCity = prefs.getString("widget_city", "İstanbul");
        String city = (rawCity == null || rawCity.trim().isEmpty()) ? "Seçili Konum" : rawCity.trim();

        HttpURLConnection conn = null;
        try {
            String urlStr = String.format(
                    Locale.US,
                    "https://api.open-meteo.com/v1/forecast?latitude=%.4f&longitude=%.4f&hourly=temperature_2m,relative_humidity_2m,precipitation,snowfall,wind_gusts_10m,precipitation_probability&forecast_days=1&timezone=auto",
                    lat,
                    lon
            );
            conn = (HttpURLConnection) new URL(urlStr).openConnection();
            conn.setConnectTimeout(6000);
            conn.setReadTimeout(6000);
            conn.setRequestMethod("GET");

            if (conn.getResponseCode() != 200) {
                return Result.retry();
            }

            BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream()));
            StringBuilder sb = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) {
                sb.append(line);
            }
            reader.close();

            JSONObject root = new JSONObject(sb.toString());
            JSONObject hourly = root.optJSONObject("hourly");
            if (hourly == null) return Result.success();

            JSONArray temps = hourly.optJSONArray("temperature_2m");
            JSONArray rhs = hourly.optJSONArray("relative_humidity_2m");
            JSONArray precips = hourly.optJSONArray("precipitation");
            JSONArray snows = hourly.optJSONArray("snowfall");
            JSONArray gusts = hourly.optJSONArray("wind_gusts_10m");
            JSONArray probs = hourly.optJSONArray("precipitation_probability");
            if (temps == null || temps.length() == 0) return Result.success();

            int curHour = Math.min(Calendar.getInstance().get(Calendar.HOUR_OF_DAY), temps.length() - 1);
            double curT = temps.optDouble(curHour, 0.0);
            double curSnow = snows != null ? snows.optDouble(curHour, 0.0) : 0.0;
            double curPrecip = precips != null ? precips.optDouble(curHour, 0.0) : 0.0;
            int curProb = probs != null ? probs.optInt(curHour, 0) : 0;

            // Keep Home Widget fresh in background
            String cond = curSnow >= 0.2 ? "Kar Yağışlı" : curPrecip >= 0.2 ? "Yağışlı" : "Parçalı / Açık";
            String timeLabel = new SimpleDateFormat("HH:mm", Locale.getDefault()).format(new Date());
            prefs.edit()
                    .putString("widget_temp", String.format(Locale.US, "%.1f°", curT))
                    .putString("widget_condition", cond)
                    .putString("widget_precip", "Yağış: %" + curProb)
                    .putString("widget_updated", timeLabel)
                    .apply();
            AtmosWidgetProvider.updateAllWidgets(ctx);

            // Scan next 6 hours for severe hazards
            String alertKey = null;
            String alertTitle = null;
            String alertBody = null;
            int endIdx = Math.min(curHour + 6, temps.length());

            for (int i = curHour; i < endIdx; i++) {
                double t = temps.optDouble(i, 10.0);
                double rh = rhs != null ? rhs.optDouble(i, 50.0) : 50.0;
                double gust = gusts != null ? gusts.optDouble(i, 0.0) : 0.0;
                double snow = snows != null ? snows.optDouble(i, 0.0) : 0.0;
                double precip = precips != null ? precips.optDouble(i, 0.0) : 0.0;

                if (t <= 0.0 && rh >= 85.0) {
                    alertKey = "blackice";
                    alertTitle = "Gizli Buzlanma Uyarısı — " + city;
                    alertBody = String.format(Locale.US, "%s için önümüzdeki 6 saatte %.1f°C ve %%%.0f nem ile gizli buzlanma riski.", city, t, rh);
                    break;
                } else if (gust >= 60.0) {
                    alertKey = "wind";
                    alertTitle = "Şiddetli Rüzgar Hamlesi — " + city;
                    alertBody = String.format(Locale.US, "%s çevresinde %.0f km/sa hızında sert rüzgar hamlesi bekleniyor.", city, gust);
                    break;
                } else if (snow >= 1.5 || precip >= 8.0) {
                    alertKey = "precip";
                    alertTitle = (snow >= 1.5 ? "Yoğun Kar Uyarısı — " : "Şiddetli Yağış Uyarısı — ") + city;
                    alertBody = String.format(Locale.US, "%s için saatlik %.1f cm kar / %.1f mm yağış bekleniyor.", city, snow, precip);
                    break;
                }
            }

            if (alertKey != null) {
                String dedupKey = "last_alert_ts_" + alertKey + "_" + city.toLowerCase(Locale.US);
                long lastTs = prefs.getLong(dedupKey, 0L);
                long now = System.currentTimeMillis();
                if (now - lastTs > DEDUP_COOLDOWN_MS) {
                    prefs.edit().putLong(dedupKey, now).apply();
                    sendNotification(ctx, alertTitle, alertBody);
                }
            }

            return Result.success();
        } catch (Exception e) {
            return Result.retry();
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void sendNotification(Context ctx, String title, String body) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                return;
            }
        }

        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "Gemini Atmos Kritik Uyarılar",
                    NotificationManager.IMPORTANCE_HIGH
            );
            ch.setDescription("Gizli buzlanma, şiddetli hamle ve yoğun yağış alarmları");
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        }

        Intent intent = new Intent(ctx, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
                ctx,
                101,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(ctx, CHANNEL_ID)
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setContentIntent(pi)
                .setAutoCancel(true);

        nm.notify(2026, builder.build());
    }
}
