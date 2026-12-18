// 3D body for the gym simulator. Needs three.js (global THREE) loaded first.
// window.GymBody3D.create({stage, tip, label, onFail}) -> {set(frame), setHeat(on), view(rad), resize()} or null.
// frame = {sex:'m'|'f', bf:0..1, ratio:{muscle: mass/start}, prog:{muscle: 0..1 toward the natural ceiling}, heightCm}
// The body is the MakeHuman base mesh (CC0). Each vertex blends a 3x3 grid of artist-made shapes
// (min/average/max muscle x min/average/max weight); muscle masks give every vertex its own muscle level.
(function () {
  'use strict';
  const T = window.THREE;
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
  const lin = c => { c /= 255; return c <= .04045 ? c / 12.92 : Math.pow((c + .055) / 1.055, 2.4); };
  const b64 = s => { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u.buffer; };
  const pre = () => window.__GYMBODY;
  const getMeta = () => pre() ? Promise.resolve(pre().meta) : fetch('body.json').then(r => { if (!r.ok) throw new Error('body.json'); return r.json(); });
  const getBin = s => pre() ? Promise.resolve(new Int16Array(b64(pre()[s]))) : fetch('body-' + s + '.json').then(r => { if (!r.ok) throw new Error('shape'); return r.json(); }).then(j => new Int16Array(b64(j.i16)));
  // The mesh has two artist-made axes: muscle (0 soft, .5 average, 1 athletic and defined) and weight
  // (0 gaunt, .5 average, 1 heavy). Heavy + muscular is a big lifter, heavy + soft is obese.
  // Fat sets a base weight for the whole body; muscle progress adds bulk and definition where it was trained.
  const WFAT = { m: [[.04, -.12], [.08, .1], [.12, .38], [.15, .55], [.18, .7], [.22, .9], [.27, 1.15], [.33, 1.45], [.40, 1.75], [.50, 2]], f: [[.11, -.12], [.15, .1], [.19, .38], [.22, .55], [.25, .7], [.29, .9], [.34, 1.15], [.40, 1.45], [.47, 1.75], [.57, 2]] };
  const pw = (tab, x) => { if (x <= tab[0][0]) return tab[0][1]; for (let i = 1; i < tab.length; i++) if (x <= tab[i][0]) { const [x0, y0] = tab[i - 1], [x1, y1] = tab[i]; return y0 + (y1 - y0) * (x - x0) / (x1 - x0); } return tab[tab.length - 1][1]; };
  // m = m0 + m1 * progress; trained muscle also adds local bulk on the weight axis (little on the waist, so a lean lifter keeps a tight midsection)
  const TUNES = { m: { m0: .15, m1: .95, mMax: 1.12, bulk: .75, rest: .45 }, f: { m0: .12, m1: .68, mMax: .85, bulk: .5, rest: .3 } };
  const BULK = { abs: 0, lowb: .4, traps: .55, glutes: .8 }, W_MIN = -.3, W_MAX = 2;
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
    const key = new T.DirectionalLight(0xfff1e0, 2.7); key.position.set(1.1, 4.2, 1.7); key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048); Object.assign(key.shadow.camera, { left: -1.2, right: 1.2, top: 2.2, bottom: -.3, near: .5, far: 9 });
    key.shadow.bias = -.0006; key.shadow.normalBias = .012; key.shadow.radius = 5; sc.add(key);
    const fill = new T.DirectionalLight(0x9fb4d8, .62); fill.position.set(-2.2, 1.4, 2.2); sc.add(fill);
    const rim = new T.DirectionalLight(0xffc9a8, 1.5); rim.position.set(-1.6, 2.4, -2.6); sc.add(rim);
    const rim2 = new T.DirectionalLight(0xff7a50, .35); rim2.position.set(2.4, 1.2, -2.2); sc.add(rim2);
    // lifting platform
    const plat = new T.Mesh(new T.CylinderGeometry(.78, .8, .05, 64), new T.MeshStandardMaterial({ color: 0x08080a, roughness: .95 }));
    plat.position.y = -.025; plat.receiveShadow = true; sc.add(plat);
    const ring = new T.Mesh(new T.TorusGeometry(.78, .009, 8, 96), new T.MeshStandardMaterial({ color: 0xd62828, roughness: .45, emissive: 0x4a0a0a }));
    ring.rotation.x = Math.PI / 2; sc.add(ring);

    const fig = new T.Group(); sc.add(fig);
    let meta = null, body = null, frame = null, heat = true, failed = false, pose = 'relaxed', poseT = 1, poseKey = '', flexA = {}, focusId = null;
    const bins = {}, wanted = {};
    const RED = [lin(226), lin(38), lin(38)], BLUE = [lin(58), lin(120), lin(224)];

    function build() {
      const n = meta.n, geo = new T.BufferGeometry();
      const pos = new Float32Array(n * 3), col = new Float32Array(n * 3);
      geo.setAttribute('position', new T.BufferAttribute(pos, 3)); geo.setAttribute('color', new T.BufferAttribute(col, 3));
      geo.setIndex(meta.skin.concat(meta.shorts, meta.top));
      geo.addGroup(0, meta.skin.length, 0); geo.addGroup(meta.skin.length, meta.shorts.length, 1); geo.addGroup(meta.skin.length + meta.shorts.length, meta.top.length, 2);
      const skinM = new T.MeshStandardMaterial({ vertexColors: true, roughness: .58, metalness: 0 });
      const clothM = new T.MeshStandardMaterial({ vertexColors: true, roughness: .9, metalness: 0, side: T.DoubleSide });
      const trim = off => sh => {   // cut the hem and waistband as clean lines instead of along mesh faces
        sh.vertexShader = 'attribute float cut;\nvarying float vCut;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nvCut = cut;\ntransformed += objectNormal * ' + off + ';');
        sh.fragmentShader = 'varying float vCut;\n' + sh.fragmentShader.replace('void main() {', 'void main() {\nif (vCut > 0.0) discard;');
      };
      clothM.onBeforeCompile = trim('0.003');
      const topM = new T.MeshStandardMaterial({ color: 0x2a2d33, roughness: .8, metalness: 0 }); topM.onBeforeCompile = trim('0.006');
      const cut = new Float32Array(n); for (let i = 0; i < n; i++) cut[i] = meta.cut[i];
      geo.setAttribute('cut', new T.BufferAttribute(cut, 1));
      const mesh = new T.Mesh(geo, [skinM, clothM, topM]); mesh.castShadow = mesh.receiveShadow = true; fig.add(mesh);
      const tint = new Float32Array(n * 3); for (let i = 0; i < n * 3; i++) tint[i] = lin(meta.tint[i]);
      const ids = Object.keys(meta.masks), dom = new Int16Array(n).fill(-1), dw = new Uint8Array(n);
      ids.forEach((id, k) => { const m = meta.masks[id]; for (let j = 0; j < m.ix.length; j++) if (m.w[j] > dw[m.ix[j]]) { dw[m.ix[j]] = m.w[j]; dom[m.ix[j]] = k; } });
      const es = new Set(), ix = meta.skin; for (let i = 0; i < ix.length; i += 3) for (let k = 0; k < 3; k++) { const a = ix[i + k], b = ix[i + (k + 1) % 3]; es.add(a < b ? a * n + b : b * n + a); }
      const ed = new Uint32Array(es.size * 2), dg = new Float32Array(n); let ei = 0; for (const e of es) { const a = Math.floor(e / n), b = e % n; ed[ei++] = a; ed[ei++] = b; dg[a]++; dg[b]++; }
      for (let i = 0; i < n; i++) dg[i] = dg[i] ? 1 / dg[i] : 0;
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
      body = { n, geo, pos, col, tint, ids, dom, dw, mesh, eyes, topM, mv: new Float32Array(n), acc: new Float32Array(n), fl: new Float32Array(n), vm: new Float32Array(n * 12), vmA: new Float32Array(n * 12), vmB: new Float32Array(n * 12), bk: new Float32Array(n), cav: new Float32Array(n), ed, dg };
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
      let pg = 0; for (const id of ids) pg += P(id); pg /= ids.length || 1;
      mv.fill(pg); acc.fill(0); bk.fill(pg * TUNE.rest); fl.fill(0);
      for (const id of ids) {
        const m = meta.masks[id], d = P(id) - pg, db = P(id) * TUNE.bulk * (BULK[id] != null ? BULK[id] : 1) - pg * TUNE.rest - (id === 'abs' ? .28 * leanK : 0);
        const p = ((frame.ratio && frame.ratio[id]) || 1) * 100 - 100, t = p >= 0 ? Math.min(1, p / 25) : -Math.min(1, -p / 8);
        const fx = ((flexA[id] || 0) * (1 - pt_) + (FB[id] || 0) * pt_) * (.45 + .55 * P(id));
        for (let j = 0; j < m.ix.length; j++) { const v = m.ix[j], w = m.w[j] / 255; mv[v] += w * d; bk[v] += w * db; acc[v] += w * t; fl[v] += w * fx; }
      }
      const wf = frame.w != null ? frame.w : pw(WFAT[sex], frame.bf), LV = { min: 0, average: 1, max: 2 }, N3 = n * 3;
      const off = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]; meta.grid.forEach(([a, b], k) => { off[LV[a]][LV[b]] = (k + 1) * N3; });
      const cm = [0, 0, 0], cw = [0, 0, 0];
      for (let v = 0; v < n; v++) {
        const pv = mv[v], m = Math.min(TUNE.mMax, TUNE.m0 + TUNE.m1 * pv) + fl[v], w = clamp(wf + bk[v], W_MIN, W_MAX), i = 3 * v;
        if (m < .5) { cm[0] = 1 - 2 * m; cm[1] = 2 * m; cm[2] = 0; } else { cm[0] = 0; cm[1] = 2 - 2 * m; cm[2] = 2 * m - 1; }
        if (w < .5) { cw[0] = 1 - 2 * w; cw[1] = 2 * w; cw[2] = 0; } else { cw[0] = 0; cw[1] = 2 - 2 * w; cw[2] = 2 * w - 1; }
        let x = bin[i], y = bin[i + 1], z = bin[i + 2];
        for (let a = 0; a < 3; a++) { if (cm[a] === 0) continue; for (let b = 0; b < 3; b++) { const cc = cm[a] * cw[b], o = off[a][b] + i; if (cc !== 0 && o !== i) { x += cc * bin[o]; y += cc * bin[o + 1]; z += cc * bin[o + 2]; } } }
        x *= q; y *= q; z *= q; const o = v * 12;
        pos[i] = vm[o] * x + vm[o + 1] * y + vm[o + 2] * z + vm[o + 3]; pos[i + 1] = vm[o + 4] * x + vm[o + 5] * y + vm[o + 6] * z + vm[o + 7]; pos[i + 2] = vm[o + 8] * x + vm[o + 9] * y + vm[o + 10] * z + vm[o + 11];
      }
      geo.computeVertexNormals();
      // darken creases and lift ridges a little, so muscle definition and folds read without textures
      const nr = geo.attributes.normal.array, cav = body.cav, ed = body.ed; cav.fill(0);
      for (let e = 0; e < ed.length; e += 2) { const a = 3 * ed[e], b = 3 * ed[e + 1], dx = pos[b] - pos[a], dy = pos[b + 1] - pos[a + 1], dz = pos[b + 2] - pos[a + 2], l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1; cav[ed[e]] += (dx * nr[a] + dy * nr[a + 1] + dz * nr[a + 2]) / l; cav[ed[e + 1]] -= (dx * nr[b] + dy * nr[b + 1] + dz * nr[b + 2]) / l; }
      for (let v = 0; v < n; v++) {
        const i = 3 * v, c = cav[v] * body.dg[v], sh = 1 - clamp(c * 1.5, -.1, .3);
        const al = heat ? Math.min(1, Math.abs(acc[v])) * .6 * meta.paint[v] / 255 : 0, hc = acc[v] >= 0 ? RED : BLUE;
        col[i] = (tint[i] + (hc[0] - tint[i]) * al) * sh; col[i + 1] = (tint[i + 1] + (hc[1] - tint[i + 1]) * al) * (sh - (1 - sh) * .25); col[i + 2] = (tint[i + 2] + (hc[2] - tint[i + 2]) * al) * (sh - (1 - sh) * .35);
      }
      // keep the feet on the platform as the shape changes
      let lo = 1e9; for (let i = 1; i < n * 3; i += 3) if (pos[i] < lo) lo = pos[i];
      const s = clamp((frame.heightCm || 178) / 100 / sx.height, .8, 1.25);
      fig.scale.setScalar(s); body.mesh.position.y = -lo; body.lo = lo; body.s = s; if (focusId) aimAt(focusId);
      body.eyes.forEach((e, k) => { e.position.set(sx.eyes[k][0], sx.eyes[k][1] - lo, sx.eyes[k][2]); e.scale.setScalar(sx.eyeR); });
      geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
      geo.attributes.normal.needsUpdate = true; geo.computeBoundingSphere(); geo.computeBoundingBox();
      draw();
    }
    function want(sex) {
      if (wanted[sex]) return; wanted[sex] = true;
      getBin(sex).then(b => { bins[sex] = b; update(); }).catch(fail);
    }
    function fail() { if (failed) return; failed = true; try { rd.domElement.remove(); rd.dispose(); } catch (e) { } if (opts.onFail) opts.onFail(); }
    getMeta().then(m => { meta = m; build(); update(); }).catch(fail);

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
      camGoal.d = Math.max(hh / k, hw / k / cam.aspect) * 1.9 + .3; camGoal.lift = .03;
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
      const h = ray.intersectObject(body.mesh, false)[0]; let id = null;
      if (h) { let bw = 0; for (const v of [h.face.a, h.face.b, h.face.c]) if (body.dw[v] > bw) { bw = body.dw[v]; id = body.ids[body.dom[v]]; } if (bw < 70) id = null; }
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
        pose = id; poseT = 0; if (still) { poseT = 1; update(); }
      },
      focus(id) {
        focusId = id && meta && meta.masks[id] ? id : (id && !meta ? id : null);
        if (focusId) { if (body) aimAt(focusId); turn(BACK_VIEW[focusId] ? Math.PI : (ONE_SIDE[focusId] ? -.35 : 0)); } else home();
        if (still) { Object.assign(camNow, camGoal); draw(); }
      },
      resize
    };
  }
  window.GymBody3D = { create, POSES, BEST_POSE };
})();
