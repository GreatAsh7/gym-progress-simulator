// 3D body for the gym simulator. Needs three.js (global THREE) loaded first.
// window.GymBody3D.create({stage, tip, label, onFail}) -> {set(frame), setHeat(on), view(rad), resize()} or null.
// frame = {sex:'m'|'f', bf:0..1, ratio:{muscle: mass/start}, prog:{muscle: 0..1 toward the natural ceiling}, heightCm}
// The body is the MakeHuman base mesh (CC0). Each vertex blends a 3x3 grid of artist-made shapes
// (min/average/max muscle x min/average/max weight); muscle masks give every vertex its own muscle level.
(function () {
  'use strict';
  const T = window.THREE;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const M_OVER = .3;   // how far past the most muscular shape a flexed muscle may go
  const lin = c => { c /= 255; return c <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); };
  const b64 = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
  const pre = () => window.__GYMBODY;
  const getMeta = () => pre() ? Promise.resolve(pre().meta) : fetch('body.json').then(r => { if (!r.ok) throw new Error('body.json'); return r.json(); });
  // optional: sizes fitted to measured people plus a tape-measure table of the mesh (blender/calibrate_mesh.py)
  const getCalib = () => pre() ? Promise.resolve(pre().calib || null) : fetch('calib.json').then(r => r.ok ? r.json() : null).catch(() => null);
  // weight-axis value at which a site of the mesh has the wanted circumference (cm, at the mesh's own height) for muscle value m
  function solveW(cal, sex, id, m, target) {
    const T = cal.table[sex][id], mg = cal.mg, wg = cal.wg, st = wg[1] - wg[0]; if (!T || !(target > 0)) return null;
    const x = clamp((m - mg[0]) / (mg[1] - mg[0]), 0, mg.length - 1.001), i = Math.floor(x), f = x - i, row = j => T[i][j] * (1 - f) + T[i + 1][j] * f;
    let prev = row(0), best = 0, bv = prev; if (prev >= target) return wg[0];
    for (let j = 1; j < wg.length; j++) { const c = row(j); if (c >= target) return wg[j - 1] + (target - prev) / (c - prev) * st; if (c > bv) { bv = c; best = j; } prev = c; }
    return wg[best];
  }
  const getBin = s => pre() ? Promise.resolve(new Int16Array(b64(pre()[s]))) : fetch('body-' + s + '.json').then(r => { if (!r.ok) throw new Error('shape'); return r.json(); }).then(j => new Int16Array(b64(j.i16)));
  // The mesh has two artist-made axes: muscle (0 soft, .5 average, 1 athletic and defined) and weight
  // (0 gaunt, .5 average, 1 heavy). Heavy + muscular is a big lifter, heavy + soft is obese.
  // Fat sets a base weight for the whole body; muscle progress adds bulk and definition where it was trained.
  const WFAT = { m: [[0.04, 0.00], [0.08, 0.15], [0.12, 0.38], [0.16, 0.62], [0.20, 0.84], [0.25, 1.00], [0.30, 1.12], [0.35, 1.22], [0.40, 1.32], [0.50, 1.50]], f: [[0.11, 0.00], [0.15, 0.15], [0.19, 0.38], [0.23, 0.62], [0.27, 0.84], [0.32, 1.00], [0.37, 1.12], [0.42, 1.22], [0.47, 1.32], [0.57, 1.50]] };
  const pw = (tab, x) => { if (x <= tab[0][0]) return tab[0][1]; for (let i = 1; i < tab.length; i++) if (x <= tab[i][0]) { const [x0, y0] = tab[i - 1], [x1, y1] = tab[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); } return tab[tab.length - 1][1]; };
  // m = m0 + m1 * progress; trained muscle also adds local bulk on the weight axis (little on the waist, so a lean lifter keeps a tight midsection)
  const TUNES = { m: { m0: .15, m1: .8, mMax: .95, bulk: .45, rest: .32 }, f: { m0: .12, m1: .7, mMax: .8, bulk: .5, rest: .28 } };
  const BULK = { abs: 0, lowb: .4, traps: .55, glutes: 1.1, chest: .5, back: .6, sdelt: .8, fdelt: .8, rdelt: .8, quads: .75, hams: .75, add: .6 }, W_MIN = 0, W_MAX = 2;
  const ease = p => Math.pow(clamp(p, 0, 1.05), .7);   // early gains show most

  const POSES = [{ id: 'relaxed', name: 'Relaxed' }, { id: 'biceps', name: 'Double biceps' }, { id: 'lats', name: 'Lat spread' }, { id: 'abs', name: 'Abs & thighs' }];
  // how much each pose tightens the muscles it shows (added to that region's muscle level)
  const FLEX = { relaxed: {}, biceps: { biceps: .3, triceps: .18, fore: .2, fdelt: .15, sdelt: .15, rdelt: .15, back: .2, traps: .12 }, lats: { back: .32, chest: .15, sdelt: .1, fore: .1 }, abs: { abs: .32, quads: .2, chest: .1, back: .15, add: .1 } };
  const BEST_POSE = { biceps: 'biceps', triceps: 'biceps', fore: 'biceps', fdelt: 'biceps', sdelt: 'biceps', rdelt: 'biceps', traps: 'biceps', back: 'lats', chest: 'lats', abs: 'abs', quads: 'abs', add: 'abs' };
  const BACK_VIEW = { back: 1, traps: 1, lowb: 1, glutes: 1, hams: 1, calves: 1, triceps: 1, rdelt: 1 }, ONE_SIDE = { biceps: 1, triceps: 1, fore: 1, fdelt: 1, sdelt: 1, rdelt: 1, calves: 1 };

  function create(opts) {
    if (!T || !opts || !opts.stage) return null;
    let rd;
    try { rd = new T.WebGLRenderer({ antialias: true, alpha: true }); } catch (e) { return null; }
    const stage = opts.stage, tip = opts.tip;
    if (T.ColorManagement) T.ColorManagement.legacyMode = false;
    rd.outputEncoding = T.sRGBEncoding; rd.toneMapping = T.ACESFilmicToneMapping; rd.toneMappingExposure = 1.05;
    rd.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    rd.shadowMap.enabled = true; rd.shadowMap.type = T.PCFSoftShadowMap;
    stage.prepend(rd.domElement);
    Object.assign(rd.domElement.style, { display: 'block', width: '100%', height: '100%' });
    stage.style.touchAction = 'pan-y';

    const sc = new T.Scene(), cam = new T.PerspectiveCamera(24, 1, .1, 40);
    sc.add(new T.HemisphereLight(0xdfe6f0, 0x5a5048, .42));
    const key = new T.DirectionalLight(0xfff1e0, 2.7); key.position.set(1.1, 3.4, 2.3);   /* not so steep that it rakes down the back and leaves hard-edged dark patches */ key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048); Object.assign(key.shadow.camera, { left: -1.2, right: 1.2, top: 2.2, bottom: -.3, near: .5, far: 9 });
    key.shadow.bias = -.0006; key.shadow.normalBias = .012; key.shadow.radius = 5; sc.add(key);
    const fill = new T.DirectionalLight(0x9fb4d8, .62); fill.position.set(-2.2, 1.4, 2.2); sc.add(fill);
    const rim = new T.DirectionalLight(0xffc9a8, 1.5); rim.position.set(-1.6, 2.4, -2.6); sc.add(rim);
    const rim2 = new T.DirectionalLight(0xffb090, 1.0); rim2.position.set(2.2, 2.0, -2.4);   // strong enough that the far side of the back is not left in the dark sc.add(rim2);
    // lifting platform
    const plat = new T.Mesh(new T.CylinderGeometry(.78, .8, .05, 64), new T.MeshStandardMaterial({ color: 0x08080a, roughness: .95 }));
    plat.position.y = -.025; plat.receiveShadow = true; sc.add(plat);
    const ring = new T.Mesh(new T.TorusGeometry(.78, .009, 8, 96), new T.MeshStandardMaterial({ color: 0xd62828, roughness: .45, emissive: 0x4a0a0a }));
    ring.rotation.x = Math.PI / 2; sc.add(ring);

    const fig = new T.Group(); sc.add(fig);
    let calib = null, meta = null, body = null, frame = null, heat = true, failed = false, pose = 'relaxed', poseFrom = 'relaxed', poseT = 1, poseKey = '', flexA = {}, focusId = null;
    const bins = {}, wanted = {};
    const RED = [lin(226), lin(38), lin(38)], BLUE = [lin(58), lin(120), lin(224)];

    // One step of Loop subdivision as a fixed stencil: every drawn vertex is a weighted mix of computed vertices.
    function subdivide(n, groups) {
      const seen = new Set(), E = new Map(), ea = [], eb = [], opp = [];
      const edge = (a, b, c) => { const k = a < b ? a * n + b : b * n + a; let e = E.get(k); if (e === undefined) { e = ea.length; E.set(k, e); ea.push(Math.min(a, b)); eb.push(Math.max(a, b)); opp.push([]); } if (c >= 0) opp[e].push(c); return e; };
      for (const g of groups) for (let i = 0; i < g.length; i += 3) {
        const a = g[i], b = g[i + 1], c = g[i + 2], t = [a, b, c].sort((x, y) => x - y), key = t[0] + '_' + t[1] + '_' + t[2];
        if (seen.has(key)) continue; seen.add(key);   // the top reuses skin faces: count each face once
        edge(a, b, c); edge(b, c, a); edge(c, a, b);
      }
      const ne = ea.length, N = n + ne, nb = Array.from({ length: n }, () => []), bd = Array.from({ length: n }, () => []);
      for (let e = 0; e < ne; e++) { nb[ea[e]].push(eb[e]); nb[eb[e]].push(ea[e]); if (opp[e].length !== 2) { bd[ea[e]].push(eb[e]); bd[eb[e]].push(ea[e]); } }
      const st = new Uint32Array(N + 1), si = [], sw = [];
      for (let v = 0; v < n; v++) {
        st[v] = si.length;
        if (bd[v].length) { if (bd[v].length === 2) { si.push(v, bd[v][0], bd[v][1]); sw.push(.75, .125, .125); } else { si.push(v); sw.push(1); } }
        else { const k = nb[v].length; if (!k) { si.push(v); sw.push(1); continue; } const be = k === 3 ? 3 / 16 : 3 / (8 * k); si.push(v); sw.push(1 - k * be); for (const u of nb[v]) { si.push(u); sw.push(be); } }
      }
      for (let e = 0; e < ne; e++) {
        st[n + e] = si.length;
        if (opp[e].length === 2) { si.push(ea[e], eb[e], opp[e][0], opp[e][1]); sw.push(.375, .375, .125, .125); } else { si.push(ea[e], eb[e]); sw.push(.5, .5); }
      }
      st[N] = si.length;
      let tot = 0; for (const g of groups) tot += g.length; const index = new Uint32Array(tot * 4); let o = 0;
      const groupsN = groups.map(g => {
        for (let i = 0; i < g.length; i += 3) {
          const a = g[i], b = g[i + 1], c = g[i + 2], ab = n + edge(a, b, -1), bc = n + edge(b, c, -1), ca = n + edge(c, a, -1);
          index.set([a, ab, ca, b, bc, ab, c, ca, bc, ab, bc, ca], o); o += 12;
        }
        return g.length * 4;
      });
      return { N, index, groups: groupsN, st, si: Uint32Array.from(si), sw: Float32Array.from(sw), ea: Uint32Array.from(ea), eb: Uint32Array.from(eb) };
    }
    function build() {
      const n = meta.n, geo = new T.BufferGeometry();
      const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
      // The mesh is drawn one Loop-subdivision step finer than it is computed, so close-ups are smooth instead of faceted.
      const sub = subdivide(n, [meta.skin, meta.shorts, meta.top]), N = sub.N;
      const gp = new Float32Array(N * 3), gc = new Float32Array(N * 3);
      geo.setAttribute('position', new T.BufferAttribute(gp, 3)); geo.setAttribute('color', new T.BufferAttribute(gc, 3));
      geo.setIndex(new T.BufferAttribute(sub.index, 1));
      geo.setAttribute('normal', new T.BufferAttribute(new Float32Array(N * 3), 3));
      const skinM = new T.MeshStandardMaterial({ vertexColors: true, roughness: .58, metalness: 0 });
      const clothM = new T.MeshStandardMaterial({ vertexColors: true, roughness: .9, metalness: 0, side: T.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 });   // drawn a hair nearer, so skin never pokes through at the edges
      // Cloth edges (neckline, armholes, hems, waistband) are cut per pixel from each point's place on the resting body,
      // so they come out as clean curves instead of following the mesh faces.
      const gl = x => { const s = (+x).toFixed(5); return s.indexOf('.') < 0 ? s + '.0' : s; }, C = meta.clo, R = meta.rest;
      const edge = !C || !R ? { top: 'float c = vCut;', shorts: 'float c = vCut;' } : (() => { const t = C.top, S = C.shorts, L = S.legs, v3 = a => 'vec3(' + a.map(gl).join(',') + ')';
        return { top: 'vec3 r = vRest; float qa = abs(r.x) - ' + gl(t[3] + t[2]) + ', qb = r.y - ' + gl(t[1] + t[2]) + '; float hole = ((qa > 0.0 && qb > 0.0) ? min(qa, qb) : -length(vec2(min(qa, 0.0), min(qb, 0.0)))) + ' + gl(t[2]) + ';\nfloat c = max(max(' + gl(t[0]) + ' - r.y, hole), max(' + gl(t[5]) + ' - length(vec2(r.x, (r.y - ' + gl(t[4]) + ') * 0.8)), vCut));',
          shorts: 'vec3 r = vRest; float c = max(r.y - ' + gl(S.yw) + ', r.x >= 0.0 ? dot(r - ' + v3(L[0][0]) + ', ' + v3(L[0][1]) + ') - ' + gl(S.sc) + ' : dot(r - ' + v3(L[1][0]) + ', ' + v3(L[1][1]) + ') - ' + gl(S.sc) + ');' }; })();
      const trim = (off, code) => sh => {
        sh.vertexShader = 'attribute float cut;\nattribute vec3 rest;\nvarying float vCut;\nvarying vec3 vRest;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvCut = cut;\nvRest = rest;\ntransformed += objectNormal * ' + off + ';');
        sh.fragmentShader = 'varying float vCut;\nvarying vec3 vRest;\n' + sh.fragmentShader.replace('void main() {', 'void main() {\n' + code + '\nif (c > 0.0) discard;');
      };
      clothM.onBeforeCompile = trim('0.003', edge.shorts);
      const topM = new T.MeshStandardMaterial({ color: 0x2a2d33, roughness: .8, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 }); topM.onBeforeCompile = trim('0.006', edge.top);
      const cut = new Float32Array(N), rest = new Float32Array(N * 3), tw = new Float32Array(n); for (let i = 0; i < n; i++) cut[i] = meta.cut[i];
      if (R) for (let j = 0; j < R.ix.length; j++) { const v = R.ix[j]; rest[3 * v] = R.p[3 * j] / 1000; rest[3 * v + 1] = R.p[3 * j + 1] / 1000; rest[3 * v + 2] = R.p[3 * j + 2] / 1000; tw[v] = R.w[j] / 255; }
      for (let e = 0; e < sub.ea.length; e++) cut[n + e] = (cut[sub.ea[e]] + cut[sub.eb[e]]) / 2;
      { const raw = rest.slice(0, n * 3), st = sub.st, si = sub.si, sw = sub.sw;   // smoothed exactly like the drawn positions, or the edges kink at every vertex
        for (let v = 0; v < N; v++) { let x = 0, y = 0, z = 0; for (let k = st[v], e = st[v + 1]; k < e; k++) { const i = 3 * si[k], w = sw[k]; x += w * raw[i]; y += w * raw[i + 1]; z += w * raw[i + 2]; } rest[3 * v] = x; rest[3 * v + 1] = y; rest[3 * v + 2] = z; } }
      geo.setAttribute('cut', new T.BufferAttribute(cut, 1)); geo.setAttribute('rest', new T.BufferAttribute(rest, 3));
      // Skin, shorts and top are drawn separately from the same vertices. The cloth's shadow has to be trimmed like the cloth
      // itself, or the untrimmed faces leave a ragged dark band on the skin beside every edge.
      const depthM = new T.MeshDepthMaterial({ depthPacking: T.RGBADepthPacking, side: T.DoubleSide });
      depthM.onBeforeCompile = sh => { sh.vertexShader = 'attribute float cut;\nattribute vec3 rest;\nvarying float vCut;\nvarying vec3 vRest;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvCut = cut;\nvRest = rest;'); sh.fragmentShader = 'varying float vCut;\nvarying vec3 vRest;\n' + sh.fragmentShader.replace('void main() {', 'void main() {\n' + edge.shorts + '\nif (c > 0.0) discard;'); };
      const mesh = new T.Group(); fig.add(mesh);
      [skinM, clothM, topM].forEach((mat, k) => { let o = 0; for (let j = 0; j < k; j++) o += sub.groups[j];
        const g = k ? new T.BufferGeometry() : geo; if (k) { for (const a of ['position', 'color', 'normal', 'cut', 'rest']) g.setAttribute(a, geo.attributes[a]); g.setIndex(geo.index); }
        g.setDrawRange(o, sub.groups[k]); const m = new T.Mesh(g, mat); m.receiveShadow = true; m.castShadow = k < 2; m.frustumCulled = false; if (k === 1) m.customDepthMaterial = depthM; mesh.add(m); });
      const tint = new Float32Array(n * 3); for (let i = 0; i < n * 3; i++) tint[i] = lin(meta.tint[i]);
      const ids = Object.keys(meta.masks), dom = new Int16Array(n).fill(-1), dw = new Uint8Array(n);
      ids.forEach((id, k) => { const m = meta.masks[id]; for (let j = 0; j < m.ix.length; j++) if (m.w[j] > dw[m.ix[j]]) { dw[m.ix[j]] = m.w[j]; dom[m.ix[j]] = k; } });
      const es = new Set(), ix = meta.skin; for (let i = 0; i < ix.length; i += 3) for (let k = 0; k < 3; k++) { const a = ix[i + k], b = ix[i + (k + 1) % 3]; es.add(a < b ? a * n + b : b * n + a); }
      const ed = new Uint32Array(es.size * 2), dg = new Float32Array(n); let ei = 0; for (const e of es) { const a = Math.floor(e / n), b = e % n; ed[ei++] = a; ed[ei++] = b; dg[a]++; dg[b]++; }
      for (let i = 0; i < n; i++) dg[i] = dg[i] ? 1 / dg[i] : 0;
      // elbows: vertices shared between upper arm and forearm, for the bend correction in update()
      const bi = nm => meta.bones.indexOf(nm), hinge = ['.L', '.R'].map(S => {
        const u = [bi('upperarm01' + S), bi('upperarm02' + S)], l = [bi('lowerarm01' + S), bi('lowerarm02' + S)], vs = [];
        for (let v = 0; v < n; v++) { let a = 0, b = 0; for (let k = 0; k < 4; k++) { const w = meta.sw[v * 4 + k], s = meta.si[v * 4 + k]; if (!w) continue; if (u.includes(s)) a += w; else if (l.includes(s)) b += w; } if (a > 4 && b > 4) vs.push(v); }
        return { u, l, vs };
      });
      // eyes
      const cv = document.createElement('canvas'); cv.width = 256; cv.height = 128; const g = cv.getContext('2d');
      g.fillStyle = '#c9c1ba'; g.fillRect(0, 0, 256, 128);
      const ir = g.createRadialGradient(64, 64, 4, 64, 64, 26); ir.addColorStop(0, '#3a2414'); ir.addColorStop(.75, '#5b3a1e'); ir.addColorStop(1, '#2a1a10');
      g.fillStyle = ir; g.beginPath(); g.arc(64, 64, 26, 0, 7); g.fill(); g.fillStyle = '#0a0706'; g.beginPath(); g.arc(64, 64, 9, 0, 7); g.fill();
      const lid = g.createLinearGradient(0, 30, 0, 54); lid.addColorStop(0, 'rgba(30,18,14,.6)'); lid.addColorStop(1, 'rgba(30,18,14,0)'); g.fillStyle = lid; g.fillRect(0, 0, 256, 70);
      g.fillStyle = 'rgba(255,255,255,.85)'; g.beginPath(); g.arc(58, 58, 3, 0, 7); g.fill();
      const et = new T.CanvasTexture(cv); et.encoding = T.sRGBEncoding;
      const eyeM = new T.MeshStandardMaterial({ map: et, roughness: .25 }), eyeG = new T.SphereGeometry(1, 24, 16);
      const eyes = [new T.Mesh(eyeG, eyeM), new T.Mesh(eyeG, eyeM)]; eyes.forEach(e => fig.add(e));
      body = { n, N, sub, ma: new Float32Array(n), up: new Float32Array(n * 3), tmp: new Float32Array(n), t3: new Float32Array(n * 3), pt: (() => { const a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = meta.paint[i] / 255; for (const v of meta.shorts) a[v] = Math.max(a[v], .75); return a; })(),   // growth colours also show on the shorts, or glute growth would be invisible
        aw: (() => { const a = new Float32Array(n), m = meta.masks.abs; if (m) for (let j = 0; j < m.ix.length; j++) a[m.ix[j]] = m.w[j] / 255; return a; })(), gp, gc, geo, pos, col, tint, ids, dom, dw, mesh, eyes, topM, mv: new Float32Array(n), acc: new Float32Array(n), fl: new Float32Array(n), vm: new Float32Array(n * 12), vmA: new Float32Array(n * 12), vmB: new Float32Array(n * 12), bk: new Float32Array(n), cav: new Float32Array(n), ed, dg, hinge, hc: {}, pk: {}, tw, fs: (() => { const a = new Float32Array(n).fill(1); for (let v = 0; v < n; v++) { let h = 0; for (let k = 0; k < 4; k++) if (!/^(spine|clavicle|shoulder|upperarm|lowerarm|wrist|finger|metacarpal|pelvis|upperleg|lowerleg|foot|toe|breast|neck)/.test(meta.bones[meta.si[v * 4 + k]])) h += meta.sw[v * 4 + k] / 255; a[v] = 1 - .75 * h; } return a; })(),   // the face is finely modelled: full crease shading makes it look lumpy
        twv: (() => { const a = []; for (let v = 0; v < n; v++) if (tw[v] > 0) a.push(v); return a; })(), twe: (() => { const a = []; for (let e = 0; e < ed.length; e += 2) if (tw[ed[e]] > 0 || tw[ed[e + 1]] > 0) a.push(ed[e], ed[e + 1]); return a; })() };
    }

    // The bend between two bones as one turn about an axis: angle, axis direction, a point on it, slide along it.
    function screw(B, a, b) {
      const A = a * 12, C = b * 12, R = [], t = [];
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) R[i * 3 + j] = B[C + i * 4] * B[A + j * 4] + B[C + i * 4 + 1] * B[A + j * 4 + 1] + B[C + i * 4 + 2] * B[A + j * 4 + 2];
      for (let i = 0; i < 3; i++) t[i] = B[C + i * 4 + 3] - (R[i * 3] * B[A + 3] + R[i * 3 + 1] * B[A + 7] + R[i * 3 + 2] * B[A + 11]);
      const th = Math.acos(clamp((R[0] + R[4] + R[8] - 1) / 2, -1, 1)); if (th < .05 || th > 3) return null;
      const s2 = 2 * Math.sin(th), n = [(R[7] - R[5]) / s2, (R[2] - R[6]) / s2, (R[3] - R[1]) / s2], tp = n[0] * t[0] + n[1] * t[1] + n[2] * t[2];
      const q = [t[0] - tp * n[0], t[1] - tp * n[1], t[2] - tp * n[2]], ct = 1 / Math.tan(th / 2);
      return { th, n, tp, c: [.5 * (q[0] + (n[1] * q[2] - n[2] * q[1]) * ct), .5 * (q[1] + (n[2] * q[0] - n[0] * q[2]) * ct), .5 * (q[2] + (n[0] * q[1] - n[1] * q[0]) * ct)] };
    }
    // Plain skinning cuts the corner at a bent elbow and the arm loses volume there. Move those vertices onto the arc
    // they would follow if the joint turned them: adds k * (arc position - straight-line position) to pos.
    function bend(sex, ps, k) {
      const B = meta.sex[sex].poses[ps]; if (!B || !k) return; const { up, pos, hinge, hc } = body, si = meta.si, sw = meta.sw;
      hinge.forEach((h, side) => {
        const key = sex + ps + side; if (!(key in hc)) hc[key] = h.u[1] < 0 || h.l[0] < 0 ? null : screw(B, h.u[1], h.l[0]); const S = hc[key]; if (!S) return;
        const { n, c } = S, rotv = (d, a, o) => { const ca = Math.cos(a), sa = Math.sin(a), nd = (n[0] * d[0] + n[1] * d[1] + n[2] * d[2]) * (1 - ca); o[0] = d[0] * ca + (n[1] * d[2] - n[2] * d[1]) * sa + n[0] * nd; o[1] = d[1] * ca + (n[2] * d[0] - n[0] * d[2]) * sa + n[1] * nd; o[2] = d[2] * ca + (n[0] * d[1] - n[1] * d[0]) * sa + n[2] * nd; };
        const pU = [0, 0, 0], pL = [0, 0, 0], d = [0, 0, 0], r1 = [0, 0, 0], r2 = [0, 0, 0];
        for (const v of h.vs) {
          const x = up[3 * v], y = up[3 * v + 1], z = up[3 * v + 2]; let a = 0, b = 0; pU[0] = pU[1] = pU[2] = pL[0] = pL[1] = pL[2] = 0;
          for (let j = 0; j < 4; j++) { const w = sw[v * 4 + j] / 255, s = si[v * 4 + j]; if (!w) continue; const isU = h.u.includes(s), isL = !isU && h.l.includes(s); if (!isU && !isL) continue; const o = s * 12, P = isU ? pU : pL; if (isU) a += w; else b += w;
            P[0] += w * (B[o] * x + B[o + 1] * y + B[o + 2] * z + B[o + 3]); P[1] += w * (B[o + 4] * x + B[o + 5] * y + B[o + 6] * z + B[o + 7]); P[2] += w * (B[o + 8] * x + B[o + 9] * y + B[o + 10] * z + B[o + 11]); }
          const t = b / (a + b); for (let i = 0; i < 3; i++) { pU[i] /= a; pL[i] /= b; d[i] = pU[i] - c[i]; }
          rotv(d, t * S.th, r1); rotv(d, S.th, r2); const g = k * (a + b), i3 = 3 * v;
          for (let i = 0; i < 3; i++) pos[i3 + i] += g * (c[i] + r1[i] + t * S.tp * n[i] + t * (pL[i] - (c[i] + r2[i] + S.tp * n[i])) - ((1 - t) * pU[i] + t * pL[i]));
        }
      });
    }
    // A flexed biceps bunches up into a peak (and the triceps tightens under it): push those vertices out from the arm's axis.
    function peaks(sex, bin) {
      if (body.pk[sex]) return body.pk[sex]; const n = body.n, q = meta.q, out = { v: [], r: [], w: [], id: [] }, si = meta.si, sw = meta.sw;
      const uw = new Float32Array(n); for (let v = 0; v < n; v++) for (let k = 0; k < 4; k++) if (/^upperarm/.test(meta.bones[si[v * 4 + k]])) uw[v] += sw[v * 4 + k] / 255;
      for (const sg of [1, -1]) {
        const ix = []; for (let v = 0; v < n; v++) if (uw[v] > .5 && bin[3 * v] * sg > 0) ix.push(v); if (ix.length < 20) continue;
        const c = [0, 0, 0]; for (const v of ix) for (let k = 0; k < 3; k++) c[k] += bin[3 * v + k] * q / ix.length;
        let ax = [sg * Math.SQRT1_2, -Math.SQRT1_2, 0]; for (let it = 0; it < 40; it++) { const z = [0, 0, 0]; for (const v of ix) { const dx = bin[3 * v] * q - c[0], dy = bin[3 * v + 1] * q - c[1], dz = bin[3 * v + 2] * q - c[2], p = dx * ax[0] + dy * ax[1] + dz * ax[2]; z[0] += p * dx; z[1] += p * dy; z[2] += p * dz; } const l = Math.hypot(z[0], z[1], z[2]); ax = [z[0] / l, z[1] / l, z[2] / l]; }
        if (ax[0] * sg < 0) ax = ax.map(x => -x);   // from shoulder to elbow
        const dd = v => (bin[3 * v] * q - c[0]) * ax[0] + (bin[3 * v + 1] * q - c[1]) * ax[1] + (bin[3 * v + 2] * q - c[2]) * ax[2], ts = ix.map(dd).sort((a, b) => a - b), lo = ts[Math.floor(ts.length * .02)], hi = ts[Math.floor(ts.length * .98)];
        for (const [id, s0, sd, amt] of [['biceps', .44, .2, 1.3], ['triceps', .38, .24, .45]]) { const m = meta.masks[id]; if (!m) continue;
          for (let j = 0; j < m.ix.length; j++) { const v = m.ix[j]; if (bin[3 * v] * sg <= 0 || uw[v] < .15) continue; const t = dd(v), s = (t - lo) / (hi - lo), w = m.w[j] / 255 * Math.exp(-Math.pow((s - s0) / sd, 2)) * amt * Math.min(1, uw[v] / .6); if (w < .01) continue;
            const r = [bin[3 * v] * q - c[0] - t * ax[0], bin[3 * v + 1] * q - c[1] - t * ax[1], bin[3 * v + 2] * q - c[2] - t * ax[2]], l = Math.hypot(r[0], r[1], r[2]) || 1; out.v.push(v); out.r.push(r[0] / l, r[1] / l, r[2] / l); out.w.push(w); out.id.push(id === 'biceps' ? 0 : 1); } }
      }
      return body.pk[sex] = out;
    }

    function update() {
      if (!body || !frame) return;
      const sex = frame.sex === 'f' ? 'f' : 'm', bin = bins[sex];
      if (!bin) { want(sex); return; }
      const { n, pos, col, tint, ids, mv, acc, geo } = body, q = meta.q, sx = meta.sex[sex];
      body.topM.visible = sex === 'f';
      // skinning matrices for the current pose (blended from the previous one while it changes)
      const key = sex + pose, vm = body.vm, vmB = body.vmB, fl = body.fl;
      if (key !== poseKey) {
        const B = sx.poses[pose] || sx.poses.relaxed, si = meta.si, sw = meta.sw; vmB.fill(0);
        for (let v = 0; v < n; v++) for (let k = 0; k < 4; k++) { const w = sw[v * 4 + k] / 255; if (!w) continue; const b = si[v * 4 + k] * 12, o = v * 12; for (let j = 0; j < 12; j++) vmB[o + j] += w * B[b + j]; }
        if (!poseKey || poseKey[0] !== sex) poseT = 1;
        poseKey = key;
      }
      const pt_ = poseT >= 1 ? 1 : poseT * poseT * (3 - 2 * poseT);
      if (pt_ >= 1) vm.set(vmB); else { const A = body.vmA; for (let i = 0; i < n * 12; i++) vm[i] = A[i] + (vmB[i] - A[i]) * pt_; }
      const FB = FLEX[pose] || {};
      // per-vertex training progress and heat
      const P = id => ease(frame.prog && frame.prog[id] != null ? frame.prog[id] : .2);
      const TUNE = window.__TUNE || TUNES[sex], bk = body.bk;
      const leanK = 1 - clamp((frame.bf - (sex === 'f' ? .17 : .1)) / .06, 0, 1);   // a lean waist pulls in and shows its lines
      const wf = frame.w != null ? frame.w : pw(WFAT[sex], frame.bf), LV = { min: 0, average: 1, max: 2 }, N3 = n * 3;
      const keep = Math.max(0, .38 - wf) * 1;   // a very lean body keeps the size of its trained muscles (the weight axis is also the size axis)
      // Fat covers muscle: the more fat, the less of the muscle's surface shape shows. Its size still counts: what is hidden
      // is added back as bulk, so a heavy lifter is thicker than a heavy non-lifter. The stomach is covered first.
      const fo = sex === 'f' ? .07 : 0, cv = clamp((frame.bf - fo - .13) / .27, 0, 1), show = 1 - .85 * cv * cv * (3 - 2 * cv);
      const ca = clamp((frame.bf - fo - .09) / .1, 0, 1), showAbs = 1 - .9 * ca * ca * (3 - 2 * ca);
      const shred = clamp((.1 + fo - frame.bf) / .05, 0, 1) * .14;   // under ~10% the separations get deeper
      let pg = 0; for (const id of ids) pg += P(id); pg /= ids.length || 1;
      const aw = body.aw; mv.fill(pg); acc.fill(0); bk.fill(pg * TUNE.rest); fl.fill(0);
      for (const id of ids) {
        const m = meta.masks[id], d = P(id) - pg, db = P(id) * TUNE.bulk * (BULK[id] != null ? BULK[id] : 1) - pg * TUNE.rest - (id === 'abs' ? .28 * leanK * (.35 + .65 * P(id)) : -P(id) * (keep + (1 - show) * .8));
        const p = ((frame.ratio && frame.ratio[id]) || 1) * 100 - 100, t = p >= 0 ? Math.min(1, p / 25) : -Math.min(1, -p / 8);
        const fx = ((flexA[id] || 0) * (1 - pt_) + (FB[id] || 0) * pt_) * (.45 + .55 * P(id));
        for (let j = 0; j < m.ix.length; j++) { const v = m.ix[j], w = m.w[j] / 255; mv[v] += w * d; bk[v] += w * (db + fx * .8); acc[v] += w * t; fl[v] += w * fx; }
      }
      { const ed = body.ed, dg = body.dg, t = body.tmp;
        for (const f of [mv, bk, fl]) for (let it = 0, ni = f === fl ? 10 : 3; it < ni; it++) { t.fill(0); for (let e = 0; e < ed.length; e += 2) { t[ed[e]] += f[ed[e + 1]]; t[ed[e + 1]] += f[ed[e]]; } for (let v = 0; v < n; v++) if (dg[v]) f[v] = .4 * f[v] + .6 * t[v] * dg[v]; } }
      // Calibrated sizes: when the page passes the circumferences measured people of this build have, each part of the
      // body takes the weight-axis value that gives the mesh that circumference. Muscle definition still comes from above.
      const mOf = v => TUNE.m0 + (Math.min(TUNE.mMax - TUNE.m0, TUNE.m1 * mv[v]) * (1 + shred) + fl[v]) * (show + (showAbs * show - show) * aw[v]);
      let cal = false, refill = null, retape = null;
      if (calib && frame.circ && calib.table[sex]) {
        const hs = clamp((frame.heightCm || 178) / 100 / sx.height, .8, 1.25), ns = calib.sites.length, vs = calib.vs, vw = calib.vw, ma = body.ma, sm = new Float64Array(ns), sn = new Float64Array(ns);
        for (let v = 0; v < n; v++) { const m = ma[v] = mOf(v); for (let k = 0; k < 3; k++) { const w = vw[3 * v + k]; sm[vs[3 * v + k]] += w * m; sn[vs[3 * v + k]] += w; } }
        // Neighbouring parts blend into each other, so the value a part ends up with beside its tape line is not the one
        // asked for. A few rounds of correction close that gap: read the value beside each tape line, nudge, repeat.
        const rg = calib.ring && calib.ring[sex], rw = calib.ringw && calib.ringw[sex], ed = body.ed, dg = body.dg, t = body.tmp, ring = k => rg && rg[calib.sites[k]] && rg[calib.sites[k]].length ? rg[calib.sites[k]] : null;
        const tg = calib.sites.map((id, k) => { let m = sn[k] ? sm[k] / sn[k] : .5; const r = ring(k); if (r) { m = 0; for (const v of r) m += ma[v]; m /= r.length; } const w = solveW(calib, sex, id, m, frame.circ[id] / hs); return w == null ? wf : w; });
        const ws = tg.slice(), tg0 = tg.slice();
        refill = () => { for (let round = 0, nr = rg ? 4 : 1; round < nr; round++) {
          for (let v = 0; v < n; v++) { let a = 0, b = 0; for (let k = 0; k < 3; k++) { const w = vw[3 * v + k]; a += w * ws[vs[3 * v + k]]; b += w; } bk[v] = b ? a / b : wf; }
          for (let it = 0; it < 3; it++) { t.fill(0); for (let e = 0; e < ed.length; e += 2) { t[ed[e]] += bk[ed[e + 1]]; t[ed[e + 1]] += bk[ed[e]]; } for (let v = 0; v < n; v++) if (dg[v]) bk[v] = .4 * bk[v] + .6 * t[v] * dg[v]; }
          if (round < nr - 1) for (let k = 0; k < ns; k++) { const r = ring(k); if (!r) continue; const q = rw && rw[calib.sites[k]]; let e = 0, s = 0; for (let j = 0; j < r.length; j++) { const x = q ? q[j] : 1; e += x * bk[r[j]]; s += x; } ws[k] = clamp(ws[k] + tg[k] - e / s, -.6, 2.8); }
        }
        };
        refill(); cal = true; body.ws = ws;
        // Last check with a real tape: cut the shaped body at chest, waist, hip and thigh, and move each target by the
        // difference. This catches what the vertex values cannot, like a heavy hip hanging into the thigh's tape line.
        if (rg && calib.heights && meta.bones) retape = up => {
          if (!body.nb) { const nb = body.nb = new Uint8Array(n); for (let v = 0; v < n; v++) { let a = 0; for (let k = 0; k < 4; k++) if (/^(upperarm|lowerarm|wrist|finger|metacarpal)/.test(meta.bones[meta.si[v * 4 + k]])) a += meta.sw[v * 4 + k] / 255; nb[v] = a <= .5 ? 1 : 0; } }
          if (!body.te) { const s = new Set(); for (const g of [meta.skin, meta.shorts, meta.top]) if (g) for (let i = 0; i < g.length; i += 3) for (let k = 0; k < 3; k++) { const a = g[i + k], b = g[i + (k + 1) % 3]; s.add(a < b ? a * n + b : b * n + a); } const te = body.te = new Uint32Array(s.size * 2); let j = 0; for (const e of s) { te[j++] = Math.floor(e / n); te[j++] = e % n; } }   // a tape goes over clothes too
          const nb = body.nb, te = body.te, hh = calib.heights[sex]; let y0 = 1e9, y1 = -1e9; for (let v = 0; v < n; v++) { const y = up[3 * v + 1]; if (y < y0) y0 = y; if (y > y1) y1 = y; }
          const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]), half = q => { const h = []; for (const x of q) { while (h.length > 1 && cr(h[h.length - 2], h[h.length - 1], x) <= 0) h.pop(); h.push(x); } h.pop(); return h; };
          const girth = (f, side) => { const yc = y0 + f * (y1 - y0), pts = [];
            for (let e = 0; e < te.length; e += 2) { const a = te[e], b = te[e + 1]; if (!nb[a] || !nb[b]) continue; if (side && !(up[3 * a] > .004 && up[3 * b] > .004)) continue; const da = up[3 * a + 1] - yc, db = up[3 * b + 1] - yc; if ((da > 0) === (db > 0)) continue; const g = da / (da - db); pts.push([up[3 * a] + g * (up[3 * b] - up[3 * a]), up[3 * a + 2] + g * (up[3 * b + 2] - up[3 * a + 2])]); }
            if (pts.length < 3) return 0; pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const H = half(pts).concat(half(pts.slice().reverse())); let L = 0; for (let i = 0; i < H.length; i++) { const a = H[i], b = H[(i + 1) % H.length]; L += Math.hypot(a[0] - b[0], a[1] - b[1]); } return L * 100; };
          // upper arm: tape square to the arm, widest cut in its middle fifth
          const armG = () => { if (!body.ua) { const a = []; for (let v = 0; v < n; v++) { let s = 0; for (let k = 0; k < 4; k++) if (/^upperarm/.test(meta.bones[meta.si[v * 4 + k]])) s += meta.sw[v * 4 + k] / 255; if (s > .5) a.push(v); } body.ua = a; body.uf = new Uint8Array(n); }
            const ix = body.ua.filter(v => up[3 * v] > 0), uf = body.uf; if (ix.length < 20) return 0; uf.fill(0); const c = [0, 0, 0]; for (const v of ix) { uf[v] = 1; for (let k = 0; k < 3; k++) c[k] += up[3 * v + k] / ix.length; }
            let ax = [Math.SQRT1_2, -Math.SQRT1_2, 0]; for (let it = 0; it < 40; it++) { const z = [0, 0, 0]; for (const v of ix) { const dx = up[3 * v] - c[0], dy = up[3 * v + 1] - c[1], dz = up[3 * v + 2] - c[2], p = dx * ax[0] + dy * ax[1] + dz * ax[2]; z[0] += p * dx; z[1] += p * dy; z[2] += p * dz; } const l = Math.hypot(z[0], z[1], z[2]); ax = [z[0] / l, z[1] / l, z[2] / l]; }
            let u = Math.abs(ax[2]) < .9 ? [ax[1], -ax[0], 0] : [0, ax[2], -ax[1]]; const ul = Math.hypot(u[0], u[1], u[2]); u = u.map(x => x / ul); const w = [ax[1] * u[2] - ax[2] * u[1], ax[2] * u[0] - ax[0] * u[2], ax[0] * u[1] - ax[1] * u[0]];
            const d = v => up[3 * v] * ax[0] + up[3 * v + 1] * ax[1] + up[3 * v + 2] * ax[2], ts = ix.map(d).sort((a, b) => a - b), lo = ts[Math.floor(ts.length * .02)], hi = ts[Math.floor(ts.length * .98)]; let best = 0;
            for (let i = 0; i < 9; i++) { const tc = lo + (.4 + .2 * i / 8) * (hi - lo), pts = [];
              for (let e = 0; e < te.length; e += 2) { const a = te[e], b = te[e + 1]; if (!uf[a] || !uf[b]) continue; const da = d(a) - tc, db = d(b) - tc; if ((da > 0) === (db > 0)) continue; const g = da / (da - db), x = up[3 * a] + g * (up[3 * b] - up[3 * a]), y = up[3 * a + 1] + g * (up[3 * b + 1] - up[3 * a + 1]), z = up[3 * a + 2] + g * (up[3 * b + 2] - up[3 * a + 2]); pts.push([x * u[0] + y * u[1] + z * u[2], x * w[0] + y * w[1] + z * w[2]]); }
              if (pts.length < 3) continue; pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const H = half(pts).concat(half(pts.slice().reverse())); let L = 0; for (let j = 0; j < H.length; j++) { const a = H[j], b = H[(j + 1) % H.length]; L += Math.hypot(a[0] - b[0], a[1] - b[1]); } if (L > best) best = L; }
            return best * 100; };
          let moved = 0;
          for (const [id, f, side] of [['chest', hh.chest, 0], ['waist', hh.waist, 0], ['hip', hh.hip, 0], ['thigh', hh.crotch - .015, 1], ['arm', 0, 0]]) { const k = calib.sites.indexOf(id), got = id === 'arm' ? armG() : girth(f, side), want = frame.circ[id] / hs; if (k < 0 || !got || Math.abs(got - want) < .25) continue;
            let m = 0; const r = ring(k); if (r) { for (const v of r) m += ma[v]; m /= r.length; } else m = .5; const a = solveW(calib, sex, id, m, want), b = solveW(calib, sex, id, m, got); if (a == null || b == null) continue; tg[k] = clamp(tg[k] + clamp(a - b, -.3, .3), -.6, 2.8); if (id === 'thigh') tg[k] = Math.max(tg[k], tg0[k] - .15);   // a heavy hip hangs into the thigh's tape line: do not thin the whole leg to make up for it
            moved++; }
          if (moved) { for (let k = 0; k < ns; k++) ws[k] = tg[k]; refill(); } return moved; };
      }
      const off = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; meta.grid.forEach(([a, b], k) => { off[LV[a]][LV[b]] = (k + 1) * N3; });
      // Blend the 3x3 shape grid. Inside the grid this is plain bilinear blending. Outside it each axis is
      // continued on its own (no muscle x weight cross term, which is what made big-and-heavy bodies explode),
      // and the further one axis is pushed the less the other may be.
      const up = body.up, cm = [0, 0, 0], cw = [0, 0, 0], C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
      const shape = () => { for (let v = 0; v < n; v++) {
        const pv = mv[v], i = 3 * v;
        let m = cal ? body.ma[v] : mOf(v), w = cal ? clamp(bk[v], -.2, 2.2) : clamp(wf + bk[v], W_MIN, W_MAX);
        let em = Math.min(M_OVER, Math.max(0, m - 1)), ew = w > 1 ? w - 1 : w < 0 ? w : 0;
        if (ew > 0) { em *= 1 - Math.min(1, ew / .6) * .7; ew = Math.min(ew, 1 - clamp((m - .4) / .55, 0, 1)); }   // heavy and still defined: stay near the big-lifter corner
        m = clamp(m, 0, 1); w = clamp(w, 0, 1);
        if (m < .5) { cm[0] = 1 - 2 * m; cm[1] = 2 * m; cm[2] = 0; } else { cm[0] = 0; cm[1] = 2 - 2 * m; cm[2] = 2 * m - 1; }
        if (w < .5) { cw[0] = 1 - 2 * w; cw[1] = 2 * w; cw[2] = 0; } else { cw[0] = 0; cw[1] = 2 - 2 * w; cw[2] = 2 * w - 1; }
        for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) C[a * 3 + b] = cm[a] * cw[b];
        if (em) for (let b = 0; b < 3; b++) { C[6 + b] += 2 * em * cw[b]; C[3 + b] -= 2 * em * cw[b]; }
        if (ew > 0) for (let a = 0; a < 3; a++) { C[a * 3 + 2] += 2 * ew * cm[a]; C[a * 3 + 1] -= 2 * ew * cm[a]; }
        else if (ew < 0) for (let a = 0; a < 3; a++) { C[a * 3 + 1] += 2 * ew * cm[a]; C[a * 3] -= 2 * ew * cm[a]; }
        let x = bin[i], y = bin[i + 1], z = bin[i + 2];
        for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { const cc = C[a * 3 + b], o = off[a][b] + i; if (cc !== 0 && o !== i) { x += cc * bin[o]; y += cc * bin[o + 1]; z += cc * bin[o + 2]; } }
        x *= q; y *= q; z *= q; const o = v * 12; up[i] = x; up[i + 1] = y; up[i + 2] = z;
        pos[i] = vm[o] * x + vm[o + 1] * y + vm[o + 2] * z + vm[o + 3]; pos[i + 1] = vm[o + 4] * x + vm[o + 5] * y + vm[o + 6] * z + vm[o + 7]; pos[i + 2] = vm[o + 8] * x + vm[o + 9] * y + vm[o + 10] * z + vm[o + 11];
      } };
      shape(); if (retape) for (let it = 0; it < 2 && retape(up); it++) shape();
      if (cal) { let any = false; for (let v = 0; v < n; v++) if (fl[v] > .002) { bk[v] += fl[v] * .35; any = true; } if (any) shape(); }   // a flexed muscle swells on top of the measured size
      bend(sex, pose, .85 * pt_); if (pt_ < 1 && poseFrom !== pose) bend(sex, poseFrom, .85 * (1 - pt_));
      { const fb = ((flexA.biceps || 0) * (1 - pt_) + (FB.biceps || 0) * pt_) / .3; if (fb > .01) { const K = peaks(sex, bin), hs = [fb * (.004 + .013 * P('biceps')) * (.45 + .55 * show), fb * (.004 + .013 * P('triceps')) * (.45 + .55 * show)];
        for (let j = 0; j < K.v.length; j++) { const v = K.v[j], o = v * 12, i = 3 * v, h = K.w[j] * hs[K.id[j]], x = K.r[3 * j] * h, y = K.r[3 * j + 1] * h, z = K.r[3 * j + 2] * h; pos[i] += vm[o] * x + vm[o + 1] * y + vm[o + 2] * z; pos[i + 1] += vm[o + 4] * x + vm[o + 5] * y + vm[o + 6] * z; pos[i + 2] += vm[o + 8] * x + vm[o + 9] * y + vm[o + 10] * z; } } }
      // A sports top holds the chest in: smooth the surface it covers, more on heavier builds where the bare shape would poke out.
      if (sex === 'f' && body.twe.length) { const tw = body.tw, te = body.twe, t = body.t3, dg = body.dg, its = Math.round(5 + 120 * clamp((frame.bf - .3) / .15, 0, 1));
        for (let it = 0; it < its; it++) { for (let e = 0; e < te.length; e += 2) { const a = 3 * te[e], b = 3 * te[e + 1]; t[a] = t[a + 1] = t[a + 2] = t[b] = t[b + 1] = t[b + 2] = 0; }
          for (let e = 0; e < te.length; e += 2) { const a = 3 * te[e], b = 3 * te[e + 1]; t[a] += pos[b]; t[a + 1] += pos[b + 1]; t[a + 2] += pos[b + 2]; t[b] += pos[a]; t[b + 1] += pos[a + 1]; t[b + 2] += pos[a + 2]; }
          for (const v of body.twv) { const k = .5 * tw[v], i = 3 * v, d = dg[v]; pos[i] += k * (t[i] * d - pos[i]); pos[i + 1] += k * (t[i + 1] * d - pos[i + 1]); pos[i + 2] += k * (t[i + 2] * d - pos[i + 2]); } } }
      { const ed = body.ed, dg = body.dg, t = body.t3, dw = body.dw, lam = .08 + .3 * clamp((frame.bf - fo - .08) / .12, 0, 1);
        for (let it = 0; it < 2; it++) { t.fill(0);
          for (let e = 0; e < ed.length; e += 2) { const a = 3 * ed[e], b = 3 * ed[e + 1]; t[a] += pos[b]; t[a + 1] += pos[b + 1]; t[a + 2] += pos[b + 2]; t[b] += pos[a]; t[b + 1] += pos[a + 1]; t[b + 2] += pos[a + 2]; }
          for (let v = 0; v < n; v++) { const k = lam * Math.min(1, dw[v] / 90) * dg[v]; if (!k) continue; const i = 3 * v, d = 1 / dg[v]; pos[i] += k * (t[i] - d * pos[i]); pos[i + 1] += k * (t[i + 1] - d * pos[i + 1]); pos[i + 2] += k * (t[i + 2] - d * pos[i + 2]); } } }
      { const S = body.sub, gp = body.gp, st = S.st, si = S.si, sw = S.sw, N = body.N;
        for (let v = 0; v < N; v++) { let x = 0, y = 0, z = 0; for (let k = st[v], e = st[v + 1]; k < e; k++) { const i = 3 * si[k], w = sw[k]; x += w * pos[i]; y += w * pos[i + 1]; z += w * pos[i + 2]; } const o = 3 * v; gp[o] = x; gp[o + 1] = y; gp[o + 2] = z; } }
      geo.computeVertexNormals();
      // darken creases and lift ridges a little, so muscle definition and folds read without textures
      const nr = geo.attributes.normal.array, cav = body.cav, ed = body.ed; cav.fill(0);
      for (let e = 0; e < ed.length; e += 2) { const a = 3 * ed[e], b = 3 * ed[e + 1], dx = pos[b] - pos[a], dy = pos[b + 1] - pos[a + 1], dz = pos[b + 2] - pos[a + 2], l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1; cav[ed[e]] += (dx * nr[a] + dy * nr[a + 1] + dz * nr[a + 2]) / l; cav[ed[e + 1]] -= (dx * nr[b] + dy * nr[b + 1] + dz * nr[b + 2]) / l; }
      for (let v = 0; v < n; v++) {
        const i = 3 * v, c = cav[v] * body.dg[v], sh = 1 - clamp(c * 1.2, -.08, .22) * body.fs[v];
        const al = heat ? Math.min(1, Math.abs(acc[v])) * .6 * body.pt[v] : 0, hc = acc[v] >= 0 ? RED : BLUE;
        col[i] = (tint[i] + (hc[0] - tint[i]) * al) * sh; col[i + 1] = (tint[i + 1] + (hc[1] - tint[i + 1]) * al) * (sh - (1 - sh) * .25); col[i + 2] = (tint[i + 2] + (hc[2] - tint[i + 2]) * al) * (sh - (1 - sh) * .35);
      }
      { const S = body.sub, gc = body.gc, ea = S.ea, eb = S.eb; gc.set(col); for (let e = 0, o = n * 3; e < ea.length; e++, o += 3) { const a = 3 * ea[e], b = 3 * eb[e]; gc[o] = (col[a] + col[b]) / 2; gc[o + 1] = (col[a + 1] + col[b + 1]) / 2; gc[o + 2] = (col[a + 2] + col[b + 2]) / 2; } }
      // keep the feet on the platform as the shape changes
      let lo = 1e9; for (let i = 1; i < n * 3; i += 3) if (pos[i] < lo) lo = pos[i];
      const s = clamp((frame.heightCm || 178) / 100 / sx.height, .8, 1.25);
      fig.scale.setScalar(s); body.mesh.position.y = -lo; body.lo = lo; body.s = s; if (focusId) aimAt(focusId);
      body.eyes.forEach((e, k) => { e.position.set(sx.eyes[k][0], sx.eyes[k][1] - lo, sx.eyes[k][2]); e.scale.setScalar(sx.eyeR); });
      geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
      geo.attributes.normal.needsUpdate = true; geo.computeBoundingSphere(); geo.computeBoundingBox(); for (const m of body.mesh.children) { m.geometry.boundingSphere = geo.boundingSphere; m.geometry.boundingBox = geo.boundingBox; }
      draw();
    }
    function want(sex) {
      if (wanted[sex]) return; wanted[sex] = true;
      getBin(sex).then(b => { bins[sex] = b; update(); }).catch(fail);
    }
    function fail() { if (failed) return; failed = true; try { rd.domElement.remove(); rd.dispose(); } catch (e) { } if (opts.onFail) opts.onFail(); }
    getMeta().then(m => { meta = m; return getCalib(); }).then(c => { calib = c && c.vs && c.vs.length === meta.n * 3 ? c : null; build(); update(); }).catch(fail);

    // camera, turning, hover
    let rot = .5, tgt = null, drag = null, idle = 0, vis = true, baseDist = 5, last = 0;
    const camNow = { x: 0, y: .9, z: 0, d: 5, lift: .2 }, camGoal = { x: 0, y: .9, z: 0, d: 5, lift: .2 };
    const still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches, ray = new T.Raycaster(), pt = new T.Vector2();
    function resize() {
      const w = stage.clientWidth, h = stage.clientHeight; if (!w || !h) return;
      rd.setSize(w, h, false); cam.aspect = w / h;
      const k = Math.tan(cam.fov * Math.PI / 360); baseDist = Math.max(.99 / k, .56 / k / cam.aspect);
      cam.updateProjectionMatrix(); if (focusId) aimAt(focusId); else home(); draw();
    }
    function home() { camGoal.x = 0; camGoal.y = .9; camGoal.z = 0; camGoal.d = baseDist; camGoal.lift = .2; }
    // frame one muscle: centre and size of its region on the body as it is now (figure-local, before the turn)
    function aimAt(id) {
      const m = body && meta.masks[id]; if (!m) return home();
      const p = body.pos, one = ONE_SIDE[id]; let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, z0 = 1e9, z1 = -1e9, c = 0;
      for (let j = 0; j < m.ix.length; j++) { if (m.w[j] < 110 || !meta.paint[m.ix[j]]) continue; const i = 3 * m.ix[j]; if (one && p[i] < 0) continue; c++; if (p[i] < x0) x0 = p[i]; if (p[i] > x1) x1 = p[i]; if (p[i + 1] < y0) y0 = p[i + 1]; if (p[i + 1] > y1) y1 = p[i + 1]; if (p[i + 2] < z0) z0 = p[i + 2]; if (p[i + 2] > z1) z1 = p[i + 2]; }
      if (!c) return home();
      const s = body.s, k = Math.tan(cam.fov * Math.PI / 360), hw = (x1 - x0) / 2 * s + .07, hh = (y1 - y0) / 2 * s + .07;
      camGoal.x = (x0 + x1) / 2 * s; camGoal.y = ((y0 + y1) / 2 - body.lo) * s; camGoal.z = (z0 + z1) / 2 * s;
      camGoal.d = Math.max(hh / k, hw / k / cam.aspect) * 1.4 + .25; camGoal.lift = .03;
    }
    function draw() {
      fig.rotation.y = rot;
      const c = Math.cos(rot), sn = Math.sin(rot), tx = camNow.x * c + camNow.z * sn, tz = -camNow.x * sn + camNow.z * c;
      cam.position.set(tx, camNow.y + camNow.lift, tz + camNow.d); cam.lookAt(tx, camNow.y, tz);
      rd.render(sc, cam);
    }
    function pick(e) {
      if (!body || !frame) return null;
      const b = stage.getBoundingClientRect(); pt.set((e.clientX - b.left) / b.width * 2 - 1, -(e.clientY - b.top) / b.height * 2 + 1); ray.setFromCamera(pt, cam);
      const h = ray.intersectObject(body.mesh, true)[0]; let id = null;
      if (h) { let bw = 0; for (let v of [h.face.a, h.face.b, h.face.c]) { if (v >= body.n) v = body.sub.ea[v - body.n]; if (body.dw[v] > bw) { bw = body.dw[v]; id = body.ids[body.dom[v]]; } } if (bw < 70) id = null; }
      return id;
    }
    function hover(e) {
      if (!tip) return; const b = stage.getBoundingClientRect(), id = pick(e);
      if (!id) { tip.hidden = true; return; }
      const pct = (((frame.ratio && frame.ratio[id]) || 1) - 1) * 100;
      tip.textContent = opts.label ? opts.label(id, pct) : id; tip.style.left = (e.clientX - b.left) + 'px'; tip.style.top = (e.clientY - b.top) + 'px'; tip.hidden = false;
    }
    stage.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, r: rot, id: pick(e) }; tgt = null; try { stage.setPointerCapture(e.pointerId); } catch (_) { } hover(e); });
    stage.addEventListener('pointermove', e => { if (drag) { rot = drag.r + (e.clientX - drag.x) * .012; if (tip && Math.abs(e.clientX - drag.x) > 4) tip.hidden = true; } else hover(e); idle = performance.now() + 6000; });
    stage.addEventListener('pointerup', e => { const d = drag; drag = null; if (d && d.id && opts.onPick && Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) < 6) opts.onPick(d.id); });
    stage.addEventListener('pointercancel', () => { drag = null; });
    stage.addEventListener('pointerleave', () => { if (!drag && tip) tip.hidden = true; });
    const size = new ResizeObserver(resize); size.observe(stage);
    const seen = new IntersectionObserver(a => { vis = a[0].isIntersecting; }); seen.observe(stage);
    function turn(v) { tgt = v + Math.PI * 2 * Math.round((rot - v) / (Math.PI * 2)); idle = performance.now() + 9000; if (still) { rot = tgt; tgt = null; } }
    (function loop(now) {
      requestAnimationFrame(loop); if (!vis || failed) return;
      const dt = Math.min(100, (now || 0) - last); last = now || 0;
      if (poseT < 1) { poseT = still ? 1 : Math.min(1, poseT + dt / 480); update(); }
      if (tgt !== null) { rot += (tgt - rot) * .14; if (Math.abs(tgt - rot) < .003) { rot = tgt; tgt = null; } }
      else if (!still && !drag && !focusId && performance.now() > idle) rot += .0035;
      const k = still ? 1 : .13; for (const f in camNow) camNow[f] += (camGoal[f] - camNow[f]) * k;
      draw();
    })();
    resize(); Object.assign(camNow, camGoal);
    return {
      set(f) { frame = f; update(); },
      setHeat(on) { heat = !!on; update(); },
      view(v) { turn(v); if (still) draw(); },
      setPose(id) {
        if (!POSES.some(p => p.id === id) || id === pose) return;
        if (body) { body.vmA.set(body.vm); const from = FLEX[pose] || {}, to = FLEX[id] || {}, t = poseT >= 1 ? 1 : poseT; const mix = {}; for (const k in flexA) mix[k] = flexA[k] * (1 - t); for (const k in from) mix[k] = (mix[k] || 0) + from[k] * t; flexA = mix; }
        poseFrom = pose; pose = id; poseT = 0; if (still) { poseT = 1; update(); }
      },
      focus(id) {
        focusId = id && meta && meta.masks[id] ? id : (id && !meta ? id : null);
        if (focusId) { if (body) aimAt(focusId); turn(BACK_VIEW[focusId] ? Math.PI : (ONE_SIDE[focusId] ? -.35 : 0)); } else home();
        if (still) { Object.assign(camNow, camGoal); draw(); }
      },
      _unposed() { return body && { up: body.up, s: body.s, ws: body.ws }; },   // test hook: the shaped mesh before posing, and its scale
      _look(g, v) { focusId = null; Object.assign(camGoal, g); return this._snap(v); },   // test hook: aim the camera anywhere
      _snap(v) { poseT = 1; if (v != null) { rot = v; tgt = null; } else if (tgt !== null) { rot = tgt; tgt = null; } update(); Object.assign(camNow, camGoal); draw(); return rd.domElement.toDataURL('image/jpeg', .8); },   // test hook: settle everything and grab the frame
      resize
    };
  }
  window.GymBody3D = { create, POSES, BEST_POSE };
})();
