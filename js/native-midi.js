// MusiMix — dans l'appli Android, le MIDI passe par Android (fiable) au lieu de celui du navigateur.
// La page garde la même interface que le MIDI du navigateur (requestMIDIAccess) : rien d'autre ne change.
(function () {
  const C = window.Capacitor;
  if (!C || !(C.isNativePlatform ? C.isNativePlatform() : C.platform === 'android')) return;
  const P = 'MusiMixMidi';
  const has = C.isPluginAvailable ? C.isPluginAvailable(P) : !!(C.Plugins && C.Plugins[P]);
  if (!has) return;
  const call = (m, o) => (C.Plugins && C.Plugins[P] && C.Plugins[P][m] ? C.Plugins[P][m](o || {}) : C.nativePromise(P, m, o || {}));
  const listen = (ev, cb) => (C.Plugins && C.Plugins[P] && C.Plugins[P].addListener ? C.Plugins[P].addListener(ev, cb) : C.nativeCallback(P, 'addListener', { eventName: ev }, cb));

  // un tampon peut contenir plusieurs messages (ou un statut implicite) : on les sépare
  const LEN = (st) => (st >= 0xf8 || st === 0xf6 ? 1 : st === 0xf1 || st === 0xf3 || (st & 0xf0) === 0xc0 || (st & 0xf0) === 0xd0 ? 2 : st === 0xf0 ? 0 : 3);
  const running = {};
  function split(port, bytes) {
    const out = [];
    let i = 0;
    while (i < bytes.length) {
      let st = bytes[i];
      if (st < 0x80) { st = running[port]; if (!st) { i++; continue; } } else i++;
      if (st === 0xf0) { const s = [0xf0]; while (i < bytes.length && bytes[i] !== 0xf7) s.push(bytes[i++]); if (i < bytes.length) { s.push(0xf7); i++; } out.push(s); continue; }
      if (st < 0xf0) running[port] = st;
      const n = LEN(st) - 1, m = [st];
      for (let k = 0; k < n && i < bytes.length && bytes[i] < 0x80; k++) m.push(bytes[i++]);
      out.push(m);
    }
    return out;
  }

  let ports = [];
  const accesses = new Set();
  function makePort(info, acc) {
    const p = {
      id: info.id, name: info.name, manufacturer: info.manufacturer || '', type: info.type, version: '', state: 'connected', connection: 'open',
      _h: null, _l: new Set(),
      open() { return Promise.resolve(p); }, close() { return Promise.resolve(p); },
      addEventListener(t, f) { if (t === 'midimessage') p._l.add(f); }, removeEventListener(t, f) { if (t === 'midimessage') p._l.delete(f); },
      get onmidimessage() { return p._h; }, set onmidimessage(f) { p._h = f; },
    };
    if (info.type === 'output') p.send = (data) => { call('send', { port: info.id, data: Array.from(data, (x) => x & 0xff) }).catch(() => {}); };
    p._acc = acc;
    return p;
  }
  function sync(acc) {
    const want = new Map(ports.map((x) => [x.id, x]));
    for (const map of [acc.inputs, acc.outputs]) for (const id of [...map.keys()]) if (!want.has(id)) { const old = map.get(id); old.state = 'disconnected'; map.delete(id); }
    for (const x of ports) {
      const map = x.type === 'input' ? acc.inputs : acc.outputs;
      if (!map.has(x.id)) map.set(x.id, makePort(x, acc));
    }
  }
  function makeAccess(opts) {
    const acc = { inputs: new Map(), outputs: new Map(), sysexEnabled: !!(opts && opts.sysex), onstatechange: null, _l: new Set(),
      addEventListener(t, f) { if (t === 'statechange') acc._l.add(f); }, removeEventListener(t, f) { if (t === 'statechange') acc._l.delete(f); } };
    sync(acc);
    accesses.add(acc);
    return acc;
  }
  let ready = null;
  function start() {
    if (ready) return ready;
    ready = (async () => {
      listen('message', (ev) => {
        if (!ev || !ev.data) return;
        const now = performance.now();
        for (const msg of split(ev.port, ev.data)) {
          const data = Uint8Array.from(msg);
          for (const acc of accesses) {
            const p = acc.inputs.get(ev.port);
            if (!p) continue;
            if (msg[0] === 0xf0 && !acc.sysexEnabled) continue;
            const e = { data, timeStamp: now, target: p, currentTarget: p, type: 'midimessage' };
            try { if (p._h) p._h(e); } catch (err) { console.error(err); }
            for (const f of p._l) { try { f(e); } catch (err) { console.error(err); } }
          }
        }
      });
      listen('devices', (r) => {
        ports = (r && r.ports) || [];
        for (const acc of accesses) {
          sync(acc);
          const e = { type: 'statechange' };
          try { if (acc.onstatechange) acc.onstatechange(e); } catch (err) { console.error(err); }
          for (const f of acc._l) { try { f(e); } catch (err) { console.error(err); } }
        }
      });
      const r = await call('list');
      ports = (r && r.ports) || [];
    })();
    return ready;
  }
  navigator.requestMIDIAccess = async (opts) => { await start(); return makeAccess(opts); };
  window.MUSIMIX_NATIVE_MIDI = true;
})();
