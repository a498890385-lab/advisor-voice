package com.mosi.advisor;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(MossSocketPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
