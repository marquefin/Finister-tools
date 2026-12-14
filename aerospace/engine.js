// Finister Aerospace engine: flight and spaceflight planning aids and learning tools.
// Runs in the browser (window.FinisterTools) and in Node (module.exports) for tests.
// Nothing here sends anything over the network. These are planning aids for study and
// pre-planning: they are not certified flight-planning, navigation or mission software.
(function (root) {
  'use strict';

  var G0 = 9.80665;             // m/s^2, standard gravity
  var R_AIR = 287.0528742;      // J/(kg K), US Standard Atmosphere 1976 (R*/M0)
  var GAMMA = 1.4;
  var R_EARTH_GP = 6356766;     // m, radius used for geopotential altitude (USSA 1976)
  var FT = 0.3048, NM = 1852, KT = NM / 3600, INHG = 3386.389, PSI = 6894.757, HPA = 100;
  var PLANNING = 'Planning aid only. Check against the aircraft flight manual, official charts, weather and your instructor or operator before relying on it.';

  function isObj(x) { return x && typeof x === 'object' && !Array.isArray(x); }
  function fail(code, message) { return { ok: false, errors: [{ code: code, message: message }] }; }
  function num(x) { return typeof x === 'number' ? x : (typeof x === 'string' && x.trim() !== '' ? Number(x) : NaN); }
  function fin(x) { return typeof x === 'number' && isFinite(x); }
  function r(x, d) { var p = Math.pow(10, d == null ? 3 : d); return Math.round(x * p) / p; }
  function norm360(a) { a = a % 360; return a < 0 ? a + 360 : a; }
  function rad(d) { return d * Math.PI / 180; }
  function deg(x) { return x * 180 / Math.PI; }
  function hdg3(a) { var v = Math.round(norm360(a)); if (v === 0) v = 360; return ('00' + v).slice(-3); }

  // ------------------------------------------------------------ 1. standard atmosphere
  // US Standard Atmosphere 1976 (identical to the ICAO standard atmosphere up to 32 km).
  // Layers by geopotential altitude (m) and lapse rate (K/m). Base pressures are computed
  // from sea level so the layers join exactly.
  var LAYERS = [
    { name: 'Troposphere', h: 0, L: -0.0065 },
    { name: 'Tropopause', h: 11000, L: 0 },
    { name: 'Stratosphere (lower)', h: 20000, L: 0.001 },
    { name: 'Stratosphere (upper)', h: 32000, L: 0.0028 },
    { name: 'Stratopause', h: 47000, L: 0 },
    { name: 'Mesosphere (lower)', h: 51000, L: -0.0028 },
    { name: 'Mesosphere (upper)', h: 71000, L: -0.002 }
  ];
  var H_TOP = 84852; // geopotential m (86 km geometric)
  (function () {
    var T = 288.15, P = 101325;
    for (var i = 0; i < LAYERS.length; i++) {
      LAYERS[i].T = T; LAYERS[i].P = P;
      var top = i + 1 < LAYERS.length ? LAYERS[i + 1].h : H_TOP;
      var res = layerAt(LAYERS[i], top);
      T = res.T; P = res.P;
    }
  })();
  function layerAt(b, h) {
    var dh = h - b.h, T, P;
    if (b.L === 0) { T = b.T; P = b.P * Math.exp(-G0 * dh / (R_AIR * b.T)); }
    else { T = b.T + b.L * dh; P = b.P * Math.pow(b.T / T, G0 / (R_AIR * b.L)); }
    return { T: T, P: P };
  }
  function isaAtGeopotential(h) {
    var i = 0;
    while (i + 1 < LAYERS.length && h >= LAYERS[i + 1].h) i++;
    var s = layerAt(LAYERS[i], h);
    return { T: s.T, P: s.P, rho: s.P / (R_AIR * s.T), layer: LAYERS[i].name };
  }
  // Troposphere-only inverse: pressure (Pa) to pressure altitude (m) and density to density altitude (m).
  function pressureAltitudeM(P) { return (288.15 / 0.0065) * (1 - Math.pow(P / 101325, R_AIR * 0.0065 / G0)); }
  function densityAltitudeM(rho) { return (288.15 / 0.0065) * (1 - Math.pow(rho / 1.225, 1 / (G0 / (R_AIR * 0.0065) - 1))); }

  function atmosphere(input) {
    if (!isObj(input)) return fail('BAD_INPUT', 'Give an altitude, or a field elevation with an altimeter setting.');
    var out = { ok: true, standard: 'US Standard Atmosphere 1976 (ICAO standard atmosphere to 32 km)', note: PLANNING };
    var unit = input.unit === 'm' ? 'm' : 'ft';
    var hasAlt = input.altitude !== undefined && input.altitude !== null && input.altitude !== '';
    if (hasAlt) {
      var alt = num(input.altitude);
      if (!fin(alt)) return fail('BAD_ALTITUDE', 'Altitude must be a number.');
      var zm = unit === 'm' ? alt : alt * FT;
      var kind = input.altitudeType === 'geopotential' ? 'geopotential' : 'geometric';
      var h = kind === 'geometric' ? R_EARTH_GP * zm / (R_EARTH_GP + zm) : zm;
      var z = kind === 'geometric' ? zm : R_EARTH_GP * h / (R_EARTH_GP - h);
      if (h < -610.5 || h > H_TOP + 1) return fail('OUT_OF_RANGE', 'The 1976 standard covers -610 m (-2,000 ft) to 86 km (282,000 ft) geometric.');
      if (h > H_TOP) h = H_TOP;
      var s = isaAtGeopotential(h);
      var a = Math.sqrt(GAMMA * R_AIR * s.T);
      var mu = 1.458e-6 * Math.pow(s.T, 1.5) / (s.T + 110.4);
      out.altitude = { geometricM: r(z, 1), geometricFt: r(z / FT, 0), geopotentialM: r(h, 1) };
      out.layer = s.layer;
      out.temperature = { K: r(s.T, 2), C: r(s.T - 273.15, 2), F: r((s.T - 273.15) * 9 / 5 + 32, 1) };
      out.pressure = { Pa: r(s.P, s.P < 10 ? 5 : 1), hPa: r(s.P / HPA, 3), inHg: r(s.P / INHG, 3), psi: r(s.P / PSI, 4) };
      out.density = { kgPerM3: r(s.rho, 6), slugPerFt3: r(s.rho * 0.00194032, 8) };
      out.ratios = { theta: r(s.T / 288.15, 5), delta: r(s.P / 101325, 6), sigma: r(s.rho / 1.225, 6) };
      out.speedOfSound = { mps: r(a, 2), kt: r(a / KT, 1) };
      out.viscosity = { dynamicPaS: Number(mu.toPrecision(5)), kinematicM2s: Number((mu / s.rho).toPrecision(5)) };
    }
    var hasField = input.fieldElevationFt !== undefined && input.fieldElevationFt !== '' && input.fieldElevationFt !== null;
    if (hasField) {
      var elev = num(input.fieldElevationFt), oat = num(input.oatC);
      var qnh = num(input.altimeter), qUnit = input.altimeterUnit === 'hPa' ? 'hPa' : 'inHg';
      if (!fin(elev) || elev < -2000 || elev > 20000) return fail('BAD_ELEVATION', 'Field elevation must be a number of feet between -2,000 and 20,000.');
      if (!fin(qnh)) qnh = qUnit === 'hPa' ? 1013.25 : 29.92;
      var qPa = qUnit === 'hPa' ? qnh * HPA : qnh * INHG;
      if (qPa < 87000 || qPa > 108500) return fail('BAD_ALTIMETER', 'Altimeter setting looks wrong. Use inches of mercury (for example 29.92) or hectopascals (for example 1013).');
      if (!fin(oat) || oat < -60 || oat > 60) return fail('BAD_OAT', 'Outside air temperature must be a number of degrees Celsius between -60 and 60.');
      var em = elev * FT;
      // Station pressure from QNH by the standard altimeter equation, then pressure and density altitude.
      var pStn = qPa * Math.pow(1 - 0.0065 * em / 288.15, G0 / (R_AIR * 0.0065));
      var paM = pressureAltitudeM(pStn);
      var rhoStn = pStn / (R_AIR * (oat + 273.15));
      var daM = densityAltitudeM(rhoStn);
      var isaT = 15 - 1.98 * (paM / FT) / 1000;
      var daRule = paM / FT + 118.8 * (oat - isaT);
      var daFt = daM / FT;
      out.densityAltitude = {
        stationPressureHPa: r(pStn / HPA, 2),
        pressureAltitudeFt: Math.round(paM / FT),
        isaTempAtPressureAltitudeC: r(isaT, 1),
        isaDeviationC: r(oat - isaT, 1),
        densityAltitudeFt: Math.round(daFt),
        ruleOfThumbFt: Math.round(daRule),
        airDensityKgPerM3: r(rhoStn, 4),
        sigma: r(rhoStn / 1.225, 4),
        warning: daFt - elev > 3000 ? 'Density altitude is more than 3,000 ft above the field. Expect longer takeoff runs and weaker climb; check the performance charts.'
          : daFt - elev > 1500 ? 'Density altitude is well above field elevation; check takeoff and climb performance.' : 'Density altitude is near field elevation.'
      };
    }
    if (!hasAlt && !hasField) return fail('NOTHING_TO_DO', 'Give an altitude, or a field elevation with the altimeter setting and temperature.');
    return out;
  }

  // ------------------------------------------------------------ 2. wind triangle
  function windTriangle(input) {
    if (!isObj(input)) return fail('BAD_INPUT', 'Give the true course, true airspeed and the wind.');
    var tc = num(input.trueCourse), tas = num(input.tas), wd = num(input.windFrom), ws = num(input.windSpeed);
    if (!fin(tc) || tc < 0 || tc > 360) return fail('BAD_COURSE', 'True course must be 0 to 360 degrees.');
    if (!fin(tas) || tas <= 0 || tas > 2000) return fail('BAD_TAS', 'True airspeed must be more than 0 knots.');
    if (input.windFrom === undefined || input.windFrom === '' ) wd = 0;
    if (input.windSpeed === undefined || input.windSpeed === '') ws = 0;
    if (!fin(wd) || wd < 0 || wd > 360) return fail('BAD_WIND', 'Wind direction must be 0 to 360 degrees (the direction it blows from).');
    if (!fin(ws) || ws < 0 || ws > 400) return fail('BAD_WIND', 'Wind speed must be 0 knots or more.');
    var wa = rad(wd - tc);
    var x = ws * Math.sin(wa) / tas;
    if (Math.abs(x) > 1) return fail('CANNOT_HOLD_COURSE', 'The crosswind is stronger than the airspeed, so this course cannot be held.');
    var wca = Math.asin(x);
    var gs = tas * Math.cos(wca) - ws * Math.cos(wa);
    if (gs <= 0) return fail('NO_PROGRESS', 'The headwind is stronger than the airspeed, so there is no progress along this course.');
    var th = norm360(tc + deg(wca));
    var out = { ok: true, wcaDeg: r(deg(wca), 1), trueHeading: r(th, 1), trueHeadingText: hdg3(th), groundspeedKt: r(gs, 1),
      headwindKt: r(ws * Math.cos(wa), 1), crosswindKt: r(ws * Math.sin(wa), 1), note: PLANNING };
    var v = num(input.variationDeg);
    if (fin(v) && input.variationDeg !== '') {
      if (Math.abs(v) > 60) return fail('BAD_VARIATION', 'Magnetic variation must be between 60 degrees west (-60) and 60 degrees east (60).');
      var mh = norm360(th - v);
      out.magneticHeading = r(mh, 1); out.magneticHeadingText = hdg3(mh);
      out.variationRule = 'East is least, west is best: magnetic = true - east variation (+ west variation).';
    }
    var dist = num(input.distanceNm);
    if (fin(dist) && dist > 0) {
      var hrs = dist / gs;
      out.timeEnroute = { hours: r(hrs, 3), minutes: Math.round(hrs * 60), text: Math.floor(hrs) + ' h ' + Math.round((hrs - Math.floor(hrs)) * 60) + ' min' };
      var burn = num(input.fuelBurnPerHour);
      if (fin(burn) && burn > 0) out.fuel = { enroute: r(burn * hrs, 1), with45MinReserve: r(burn * (hrs + 0.75), 1), units: 'same units as burn per hour' };
    }
    var rw = num(input.runway);
    if (fin(rw) && input.runway !== '') {
      var rh = rw <= 36 ? rw * 10 : rw;
      if (rh <= 0 || rh > 360) return fail('BAD_RUNWAY', 'Runway must be a runway number (1 to 36) or a heading (1 to 360).');
      var ra = rad(wd - rh), head = ws * Math.cos(ra), cross = ws * Math.sin(ra);
      out.runway = { headingDeg: rh, headwindKt: r(head, 1), crosswindKt: r(Math.abs(cross), 1),
        crosswindFrom: Math.abs(cross) < 0.05 ? 'none' : cross > 0 ? 'right' : 'left',
        tailwind: head < -0.05,
        note: 'Runway components use the same wind. Tower and ATIS winds are magnetic, METAR and TAF winds are true; use one reference for both.' };
      var g = num(input.gustKt);
      if (fin(g) && g > ws) out.runway.gustCrosswindKt = r(Math.abs(g * Math.sin(ra)), 1);
    }
    return out;
  }

  // ------------------------------------------------------------ 3. weight and balance
  function pointInPolygon(x, y, poly) {
    var inside = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var xi = poly[i].arm, yi = poly[i].weight, xj = poly[j].arm, yj = poly[j].weight;
      // on an edge counts as inside
      var cross = (x - xi) * (yj - yi) - (y - yi) * (xj - xi);
      if (Math.abs(cross) < 1e-9 && x >= Math.min(xi, xj) - 1e-9 && x <= Math.max(xi, xj) + 1e-9 && y >= Math.min(yi, yj) - 1e-9 && y <= Math.max(yi, yj) + 1e-9) return true;
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  function limitsAt(y, poly) {
    var xs = [];
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var a = poly[j], b = poly[i];
      if (a.weight === b.weight) { if (a.weight === y) { xs.push(a.arm, b.arm); } continue; }
      if ((y >= Math.min(a.weight, b.weight)) && (y <= Math.max(a.weight, b.weight))) xs.push(a.arm + (b.arm - a.arm) * (y - a.weight) / (b.weight - a.weight));
    }
    if (!xs.length) return null;
    return { forward: Math.min.apply(null, xs), aft: Math.max.apply(null, xs) };
  }
  function checkPoint(w, cg, env, maxW) {
    var res = { weight: r(w, 2), cg: r(cg, 3) };
    if (fin(maxW) && w > maxW + 1e-9) { res.within = false; res.why = 'Over the maximum weight by ' + r(w - maxW, 1) + '.'; }
    if (env) {
      var inside = pointInPolygon(cg, w, env), lim = limitsAt(w, env);
      if (lim) { res.forwardLimit = r(lim.forward, 3); res.aftLimit = r(lim.aft, 3); res.marginForward = r(cg - lim.forward, 3); res.marginAft = r(lim.aft - cg, 3); }
      if (res.within !== false) {
        res.within = inside;
        if (!inside) res.why = !lim ? 'This weight is outside the envelope\'s weight range.' : cg < lim.forward ? 'Centre of gravity is forward of the limit by ' + r(lim.forward - cg, 3) + '.' : 'Centre of gravity is aft of the limit by ' + r(cg - lim.aft, 3) + '.';
      }
    } else if (res.within === undefined) res.within = null;
    return res;
  }
  function weightBalance(input) {
    if (!isObj(input) || !Array.isArray(input.items) || !input.items.length) return fail('NO_ITEMS', 'List each item with its weight and arm.');
    var tw = 0, tm = 0, rows = [];
    for (var i = 0; i < input.items.length; i++) {
      var it = input.items[i] || {}, w = num(it.weight), a = num(it.arm);
      if (!fin(w) || w < 0) return fail('BAD_ITEM', 'Item ' + (i + 1) + ' needs a weight of 0 or more.');
      if (!fin(a)) return fail('BAD_ITEM', 'Item ' + (i + 1) + ' needs an arm (distance from the datum).');
      tw += w; tm += w * a; rows.push({ name: String(it.name || 'Item ' + (i + 1)).slice(0, 60), weight: w, arm: a, moment: r(w * a, 2) });
    }
    if (tw <= 0) return fail('NO_WEIGHT', 'Total weight must be more than 0.');
    var env = null;
    if (Array.isArray(input.envelope) && input.envelope.length) {
      if (input.envelope.length < 3) return fail('BAD_ENVELOPE', 'The envelope needs at least 3 corner points (arm and weight).');
      env = [];
      for (var k = 0; k < input.envelope.length; k++) {
        var p = input.envelope[k] || {}, pa = num(p.arm), pw = num(p.weight);
        if (!fin(pa) || !fin(pw)) return fail('BAD_ENVELOPE', 'Envelope point ' + (k + 1) + ' needs an arm and a weight.');
        env.push({ arm: pa, weight: pw });
      }
    }
    var maxW = num(input.maxWeight);
    var cg = tm / tw;
    var out = { ok: true, items: rows, totalWeight: r(tw, 2), totalMoment: r(tm, 2), cg: r(cg, 3), takeoff: checkPoint(tw, cg, env, maxW), note: PLANNING };
    var mac = isObj(input.mac) ? input.mac : null;
    if (mac && fin(num(mac.lemac)) && fin(num(mac.length)) && num(mac.length) > 0) out.takeoff.percentMac = r(100 * (cg - num(mac.lemac)) / num(mac.length), 2);
    if (isObj(input.fuelBurn)) {
      var fw = num(input.fuelBurn.weight), fa = num(input.fuelBurn.arm);
      if (!fin(fw) || fw < 0 || !fin(fa)) return fail('BAD_BURN', 'Fuel burn needs a weight of 0 or more and the fuel arm.');
      if (fw >= tw) return fail('BAD_BURN', 'Fuel burned can\'t be more than the total weight.');
      var lw = tw - fw, lcg = (tm - fw * fa) / lw;
      out.landing = checkPoint(lw, lcg, env, num(input.maxLandingWeight));
      if (mac && fin(num(mac.lemac)) && fin(num(mac.length)) && num(mac.length) > 0) out.landing.percentMac = r(100 * (lcg - num(mac.lemac)) / num(mac.length), 2);
      out.cgTravel = r(lcg - cg, 3);
    }
    var bad = [out.takeoff, out.landing].filter(function (x) { return x && x.within === false; });
    out.verdict = !env && !fin(maxW) ? 'no-limits-given' : bad.length ? 'outside-limits' : 'within-limits';
    out.headline = out.verdict === 'no-limits-given' ? 'Total ' + out.totalWeight + ', centre of gravity ' + out.cg + '. Add the envelope from the flight manual to check limits.'
      : bad.length ? 'Outside limits: ' + bad.map(function (b) { return b.why; }).join(' ') : 'Within the limits you entered' + (out.landing ? ' at takeoff and landing.' : '.');
    return out;
  }

  // ------------------------------------------------------------ 4. rocket staging
  function rocketStaging(input) {
    if (!isObj(input) || !Array.isArray(input.stages) || !input.stages.length) return fail('NO_STAGES', 'List the stages from the first (bottom) to the last.');
    if (input.stages.length > 6) return fail('TOO_MANY', 'Up to 6 stages.');
    var payload = num(input.payloadKg);
    if (input.payloadKg === undefined || input.payloadKg === '') payload = 0;
    if (!fin(payload) || payload < 0) return fail('BAD_PAYLOAD', 'Payload must be 0 kg or more.');
    var st = [];
    for (var i = 0; i < input.stages.length; i++) {
      var s = input.stages[i] || {}, wet = num(s.wetMassKg), prop = num(s.propellantMassKg), isp = num(s.ispS), thr = num(s.thrustN);
      if (!fin(wet) || wet <= 0) return fail('BAD_STAGE', 'Stage ' + (i + 1) + ' needs its full (wet) mass in kg.');
      if (!fin(prop) || prop <= 0 || prop >= wet) return fail('BAD_STAGE', 'Stage ' + (i + 1) + ' propellant must be more than 0 and less than its wet mass.');
      if (!fin(isp) || isp <= 0 || isp > 10000) return fail('BAD_STAGE', 'Stage ' + (i + 1) + ' needs a specific impulse in seconds.');
      st.push({ name: String(s.name || 'Stage ' + (i + 1)).slice(0, 40), wet: wet, prop: prop, isp: isp, thrust: fin(thr) && thr > 0 ? thr : null });
    }
    var out = [], total = 0, liftoff = payload;
    st.forEach(function (s) { liftoff += s.wet; });
    for (var k = 0; k < st.length; k++) {
      var m0 = payload; for (var j = k; j < st.length; j++) m0 += st[j].wet;
      var mf = m0 - st[k].prop, ve = st[k].isp * G0, dv = ve * Math.log(m0 / mf);
      total += dv;
      var row = { stage: st[k].name, startMassKg: r(m0, 1), burnoutMassKg: r(mf, 1), massRatio: r(m0 / mf, 4), exhaustVelocityMps: r(ve, 1), deltaVMps: r(dv, 1),
        structuralFraction: r((st[k].wet - st[k].prop) / st[k].wet, 4) };
      if (st[k].thrust) {
        row.burnTimeS = r(st[k].prop * ve / st[k].thrust, 1);
        row.twrStart = r(st[k].thrust / (m0 * G0), 3);
        row.twrEnd = r(st[k].thrust / (mf * G0), 3);
      }
      out.push(row);
    }
    var res = { ok: true, stages: out, totalDeltaVMps: r(total, 1), liftoffMassKg: r(liftoff, 1), payloadFraction: r(payload / liftoff, 5),
      references: [
        { target: 'Low Earth orbit, including typical gravity and drag losses', deltaVMps: '9,300 to 10,000' },
        { target: 'LEO to geostationary transfer orbit (from 28.5 degrees)', deltaVMps: 'about 2,450' },
        { target: 'LEO to trans-lunar injection', deltaVMps: 'about 3,150' }
      ],
      note: 'Ideal rocket equation (Tsiolkovsky). Real vehicles lose 1,500 to 2,000 m/s to gravity, drag and steering on the way to orbit, and thrust at sea level is lower than in vacuum. Learning and sizing aid only.' };
    if (out[0].twrStart !== undefined && out[0].twrStart <= 1) res.warning = 'First-stage thrust-to-weight is ' + out[0].twrStart + ', so it would not leave the pad.';
    return res;
  }

  // ------------------------------------------------------------ 5. orbits and transfers
  var BODIES = {
    earth: { name: 'Earth', mu: 398600.4418, radius: 6378.137 },
    moon: { name: 'Moon', mu: 4902.800066, radius: 1737.4 },
    mars: { name: 'Mars', mu: 42828.37, radius: 3396.19 }
  };
  function fmtTime(s) { var h = Math.floor(s / 3600), m = Math.round((s - h * 3600) / 60); if (m === 60) { h++; m = 0; } return h ? h + ' h ' + m + ' min' : m + ' min'; }
  function orbit(input) {
    if (!isObj(input)) return fail('BAD_INPUT', 'Pick a body and give an orbit or a transfer.');
    var b = BODIES[String(input.body || 'earth').toLowerCase()];
    if (!b) return fail('BAD_BODY', 'Body must be earth, moon or mars.');
    var out = { ok: true, body: b.name, muKm3s2: b.mu, radiusKm: b.radius };
    var did = false;
    if (input.periapsisKm !== undefined && input.periapsisKm !== '') {
      var hp = num(input.periapsisKm), ha = input.apoapsisKm === undefined || input.apoapsisKm === '' ? hp : num(input.apoapsisKm);
      if (!fin(hp) || hp < 0) return fail('BAD_ORBIT', 'Lowest altitude (periapsis) must be 0 km or more above the surface.');
      if (!fin(ha) || ha < hp) return fail('BAD_ORBIT', 'Highest altitude (apoapsis) must be at least the lowest altitude.');
      var rp = b.radius + hp, ra = b.radius + ha, a = (rp + ra) / 2, e = (ra - rp) / (ra + rp);
      var T = 2 * Math.PI * Math.sqrt(a * a * a / b.mu);
      out.orbit = { periapsisKm: hp, apoapsisKm: ha, semiMajorAxisKm: r(a, 3), eccentricity: r(e, 6), periodS: r(T, 1), periodText: fmtTime(T),
        speedAtPeriapsisKmS: r(Math.sqrt(b.mu * (2 / rp - 1 / a)), 4), speedAtApoapsisKmS: r(Math.sqrt(b.mu * (2 / ra - 1 / a)), 4),
        escapeSpeedAtPeriapsisKmS: r(Math.sqrt(2 * b.mu / rp), 4), specificEnergyKm2s2: r(-b.mu / (2 * a), 4), orbitsPerDay: r(86400 / T, 3) };
      if (b.name === 'Earth' && hp < 160) out.orbit.warning = 'Below about 160 km, drag brings an orbit down within hours to days.';
      did = true;
    }
    if (input.fromKm !== undefined && input.fromKm !== '' && input.toKm !== undefined && input.toKm !== '') {
      var h1 = num(input.fromKm), h2 = num(input.toKm);
      if (!fin(h1) || !fin(h2) || h1 < 0 || h2 < 0) return fail('BAD_TRANSFER', 'Transfer altitudes must be 0 km or more.');
      if (h1 === h2) return fail('BAD_TRANSFER', 'The two orbits are the same.');
      var r1 = b.radius + h1, r2 = b.radius + h2, at = (r1 + r2) / 2;
      var v1 = Math.sqrt(b.mu / r1), v2 = Math.sqrt(b.mu / r2);
      var vp = Math.sqrt(b.mu * (2 / r1 - 1 / at)), va = Math.sqrt(b.mu * (2 / r2 - 1 / at));
      var dv1 = Math.abs(vp - v1), dv2 = Math.abs(v2 - va), tof = Math.PI * Math.sqrt(at * at * at / b.mu);
      out.transfer = { type: 'Hohmann, between circular coplanar orbits', fromKm: h1, toKm: h2, circularSpeedFromKmS: r(v1, 4), circularSpeedToKmS: r(v2, 4),
        burn1KmS: r(dv1, 4), burn2KmS: r(dv2, 4), totalKmS: r(dv1 + dv2, 4), transferTimeS: r(tof, 1), transferTimeText: fmtTime(tof) };
      did = true;
    }
    if (!did) return fail('NOTHING_TO_DO', 'Give an orbit (lowest and highest altitude) or a transfer (from and to altitudes).');
    out.note = 'Two-body Kepler orbits with no drag, oblateness or plane change. Learning and sizing aid only.';
    return out;
  }

  var api = {
    _helpers: { isaAtGeopotential: isaAtGeopotential, LAYERS: LAYERS, BODIES: BODIES, pointInPolygon: pointInPolygon },
    'fgt.aerospace.standard-atmosphere': { id: 'fgt.aerospace.standard-atmosphere', run: atmosphere },
    'fgt.aerospace.wind-triangle': { id: 'fgt.aerospace.wind-triangle', run: windTriangle },
    'fgt.aerospace.weight-balance': { id: 'fgt.aerospace.weight-balance', run: weightBalance },
    'fgt.aerospace.rocket-staging': { id: 'fgt.aerospace.rocket-staging', run: rocketStaging },
    'fgt.aerospace.orbit-transfer': { id: 'fgt.aerospace.orbit-transfer', run: orbit }
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else { root.FinisterTools = root.FinisterTools || {}; Object.keys(api).forEach(function (k) { if (k !== '_helpers') root.FinisterTools[k] = api[k]; }); root.FinisterAerospace = api; }
})(typeof window !== 'undefined' ? window : globalThis);
