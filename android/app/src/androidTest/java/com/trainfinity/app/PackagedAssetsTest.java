package com.trainfinity.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.io.IOException;
import java.util.Arrays;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class PackagedAssetsTest {
    @Test
    public void packagesTheNativeShellWithoutThePwaWorker() throws IOException {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        assertEquals("com.trainfinity.app", context.getPackageName());
        var assets = Arrays.asList(context.getAssets().list("public"));
        assertTrue(assets.contains("index.html"));
        assertFalse(assets.contains("sw.js"));
        assertFalse(assets.contains("manifest.webmanifest"));
    }
}
