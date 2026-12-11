package com.batu.geminiatmos;

import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;
import java.io.File;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        File otaDir = new File(getFilesDir(), "ota-dist");
        File otaIndex = new File(otaDir, "index.html");
        if (otaIndex.exists() && this.bridge != null) {
            this.bridge.setServerBasePath(otaDir.getAbsolutePath());
        }
    }
}
