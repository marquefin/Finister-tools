// Finister Aerospace page: wires the engine to the page. Output is built with textContent only.
(function () {
  'use strict';
  var A = window.FinisterAerospace;
  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function store(k, v) { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null'); localStorage.setItem(k, JSON.stringify(v)); } catch (e) { return null; } }
  function val(id) { var v = $(id).value; return v === '' ? undefined : v; }
  function fmt(n) { return typeof n === 'number' ? n.toLocaleString('en-US', { maximumFractionDigits: 6 }) : String(n); }
  function table(rows) {
    var t = el('table', 'kv'); var tb = el('tbody');
    rows.forEach(function (r) { if (r[1] === undefined || r[1] === null) return; var tr = el('tr'); tr.appendChild(el('th', null, r[0])); tr.appendChild(el('td', null, typeof r[1] === 'number' ? fmt(r[1]) : r[1])); tb.appendChild(tr); });
    t.appendChild(tb); return t;
  }
  function err(out, r) { out.appendChild(el('p', 'msg err', r.errors[0].message)); }
  function note(box, text) { box.appendChild(el('p', 'small', text)); }

  // Tabs
  var tabs = document.querySelectorAll('nav.tabs button');
  function show(id, keepHash) {
    tabs.forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tool === id)); });
    document.querySelectorAll('.tool').forEach(function (s) { s.hidden = s.id !== id; });
    if (!keepHash && history.replaceState) history.replaceState(null, '', '#' + id);
  }
  tabs.forEach(function (b) { b.addEventListener('click', function () { show(b.dataset.tool); }); });
  var start = (location.hash || '').slice(1); var isTab = document.getElementById(start) && /^t-/.test(start);
  show(isTab ? start : 't-atmo', !isTab && /^cap-/.test(start));

  // 1. Standard atmosphere and density altitude
  $('atmoRun').addEventListener('click', function () {
    var out = $('atmoOut'); clear(out); out.hidden = false;
    var r = A['fgt.aerospace.standard-atmosphere'].run({ altitude: val('atmoAlt'), unit: $('atmoUnit').value, altitudeType: $('atmoType').value });
    if (!r.ok) return err(out, r);
    var box = el('div', 'panel');
    box.appendChild(el('p', 'verdict info', 'At ' + fmt(r.altitude.geometricFt) + ' ft (' + fmt(r.altitude.geometricM) + ' m): ' + r.temperature.C + ' °C, ' + r.pressure.hPa + ' hPa, ' + r.density.kgPerM3 + ' kg/m³'));
    box.appendChild(table([
      ['Layer', r.layer], ['Geopotential altitude', fmt(r.altitude.geopotentialM) + ' m'],
      ['Temperature', r.temperature.K + ' K · ' + r.temperature.C + ' °C · ' + r.temperature.F + ' °F'],
      ['Pressure', fmt(r.pressure.Pa) + ' Pa · ' + r.pressure.hPa + ' hPa · ' + r.pressure.inHg + ' inHg · ' + r.pressure.psi + ' psi'],
      ['Density', r.density.kgPerM3 + ' kg/m³ · ' + r.density.slugPerFt3 + ' slug/ft³'],
      ['Ratios θ, δ, σ', r.ratios.theta + ', ' + r.ratios.delta + ', ' + r.ratios.sigma],
      ['Speed of sound', r.speedOfSound.mps + ' m/s · ' + r.speedOfSound.kt + ' kt'],
      ['Viscosity', r.viscosity.dynamicPaS + ' Pa·s (kinematic ' + r.viscosity.kinematicM2s + ' m²/s)']
    ]));
    note(box, r.standard + '. ' + r.note);
    out.appendChild(box);
  });
  $('daRun').addEventListener('click', function () {
    var out = $('daOut'); clear(out); out.hidden = false;
    var r = A['fgt.aerospace.standard-atmosphere'].run({ fieldElevationFt: val('daElev'), altimeter: val('daAlt'), altimeterUnit: $('daAltUnit').value, oatC: val('daOat') });
    if (!r.ok) return err(out, r);
    var d = r.densityAltitude, box = el('div', 'panel');
    var rise = d.densityAltitudeFt - Number($('daElev').value);
    box.appendChild(el('p', 'verdict ' + (rise > 3000 ? 'bad' : rise > 1500 ? 'warn' : 'good'), 'Density altitude ' + fmt(d.densityAltitudeFt) + ' ft'));
    box.appendChild(el('p', null, d.warning));
    box.appendChild(table([
      ['Pressure altitude', fmt(d.pressureAltitudeFt) + ' ft'], ['Station pressure', d.stationPressureHPa + ' hPa'],
      ['Standard temperature there', d.isaTempAtPressureAltitudeC + ' °C (you are ' + (d.isaDeviationC >= 0 ? '+' : '') + d.isaDeviationC + ' °C from standard)'],
      ['Rule of thumb (120 ft per °C)', fmt(d.ruleOfThumbFt) + ' ft'], ['Air density', d.airDensityKgPerM3 + ' kg/m³ (' + Math.round(d.sigma * 100) + '% of sea level)']
    ]));
    note(box, 'Dry air. Humid air is a little less dense, so real density altitude runs slightly higher. ' + r.note);
    out.appendChild(box);
  });

  // 2. Wind triangle
  $('windRun').addEventListener('click', function () {
    var out = $('windOut'); clear(out); out.hidden = false;
    var r = A['fgt.aerospace.wind-triangle'].run({ trueCourse: val('wTc'), tas: val('wTas'), windFrom: val('wWd'), windSpeed: val('wWs'), variationDeg: val('wVar'),
      distanceNm: val('wDist'), fuelBurnPerHour: val('wBurn'), runway: val('wRwy'), gustKt: val('wGust') });
    if (!r.ok) return err(out, r);
    var box = el('div', 'panel');
    box.appendChild(el('p', 'verdict info', 'Fly ' + (r.magneticHeadingText ? r.magneticHeadingText + ' magnetic (' + r.trueHeadingText + ' true)' : r.trueHeadingText + ' true') + ' at ' + r.groundspeedKt + ' kt groundspeed'));
    box.appendChild(table([
      ['Wind correction angle', (r.wcaDeg > 0 ? '+' : '') + r.wcaDeg + '° (' + (r.wcaDeg >= 0 ? 'right' : 'left') + ')'],
      ['Headwind on course', r.headwindKt >= 0 ? r.headwindKt + ' kt' : 'tailwind ' + Math.abs(r.headwindKt) + ' kt'],
      ['Crosswind on course', Math.abs(r.crosswindKt) + ' kt'],
      ['Time en route', r.timeEnroute ? r.timeEnroute.text : undefined],
      ['Fuel en route', r.fuel ? r.fuel.enroute + ' (' + r.fuel.with45MinReserve + ' with 45 min reserve)' : undefined]
    ]));
    if (r.runway) {
      var w = r.runway;
      box.appendChild(el('p', 'verdict ' + (w.tailwind ? 'warn' : 'good'), 'Runway ' + w.headingDeg + '°: ' + (w.tailwind ? 'tailwind ' + Math.abs(w.headwindKt) : 'headwind ' + w.headwindKt) + ' kt, crosswind ' + w.crosswindKt + ' kt' + (w.crosswindFrom !== 'none' ? ' from the ' + w.crosswindFrom : '') + (w.gustCrosswindKt ? ' (gusts ' + w.gustCrosswindKt + ' kt)' : '')));
      note(box, w.note);
    }
    if (r.variationRule) note(box, r.variationRule);
    note(box, r.note);
    out.appendChild(box);
  });

  // 3. Weight and balance
  var WB = 'fgt.aerospace.wb';
  var SAMPLE = {
    items: [{ name: 'Empty aircraft', weight: 1500, arm: 39 }, { name: 'Pilot and front passenger', weight: 340, arm: 37 }, { name: 'Rear passengers', weight: 170, arm: 73 }, { name: 'Fuel (40 gal)', weight: 240, arm: 48 }, { name: 'Baggage', weight: 50, arm: 95 }],
    envelope: [{ arm: 35, weight: 1500 }, { arm: 35, weight: 1950 }, { arm: 38.5, weight: 2550 }, { arm: 47.3, weight: 2550 }, { arm: 47.3, weight: 1500 }],
    maxWeight: 2550, burnWeight: 150, burnArm: 48
  };
  function rowsFrom(text, a, b) {
    return text.split(/\n/).map(function (l) { return l.trim(); }).filter(Boolean).map(function (l) {
      var p = l.split(/[,;\t]/).map(function (s) { return s.trim(); });
      if (a === 'name') return { name: p.length > 2 ? p[0] : '', weight: p.length > 2 ? p[1] : p[0], arm: p.length > 2 ? p[2] : p[1] };
      return { arm: p[0], weight: p[1] };
    });
  }
  function wbFill(s) {
    $('wbItems').value = s.items.map(function (i) { return i.name + ', ' + i.weight + ', ' + i.arm; }).join('\n');
    $('wbEnv').value = s.envelope.map(function (p) { return p.arm + ', ' + p.weight; }).join('\n');
    $('wbMax').value = s.maxWeight || ''; $('wbBurnW').value = s.burnWeight || ''; $('wbBurnA').value = s.burnArm || '';
  }
  $('wbSample').addEventListener('click', function () { wbFill(SAMPLE); $('wbRun').click(); });
  $('wbRun').addEventListener('click', function () {
    var out = $('wbOut'); clear(out); out.hidden = false;
    var inp = { items: rowsFrom($('wbItems').value, 'name'), maxWeight: val('wbMax') };
    if ($('wbEnv').value.trim()) inp.envelope = rowsFrom($('wbEnv').value);
    if (val('wbBurnW') !== undefined) inp.fuelBurn = { weight: val('wbBurnW'), arm: val('wbBurnA') };
    if (val('wbLemac') !== undefined) inp.mac = { lemac: val('wbLemac'), length: val('wbMac') };
    var r = A['fgt.aerospace.weight-balance'].run(inp);
    if (!r.ok) return err(out, r);
    store(WB, { items: $('wbItems').value, env: $('wbEnv').value, max: $('wbMax').value });
    var box = el('div', 'panel');
    box.appendChild(el('p', 'verdict ' + (r.verdict === 'within-limits' ? 'good' : r.verdict === 'outside-limits' ? 'bad' : 'info'), r.headline));
    var t = el('table', 'grid'); var h = el('tr'); ['Item', 'Weight', 'Arm', 'Moment'].forEach(function (c) { h.appendChild(el('th', null, c)); }); t.appendChild(h);
    r.items.forEach(function (i) { var tr = el('tr'); [i.name, fmt(i.weight), fmt(i.arm), fmt(i.moment)].forEach(function (c) { tr.appendChild(el('td', null, c)); }); t.appendChild(tr); });
    var tot = el('tr', 'total'); ['Total', fmt(r.totalWeight), 'CG ' + r.cg, fmt(r.totalMoment)].forEach(function (c) { tot.appendChild(el('td', null, c)); }); t.appendChild(tot);
    box.appendChild(t);
    [['Takeoff', r.takeoff], ['Landing', r.landing]].forEach(function (p) {
      var x = p[1]; if (!x) return;
      box.appendChild(table([[p[0], 'weight ' + fmt(x.weight) + ', CG ' + x.cg + (x.percentMac !== undefined ? ' (' + x.percentMac + '% MAC)' : '')],
        ['Limits at that weight', x.forwardLimit !== undefined ? x.forwardLimit + ' to ' + x.aftLimit : undefined],
        ['Margin', x.marginForward !== undefined ? x.marginForward + ' from forward, ' + x.marginAft + ' from aft' : undefined]]));
    });
    if (r.cgTravel !== undefined) note(box, 'CG moves ' + (r.cgTravel >= 0 ? 'aft ' : 'forward ') + Math.abs(r.cgTravel) + ' as the fuel burns.');
    note(box, r.note);
    out.appendChild(box);
  });
  var saved = store(WB); if (saved) { $('wbItems').value = saved.items || ''; $('wbEnv').value = saved.env || ''; $('wbMax').value = saved.max || ''; }

  // 4. Rocket staging
  function stageRows() {
    return $('rkStages').value.split(/\n/).map(function (l) { return l.trim(); }).filter(Boolean).map(function (l, i) {
      var p = l.split(/[,;\t]/).map(function (s) { return s.trim(); });
      return { name: 'Stage ' + (i + 1), wetMassKg: p[0], propellantMassKg: p[1], ispS: p[2], thrustN: p[3] };
    });
  }
  $('rkSample').addEventListener('click', function () {
    $('rkPayload').value = '1000';
    $('rkStages').value = '100000, 90000, 300, 1500000\n20000, 18000, 340, 150000';
    $('rkRun').click();
  });
  $('rkRun').addEventListener('click', function () {
    var out = $('rkOut'); clear(out); out.hidden = false;
    var r = A['fgt.aerospace.rocket-staging'].run({ payloadKg: val('rkPayload'), stages: stageRows() });
    if (!r.ok) return err(out, r);
    var box = el('div', 'panel');
    box.appendChild(el('p', 'verdict ' + (r.warning ? 'warn' : 'info'), 'Total ideal delta-v ' + fmt(Math.round(r.totalDeltaVMps)) + ' m/s from ' + fmt(r.liftoffMassKg) + ' kg at liftoff'));
    if (r.warning) box.appendChild(el('p', 'msg err', r.warning));
    var t = el('table', 'grid'); var h = el('tr'); ['Stage', 'Delta-v m/s', 'Mass ratio', 'Burn s', 'Thrust/weight'].forEach(function (c) { h.appendChild(el('th', null, c)); }); t.appendChild(h);
    r.stages.forEach(function (s) { var tr = el('tr'); [s.stage, fmt(s.deltaVMps), s.massRatio, s.burnTimeS !== undefined ? fmt(s.burnTimeS) : '-', s.twrStart !== undefined ? s.twrStart + ' to ' + s.twrEnd : '-'].forEach(function (c) { tr.appendChild(el('td', null, String(c))); }); t.appendChild(tr); });
    box.appendChild(t);
    box.appendChild(el('p', null, 'Payload fraction ' + (r.payloadFraction * 100).toFixed(2) + '%. For comparison:'));
    var ul = el('ul', 'list'); r.references.forEach(function (x) { ul.appendChild(el('li', null, x.target + ': ' + x.deltaVMps + ' m/s')); }); box.appendChild(ul);
    note(box, r.note);
    out.appendChild(box);
  });

  // 5. Orbits and transfers
  $('orRun').addEventListener('click', function () {
    var out = $('orOut'); clear(out); out.hidden = false;
    var r = A['fgt.aerospace.orbit-transfer'].run({ body: $('orBody').value, periapsisKm: val('orPeri'), apoapsisKm: val('orApo'), fromKm: val('orFrom'), toKm: val('orTo') });
    if (!r.ok) return err(out, r);
    var box = el('div', 'panel');
    if (r.orbit) {
      var o = r.orbit;
      box.appendChild(el('p', 'verdict info', r.body + ' orbit, ' + fmt(o.periapsisKm) + ' by ' + fmt(o.apoapsisKm) + ' km: one lap every ' + o.periodText));
      box.appendChild(table([['Semi-major axis', fmt(o.semiMajorAxisKm) + ' km'], ['Eccentricity', o.eccentricity], ['Speed at lowest point', o.speedAtPeriapsisKmS + ' km/s'],
        ['Speed at highest point', o.speedAtApoapsisKmS + ' km/s'], ['Escape speed at lowest point', o.escapeSpeedAtPeriapsisKmS + ' km/s'], ['Laps per day', o.orbitsPerDay]]));
      if (o.warning) box.appendChild(el('p', 'msg err', o.warning));
    }
    if (r.transfer) {
      var x = r.transfer;
      box.appendChild(el('p', 'verdict info', 'Hohmann transfer ' + fmt(x.fromKm) + ' to ' + fmt(x.toKm) + ' km: ' + x.totalKmS + ' km/s in two burns, ' + x.transferTimeText + ' coasting'));
      box.appendChild(table([['First burn', x.burn1KmS + ' km/s'], ['Second burn', x.burn2KmS + ' km/s'], ['Circular speed, start', x.circularSpeedFromKmS + ' km/s'], ['Circular speed, end', x.circularSpeedToKmS + ' km/s']]));
    }
    note(box, r.note);
    out.appendChild(box);
  });
  $('orSample').addEventListener('click', function () { $('orBody').value = 'earth'; $('orPeri').value = '400'; $('orApo').value = ''; $('orFrom').value = '300'; $('orTo').value = '35786'; $('orRun').click(); });
})();
