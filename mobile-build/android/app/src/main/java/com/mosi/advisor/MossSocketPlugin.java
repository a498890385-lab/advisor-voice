package com.mosi.advisor;

import android.content.Intent;

import androidx.annotation.NonNull;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.concurrent.TimeUnit;

import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.WebSocket;
import okhttp3.WebSocketListener;
import okio.ByteString;

/**
 * Native WebSocket to the MOSS realtime API.
 *
 * A WebView cannot set an Authorization header on a WebSocket upgrade, so the
 * MOSS key has to be attached here, on the native side. The JS side
 * (native-bridge.js) replaces window.WebSocket with a thin adapter over this.
 */
@CapacitorPlugin(name = "MossSocket")
public class MossSocketPlugin extends Plugin {

    private final OkHttpClient client = new OkHttpClient.Builder()
            .pingInterval(20, TimeUnit.SECONDS)
            .build();

    private WebSocket socket;

    @PluginMethod
    public void connect(PluginCall call) {
        String url = call.getString("url");
        String apiKey = call.getString("apiKey", "");
        int generation = call.getInt("generation", 0);
        if (url == null || url.isEmpty()) {
            call.reject("url is required");
            return;
        }

        if (socket != null) {
            socket.close(1000, "reconnect");
            socket = null;
        }

        Request.Builder builder = new Request.Builder().url(url);
        if (apiKey != null && !apiKey.isEmpty()) {
            builder.header("Authorization", "Bearer " + apiKey);
        }

        final boolean[] opened = {false};

        socket = client.newWebSocket(builder.build(), new WebSocketListener() {
            @Override
            public void onOpen(@NonNull WebSocket ws, @NonNull Response response) {
                opened[0] = true;
                call.resolve();
            }

            @Override
            public void onMessage(@NonNull WebSocket ws, @NonNull String text) {
                JSObject payload = new JSObject();
                payload.put("data", text);
                payload.put("binary", false);
                emit("message", payload, generation);
            }

            @Override
            public void onMessage(@NonNull WebSocket ws, @NonNull ByteString bytes) {
                JSObject payload = new JSObject();
                payload.put("data", bytes.base64());
                payload.put("binary", true);
                emit("message", payload, generation);
            }

            @Override
            public void onClosing(@NonNull WebSocket ws, int code, @NonNull String reason) {
                JSObject payload = new JSObject();
                payload.put("code", code);
                payload.put("reason", reason);
                emit("closed", payload, generation);
            }

            @Override
            public void onClosed(@NonNull WebSocket ws, int code, @NonNull String reason) {
                JSObject payload = new JSObject();
                payload.put("code", code);
                payload.put("reason", reason);
                emit("closed", payload, generation);
            }

            @Override
            public void onFailure(@NonNull WebSocket ws, @NonNull Throwable t, Response response) {
                if (!opened[0]) {
                    opened[0] = true;
                    call.reject("WebSocket failed: " + t.getMessage());
                }
                JSObject payload = new JSObject();
                payload.put("message", String.valueOf(t.getMessage()));
                if (response != null) payload.put("status", response.code());
                emit("failure", payload, generation);
            }
        });
    }

    @PluginMethod
    public void send(PluginCall call) {
        String data = call.getString("data", "");
        boolean binary = Boolean.TRUE.equals(call.getBoolean("binary", false));
        if (socket == null) {
            call.reject("socket is not connected");
            return;
        }
        boolean ok = binary ? socket.send(ByteString.decodeBase64(data)) : socket.send(data);
        if (ok) call.resolve();
        else call.reject("send failed");
    }

    @PluginMethod
    public void close(PluginCall call) {
        if (socket != null) {
            socket.close(1000, "client closed");
            socket = null;
        }
        call.resolve();
    }

    /** Opens the system share sheet with plain text (used for history export). */
    @PluginMethod
    public void shareText(PluginCall call) {
        String text = call.getString("text", "");
        String title = call.getString("title", "导出");
        if (text == null || text.isEmpty()) {
            call.reject("text is required");
            return;
        }
        bridge.executeOnMainThread(() -> {
            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType("text/plain");
            intent.putExtra(Intent.EXTRA_SUBJECT, title);
            intent.putExtra(Intent.EXTRA_TEXT, text);
            getActivity().startActivity(Intent.createChooser(intent, title));
        });
        call.resolve();
    }

    private void emit(String event, JSObject payload, int generation) {
        bridge.executeOnMainThread(() -> notifyListeners(event, payload));
    }
}
