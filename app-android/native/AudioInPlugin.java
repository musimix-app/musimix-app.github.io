package io.github.musimixapp;

import android.Manifest;
import android.content.ContentValues;
import android.content.Context;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.media.AudioDeviceInfo;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.AudioTimestamp;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.AutomaticGainControl;
import android.media.audiofx.NoiseSuppressor;
import android.util.Base64;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.io.RandomAccessFile;

/**
 * Entrées séparées d'une carte son USB (Zoom R20 en mode Multitrack : 8 entrées).
 * Vumètres de chaque entrée, enregistrement d'une piste WAV 24 bits par entrée, et envoi d'un mélange
 * de quelques entrées à la page (reconnaissance des notes, accordeur…).
 */
@CapacitorPlugin(name = "MusiMixAudioIn", permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "mic") })
public class AudioInPlugin extends Plugin {
    private volatile boolean running = false;
    private Thread thread;
    private AudioRecord rec;
    private int channels = 0, rate = 44100, source = 9;
    private boolean isFloat = true;
    private volatile int[] streamCh = new int[0];
    private volatile boolean recording = false;
    private File[] files;
    private OutputStream[] outs;
    private long[] written;
    private volatile long recStartFrame = -1;
    private long frames = 0;

    private AudioManager am() { return (AudioManager) getContext().getSystemService(Context.AUDIO_SERVICE); }

    private JSArray ints(int[] a) { JSArray r = new JSArray(); if (a != null) for (int x : a) r.put(x); return r; }

    @PluginMethod
    public void info(PluginCall call) {
        JSArray arr = new JSArray();
        for (AudioDeviceInfo d : am().getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            JSObject o = new JSObject();
            o.put("id", d.getId());
            o.put("type", d.getType());
            o.put("usb", d.getType() == AudioDeviceInfo.TYPE_USB_DEVICE || d.getType() == AudioDeviceInfo.TYPE_USB_HEADSET);
            o.put("name", String.valueOf(d.getProductName()));
            o.put("channelCounts", ints(d.getChannelCounts()));
            o.put("indexMasks", ints(d.getChannelIndexMasks()));
            o.put("rates", ints(d.getSampleRates()));
            o.put("encodings", ints(d.getEncodings()));
            arr.put(o);
        }
        JSObject r = new JSObject();
        r.put("devices", arr);
        r.put("running", running);
        r.put("ver", 11); // version du module audio (11 : moyenne des voies, sans volume automatique)
        if (running) { r.put("channels", channels); r.put("rate", rate); r.put("float", isFloat); }
        call.resolve(r);
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (getPermissionState("mic") != PermissionState.GRANTED) { requestPermissionForAlias("mic", call, "micCb"); return; }
        doStart(call);
    }

    @PermissionCallback
    private void micCb(PluginCall call) {
        if (getPermissionState("mic") == PermissionState.GRANTED) doStart(call);
        else call.reject("Accès au micro refusé");
    }

    private AudioDeviceInfo pickDevice(int id) {
        AudioDeviceInfo best = null;
        for (AudioDeviceInfo d : am().getDevices(AudioManager.GET_DEVICES_INPUTS)) {
            if (id >= 0 && d.getId() == id) return d;
            boolean usb = d.getType() == AudioDeviceInfo.TYPE_USB_DEVICE || d.getType() == AudioDeviceInfo.TYPE_USB_HEADSET;
            if (usb && (best == null || maxOf(d.getChannelCounts()) > maxOf(best.getChannelCounts()))) best = d;
        }
        return best;
    }

    private int maxOf(int[] a) { int m = 0; if (a != null) for (int x : a) m = Math.max(m, x); return m; }

    private AudioRecord build(AudioDeviceInfo dev, int ch, int sr, boolean flt, int src) {
        AudioFormat fmt = new AudioFormat.Builder()
            .setEncoding(flt ? AudioFormat.ENCODING_PCM_FLOAT : AudioFormat.ENCODING_PCM_16BIT)
            .setSampleRate(sr)
            .setChannelIndexMask((1 << ch) - 1)
            .build();
        int min = AudioRecord.getMinBufferSize(sr, AudioFormat.CHANNEL_IN_STEREO, flt ? AudioFormat.ENCODING_PCM_FLOAT : AudioFormat.ENCODING_PCM_16BIT);
        int size = Math.max(min * ch, sr / 10 * ch * (flt ? 4 : 2));
        AudioRecord r = new AudioRecord.Builder()
            .setAudioSource(src)
            .setAudioFormat(fmt)
            .setBufferSizeInBytes(size)
            .build();
        if (r.getState() != AudioRecord.STATE_INITIALIZED) { r.release(); return null; }
        if (dev != null) r.setPreferredDevice(dev);
        // aucun traitement automatique : ni volume automatique (il fait monter le son jusqu'à saturer), ni anti-bruit, ni anti-écho
        int sid = r.getAudioSessionId();
        try { if (AutomaticGainControl.isAvailable()) { AutomaticGainControl a = AutomaticGainControl.create(sid); if (a != null) a.setEnabled(false); } } catch (Exception ignored) {}
        try { if (NoiseSuppressor.isAvailable()) { NoiseSuppressor n = NoiseSuppressor.create(sid); if (n != null) n.setEnabled(false); } } catch (Exception ignored) {}
        try { if (AcousticEchoCanceler.isAvailable()) { AcousticEchoCanceler e = AcousticEchoCanceler.create(sid); if (e != null) e.setEnabled(false); } } catch (Exception ignored) {}
        return r;
    }

    private synchronized void doStart(PluginCall call) {
        if (running) { JSObject o = new JSObject(); o.put("channels", channels); o.put("rate", rate); o.put("float", isFloat); call.resolve(o); return; }
        AudioDeviceInfo dev = pickDevice(call.getInt("deviceId", -1));
        int want = call.getInt("channels", dev != null ? Math.max(2, maxOf(dev.getChannelCounts())) : 2);
        int sr = call.getInt("rate", 44100);
        // « Son brut » (UNPROCESSED) : certaines tablettes (Samsung…) ne le gèrent pas avec une carte son USB
        // et livrent du silence sans erreur. La page peut demander une autre source.
        boolean rawOk = "true".equals(am().getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED));
        int src = call.getInt("source", rawOk ? MediaRecorder.AudioSource.UNPROCESSED : MediaRecorder.AudioSource.VOICE_RECOGNITION);
        AudioRecord r = null;
        String err = "";
        for (int ch = want; ch >= 1 && r == null; ch = (ch > 2 ? 2 : ch - 1)) {
            for (int k = 0; k < 2 && r == null; k++) {
                try { r = build(dev, ch, sr, k == 0, src); if (r != null) { channels = ch; isFloat = k == 0; source = src; } } catch (Exception e) { err = e.getMessage(); r = null; }
            }
        }
        if (r == null) { call.reject("Entrée audio impossible à ouvrir" + (err.isEmpty() ? "" : " : " + err)); return; }
        rec = r;
        rate = r.getSampleRate();
        channels = r.getChannelCount();
        try { r.startRecording(); } catch (Exception e) { r.release(); rec = null; call.reject("Démarrage impossible : " + e.getMessage()); return; }
        running = true;
        frames = 0;
        thread = new Thread(this::loop, "musimix-audioin");
        thread.setPriority(Thread.MAX_PRIORITY);
        thread.start();
        JSObject o = new JSObject();
        o.put("channels", channels);
        o.put("rate", rate);
        o.put("float", isFloat);
        o.put("source", source);
        o.put("rawOk", rawOk);
        AudioDeviceInfo routed = r.getRoutedDevice();
        o.put("device", routed != null ? String.valueOf(routed.getProductName()) : (dev != null ? String.valueOf(dev.getProductName()) : ""));
        call.resolve(o);
    }

    private void loop() {
        final int ch = channels;
        final int block = Math.max(256, rate / 50); // 20 ms
        float[] fb = new float[block * ch];
        short[] sb = isFloat ? null : new short[block * ch];
        float[] peak = new float[ch];
        double[] sum = new double[ch];
        int acc = 0;
        final int meterEvery = rate / 15;
        while (running) {
            int n;
            if (isFloat) n = rec.read(fb, 0, fb.length, AudioRecord.READ_BLOCKING);
            else { n = rec.read(sb, 0, sb.length); if (n > 0) for (int i = 0; i < n; i++) fb[i] = sb[i] / 32768f; }
            if (n <= 0) { if (n < 0) break; continue; }
            int fr = n / ch;
            for (int i = 0; i < fr; i++) for (int c = 0; c < ch; c++) {
                float v = fb[i * ch + c];
                float a = Math.abs(v);
                if (a > peak[c]) peak[c] = a;
                sum[c] += v * v;
            }
            // pistes séparées : une par entrée, 24 bits
            if (recording && outs != null) {
                if (recStartFrame < 0) recStartFrame = frames;
                byte[] tmp = new byte[fr * 3];
                for (int c = 0; c < ch; c++) {
                    if (outs[c] == null) continue;
                    for (int i = 0; i < fr; i++) {
                        float v = Math.max(-1f, Math.min(1f, fb[i * ch + c]));
                        int s = Math.round(v * 8388607f);
                        tmp[i * 3] = (byte) s; tmp[i * 3 + 1] = (byte) (s >> 8); tmp[i * 3 + 2] = (byte) (s >> 16);
                    }
                    try { outs[c].write(tmp, 0, fr * 3); written[c] += fr * 3; } catch (IOException ignored) {}
                }
            }
            // mélange de quelques entrées, envoyé à la page (16 bits)
            int[] sc = streamCh;
            if (sc.length > 0) {
                byte[] pcm = new byte[fr * 2];
                for (int i = 0; i < fr; i++) {
                    float v = 0;
                    for (int c : sc) if (c >= 0 && c < ch) v += fb[i * ch + c];
                    if (sc.length > 1) v /= sc.length; // moyenne (pas la somme : en Stereo Mix gauche ≈ droite → niveau doublé, écrêté)
                    int s = Math.round(Math.max(-1f, Math.min(1f, v)) * 32767f);
                    pcm[i * 2] = (byte) s; pcm[i * 2 + 1] = (byte) (s >> 8);
                }
                JSObject ev = new JSObject();
                ev.put("data", Base64.encodeToString(pcm, Base64.NO_WRAP));
                ev.put("frame", frames);
                ev.put("rate", rate);
                notifyListeners("pcm", ev);
            }
            frames += fr;
            acc += fr;
            if (acc >= meterEvery) {
                JSArray pk = new JSArray(), rm = new JSArray();
                for (int c = 0; c < ch; c++) { pk.put((Object) Double.valueOf(Math.round(peak[c] * 1000) / 1000.0)); rm.put((Object) Double.valueOf(Math.round(Math.sqrt(sum[c] / acc) * 1000) / 1000.0)); peak[c] = 0; sum[c] = 0; }
                JSObject ev = new JSObject();
                ev.put("peak", pk); ev.put("rms", rm); ev.put("frame", frames); ev.put("rate", rate);
                ev.put("recFrames", recording && written != null ? Math.max(0, frames - Math.max(0, recStartFrame)) : 0);
                // heure exacte de capture d'une image (horloge murale, en ms) : la page s'en sert pour caler les prises
                try {
                    AudioTimestamp ts = new AudioTimestamp();
                    if (rec.getTimestamp(ts, AudioTimestamp.TIMEBASE_MONOTONIC) == AudioRecord.SUCCESS) {
                        double cap = System.currentTimeMillis() - (System.nanoTime() - ts.nanoTime) / 1e6;
                        ev.put("capFrame", ts.framePosition);
                        ev.put("capMs", cap);
                    }
                } catch (Exception ignored) {}
                notifyListeners("levels", ev);
                acc = 0;
            }
        }
    }

    @PluginMethod
    public void stream(PluginCall call) {
        JSArray a = call.getArray("channels");
        int[] c = new int[a == null ? 0 : a.length()];
        try { for (int i = 0; i < c.length; i++) c[i] = a.getInt(i); } catch (Exception ignored) {}
        streamCh = c;
        call.resolve();
    }

    @PluginMethod
    public void record(PluginCall call) {
        if (!running) { call.reject("Entrées pas ouvertes"); return; }
        JSArray a = call.getArray("channels");
        File dir = new File(getContext().getCacheDir(), "prises");
        dir.mkdirs();
        files = new File[channels]; outs = new OutputStream[channels]; written = new long[channels];
        String stamp = String.valueOf(System.currentTimeMillis());
        try {
            for (int i = 0; a != null && i < a.length(); i++) {
                int c = a.getInt(i);
                if (c < 0 || c >= channels) continue;
                files[c] = new File(dir, "prise-" + stamp + "-in" + (c + 1) + ".wav");
                outs[c] = new BufferedOutputStream(new FileOutputStream(files[c]), 1 << 16);
                outs[c].write(new byte[44]); // en-tête complété à la fin
            }
        } catch (Exception e) { call.reject("Enregistrement impossible : " + e.getMessage()); return; }
        recStartFrame = -1;
        recording = true;
        JSObject o = new JSObject(); o.put("frame", frames); call.resolve(o);
    }

    @PluginMethod
    public void stopRecord(PluginCall call) {
        recording = false;
        try { Thread.sleep(60); } catch (InterruptedException ignored) {}
        JSArray res = new JSArray();
        if (outs != null) for (int c = 0; c < outs.length; c++) {
            if (outs[c] == null) continue;
            try {
                outs[c].close();
                writeHeader(files[c], written[c]);
                JSObject f = new JSObject();
                f.put("channel", c); f.put("path", files[c].getAbsolutePath()); f.put("bytes", written[c] + 44); f.put("frames", written[c] / 3);
                res.put(f);
            } catch (IOException e) { /* fichier perdu */ }
        }
        outs = null;
        JSObject o = new JSObject();
        o.put("files", res); o.put("startFrame", recStartFrame); o.put("rate", rate);
        call.resolve(o);
    }

    private void writeHeader(File f, long data) throws IOException {
        try (RandomAccessFile r = new RandomAccessFile(f, "rw")) {
            int byteRate = rate * 3;
            byte[] h = new byte[44];
            put(h, 0, "RIFF"); le32(h, 4, (int) (36 + data)); put(h, 8, "WAVE"); put(h, 12, "fmt ");
            le32(h, 16, 16); le16(h, 20, 1); le16(h, 22, 1); le32(h, 24, rate); le32(h, 28, byteRate); le16(h, 32, 3); le16(h, 34, 24);
            put(h, 36, "data"); le32(h, 40, (int) data);
            r.seek(0); r.write(h);
        }
    }
    private static void put(byte[] b, int o, String s) { for (int i = 0; i < 4; i++) b[o + i] = (byte) s.charAt(i); }
    private static void le32(byte[] b, int o, int v) { b[o] = (byte) v; b[o + 1] = (byte) (v >> 8); b[o + 2] = (byte) (v >> 16); b[o + 3] = (byte) (v >> 24); }
    private static void le16(byte[] b, int o, int v) { b[o] = (byte) v; b[o + 1] = (byte) (v >> 8); }

    /** Lecture d'un fichier enregistré, par morceaux (base64). */
    @PluginMethod
    public void read(PluginCall call) {
        String p = call.getString("path");
        long off = call.getData().optLong("offset", 0L); // getLong rend 0 quand le nombre arrive comme entier
        int len = call.getInt("length", 1 << 20);
        File f = p == null ? null : new File(p);
        if (f == null || !f.exists() || !f.getAbsolutePath().startsWith(getContext().getCacheDir().getAbsolutePath())) { call.reject("Fichier introuvable"); return; }
        try (RandomAccessFile r = new RandomAccessFile(f, "r")) {
            long size = r.length();
            int n = (int) Math.max(0, Math.min(len, size - off));
            byte[] b = new byte[n];
            r.seek(off); r.readFully(b);
            JSObject o = new JSObject(); o.put("data", Base64.encodeToString(b, Base64.NO_WRAP)); o.put("size", size); o.put("offset", off);
            call.resolve(o);
        } catch (IOException e) { call.reject("Lecture impossible : " + e.getMessage()); }
    }

    @PluginMethod
    public void remove(PluginCall call) {
        String p = call.getString("path");
        if (p != null && p.startsWith(getContext().getCacheDir().getAbsolutePath())) new File(p).delete();
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        running = false; recording = false;
        try { if (thread != null) thread.join(500); } catch (InterruptedException ignored) {}
        if (rec != null) { try { rec.stop(); } catch (Exception ignored) {} rec.release(); rec = null; }
        streamCh = new int[0];
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() { running = false; if (rec != null) { try { rec.stop(); } catch (Exception ignored) {} rec.release(); rec = null; } }

    // ---------- Enregistrer un fichier dans « Téléchargements/MusiMix » (les téléchargements de la page ne marchent pas dans l'appli) ----------
    @PluginMethod
    public void saveChunk(PluginCall call) {
        String name = call.getString("name", "musimix.bin").replaceAll("[\\\\/:*?\"<>|]", "_");
        boolean first = Boolean.TRUE.equals(call.getBoolean("first", false));
        File f = new File(getContext().getCacheDir(), "export-" + name);
        try (FileOutputStream o = new FileOutputStream(f, !first)) {
            o.write(Base64.decode(call.getString("data", ""), Base64.DEFAULT));
            call.resolve();
        } catch (Exception e) { call.reject("Écriture impossible : " + e.getMessage()); }
    }

    @PluginMethod
    public void saveDone(PluginCall call) {
        String name = call.getString("name", "musimix.bin").replaceAll("[\\\\/:*?\"<>|]", "_");
        String mime = call.getString("mime", "application/octet-stream");
        File f = new File(getContext().getCacheDir(), "export-" + name);
        try {
            String where;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, mime);
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/MusiMix");
                Uri u = getContext().getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                if (u == null) throw new IOException("dossier Téléchargements indisponible");
                try (FileInputStream in = new FileInputStream(f); OutputStream out = getContext().getContentResolver().openOutputStream(u)) {
                    byte[] b = new byte[1 << 16]; int n; while ((n = in.read(b)) > 0) out.write(b, 0, n);
                }
                where = "Téléchargements/MusiMix";
            } else {
                File dir = new File(getContext().getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "");
                dir.mkdirs();
                File dst = new File(dir, name);
                try (FileInputStream in = new FileInputStream(f); FileOutputStream out = new FileOutputStream(dst)) {
                    byte[] b = new byte[1 << 16]; int n; while ((n = in.read(b)) > 0) out.write(b, 0, n);
                }
                where = dst.getAbsolutePath();
            }
            f.delete();
            JSObject o = new JSObject(); o.put("where", where); call.resolve(o);
        } catch (Exception e) { f.delete(); call.reject("Enregistrement impossible : " + e.getMessage()); }
    }
}
