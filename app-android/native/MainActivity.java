package io.github.musimixapp;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MidiPlugin.class);
        registerPlugin(AudioInPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
