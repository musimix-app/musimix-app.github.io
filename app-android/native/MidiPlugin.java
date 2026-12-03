package io.github.musimixapp;

import android.content.Context;
import android.media.midi.MidiDevice;
import android.media.midi.MidiDeviceInfo;
import android.media.midi.MidiInputPort;
import android.media.midi.MidiManager;
import android.media.midi.MidiOutputPort;
import android.media.midi.MidiReceiver;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.IOException;
import java.util.HashMap;
import java.util.Map;

/**
 * MIDI d'Android pour MusiMix (claviers USB, Zoom R20…) : la page web le reçoit comme le MIDI du navigateur.
 * Ports : "<appareil>-o<n>" = ce qu'on reçoit de l'appareil, "<appareil>-i<n>" = ce qu'on lui envoie.
 */
@CapacitorPlugin(name = "MusiMixMidi")
public class MidiPlugin extends Plugin {
    private MidiManager mm;
    private Handler handler;
    private final Map<Integer, MidiDevice> devices = new HashMap<>();
    private final Map<String, MidiInputPort> sendPorts = new HashMap<>();
    private final Map<String, MidiOutputPort> recvPorts = new HashMap<>();

    @Override
    public void load() {
        mm = (MidiManager) getContext().getSystemService(Context.MIDI_SERVICE);
        HandlerThread t = new HandlerThread("musimix-midi");
        t.start();
        handler = new Handler(t.getLooper());
        if (mm == null) return;
        mm.registerDeviceCallback(new MidiManager.DeviceCallback() {
            @Override public void onDeviceAdded(MidiDeviceInfo info) { openDevice(info); }
            @Override public void onDeviceRemoved(MidiDeviceInfo info) { closeDevice(info.getId()); notifyDevices(); }
        }, handler);
        for (MidiDeviceInfo info : mm.getDevices()) openDevice(info);
    }

    private String nameOf(MidiDeviceInfo info) {
        Bundle p = info.getProperties();
        String n = p.getString(MidiDeviceInfo.PROPERTY_NAME);
        if (n == null || n.isEmpty()) n = p.getString(MidiDeviceInfo.PROPERTY_PRODUCT);
        return n == null ? "Appareil MIDI" : n;
    }

    private String makerOf(MidiDeviceInfo info) {
        String m = info.getProperties().getString(MidiDeviceInfo.PROPERTY_MANUFACTURER);
        return m == null ? "" : m;
    }

    private void openDevice(final MidiDeviceInfo info) {
        if (mm == null || devices.containsKey(info.getId())) return;
        mm.openDevice(info, device -> {
            if (device == null) return;
            devices.put(info.getId(), device);
            int ins = 0, outs = 0;
            for (MidiDeviceInfo.PortInfo pi : info.getPorts()) {
                final int n = pi.getPortNumber();
                if (pi.getType() == MidiDeviceInfo.PortInfo.TYPE_OUTPUT) {
                    MidiOutputPort op = device.openOutputPort(n);
                    if (op == null) continue;
                    final String id = info.getId() + "-o" + n;
                    recvPorts.put(id, op);
                    op.connect(new MidiReceiver() {
                        @Override
                        public void onSend(byte[] msg, int offset, int count, long timestamp) {
                            JSArray data = new JSArray();
                            for (int i = 0; i < count; i++) data.put(msg[offset + i] & 0xff);
                            JSObject ev = new JSObject();
                            ev.put("port", id);
                            ev.put("data", data);
                            notifyListeners("message", ev);
                        }
                    });
                } else {
                    MidiInputPort ip = device.openInputPort(n);
                    if (ip != null) sendPorts.put(info.getId() + "-i" + n, ip);
                }
            }
            notifyDevices();
        }, handler);
    }

    private void closeDevice(int id) {
        String pre = id + "-";
        for (Map.Entry<String, MidiOutputPort> e : recvPorts.entrySet()) if (e.getKey().startsWith(pre)) try { e.getValue().close(); } catch (IOException ignored) {}
        for (Map.Entry<String, MidiInputPort> e : sendPorts.entrySet()) if (e.getKey().startsWith(pre)) try { e.getValue().close(); } catch (IOException ignored) {}
        recvPorts.keySet().removeIf(k -> k.startsWith(pre));
        sendPorts.keySet().removeIf(k -> k.startsWith(pre));
        MidiDevice d = devices.remove(id);
        if (d != null) try { d.close(); } catch (IOException ignored) {}
    }

    private JSObject listJson() {
        JSArray arr = new JSArray();
        if (mm != null) for (MidiDeviceInfo info : mm.getDevices()) {
            if (!devices.containsKey(info.getId())) continue;
            for (MidiDeviceInfo.PortInfo pi : info.getPorts()) {
                boolean recv = pi.getType() == MidiDeviceInfo.PortInfo.TYPE_OUTPUT;
                String id = info.getId() + (recv ? "-o" : "-i") + pi.getPortNumber();
                if (recv ? !recvPorts.containsKey(id) : !sendPorts.containsKey(id)) continue;
                String pn = pi.getName();
                JSObject o = new JSObject();
                o.put("id", id);
                o.put("type", recv ? "input" : "output");
                o.put("name", (pn == null || pn.isEmpty()) ? nameOf(info) : (pn.contains(nameOf(info)) ? pn : nameOf(info) + " " + pn));
                o.put("manufacturer", makerOf(info));
                o.put("usb", info.getType() == MidiDeviceInfo.TYPE_USB);
                arr.put(o);
            }
        }
        JSObject r = new JSObject();
        r.put("ports", arr);
        return r;
    }

    private void notifyDevices() { notifyListeners("devices", listJson()); }

    @PluginMethod
    public void list(PluginCall call) {
        if (mm == null) { call.reject("Pas de MIDI sur cet appareil"); return; }
        call.resolve(listJson());
    }

    @PluginMethod
    public void send(PluginCall call) {
        String id = call.getString("port");
        JSArray data = call.getArray("data");
        MidiInputPort ip = id == null ? null : sendPorts.get(id);
        if (ip == null || data == null) { call.reject("Port MIDI introuvable"); return; }
        try {
            byte[] b = new byte[data.length()];
            for (int i = 0; i < b.length; i++) b[i] = (byte) data.getInt(i);
            ip.send(b, 0, b.length);
            call.resolve();
        } catch (Exception e) {
            call.reject("Envoi MIDI impossible : " + e.getMessage());
        }
    }
}
