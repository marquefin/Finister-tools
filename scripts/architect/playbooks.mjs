// Finister Architect playbooks: ordered workflows across the Finister calculators.
// Each step names a tool id on the public site, what to do there and what to carry to the next step.
// build-catalog.mjs checks that every tool id exists before it writes the catalog.
export const PLAYBOOKS = [
  {
    id: 'email-domain', title: 'Lock down email for your domain', agent: 'Finister Guard',
    goal: 'Stop people sending email that pretends to be from your domain, and see reports when they try.',
    words: 'email domain spoof spoofing dmarc spf dkim mta-sts caa phishing mail sender reject',
    steps: [
      { tool: 'fgt.set32-sea-detail-2.spf-lookup-budget', do: 'List every service that sends mail as your domain and build one SPF record under the 10-lookup limit.', carry: 'The domain you entered.' },
      { tool: 'fgt.set24-reveille-2.dkim-selector-record', do: 'Turn the public key your mail provider gives you into the DKIM TXT record.', carry: 'The domain and selector.' },
      { tool: 'fgt.set24-holiday-routine.dmarc-record-builder', do: 'Start DMARC at p=none with a report address, then move to quarantine and reject once reports are clean.', carry: 'The report address (rua).' },
      { tool: 'fgt.set34.dmarc', do: 'Check that a real message\'s From, envelope and DKIM domains line up so DMARC passes.', carry: 'Nothing; fix any domain that does not align.' },
      { tool: 'fgt.set28-anchors-aweigh.mta-sts-tls-rpt', do: 'Require encrypted delivery to your mail servers and get TLS reports.', carry: 'The domain.' },
      { tool: 'fgt.set24-underway.caa-records', do: 'Say which certificate authorities may issue for the domain (the MTA-STS host needs a certificate).', carry: 'Nothing.' },
      { tool: 'fgt.protector.email-header-check', do: 'Paste the headers of a test message you sent and confirm SPF, DKIM and DMARC all pass.', carry: 'Nothing; this is the final check.' },
    ],
  },
  {
    id: 'website-headers', title: 'Harden a website\'s security headers', agent: 'Finister Guard',
    goal: 'Ship a Content-Security-Policy, HSTS and pinned scripts that a scanner like Guard Tester grades well.',
    words: 'website site web security headers csp content security policy hsts preload sri subresource integrity tls dane https',
    steps: [
      { tool: 'fgt.set35-bravo-zulu-2.sri-hash', do: 'Hash each third-party script and stylesheet so the browser refuses changed copies.', carry: 'The sha384 values, for the integrity attributes and the CSP.' },
      { tool: 'fgt.set3-l1sjxp.csp-header', do: 'Build the Content-Security-Policy, starting in report-only mode.', carry: 'The headerValue, into the auditor.' },
      { tool: 'fgt.set35-bravo-zulu-2.csp-audit', do: 'Paste the policy and fix every high finding before you enforce it.', carry: 'The final policy, to your server config.' },
      { tool: 'fgt.set3-qnqvmm.hsts-preload-audit', do: 'Check the Strict-Transport-Security header is ready for the preload list.', carry: 'The recommendedHeader.' },
      { tool: 'fgt.set11-qdukn9.dane-tlsa', do: 'Optional: publish a TLSA record for the certificate if your DNS is signed.', carry: 'Nothing.' },
    ],
  },
  {
    id: 'postgres-tuning', title: 'Tune a PostgreSQL server', agent: 'Finister Assistant',
    goal: 'Size memory, checkpoints and autovacuum for a busy database.',
    words: 'postgres postgresql database db tuning memory work_mem autovacuum vacuum checkpoint wal huge pages performance',
    steps: [
      { tool: 'fgt.set10-2a4m6k.work-mem', do: 'Size work_mem from RAM, shared_buffers and the number of active queries.', carry: 'shared_buffers and max_connections.' },
      { tool: 'fgt.set26-reveille.postgres-huge-pages', do: 'Reserve huge pages for shared memory on the host.', carry: 'Nothing.' },
      { tool: 'fgt.set13-c3aay9.checkpoint-pacer', do: 'Set checkpoint_timeout and max_wal_size from your WAL rate and recovery target.', carry: 'Nothing.' },
      { tool: 'fgt.set10-9ckzjn.autovacuum', do: 'Tune autovacuum for the biggest, busiest tables.', carry: 'Nothing; apply the ALTER TABLE lines.' },
    ],
  },
  {
    id: 'after-hack', title: 'Recover after a scam or a hacked account', agent: 'Finister Angel',
    goal: 'Get from "something is wrong" to locked-down accounts, in order.',
    words: 'hacked hack scam scammed fraud stolen account password breach identity theft recover recovery phishing',
    steps: [
      { tool: 'fgt.angel.scam-check', do: 'Paste the message or describe the call to see what kind of scam it was.', carry: 'The kind of scam, to pick the recovery plan.' },
      { tool: 'fgt.angel.recovery-plan', do: 'Pick what happened and do the "now" steps first.', carry: 'The accounts that were touched.' },
      { tool: 'fgt.protector.recovery-map', do: 'Map which account resets which, so you secure email and phone first.', carry: 'The order to change passwords.' },
      { tool: 'fgt.protector.password-strength', do: 'Check each new password or passphrase before you use it.', carry: 'Nothing.' },
      { tool: 'fgt.protector.breach-check', do: 'Confirm a new password is not on a known leak list.', carry: 'Nothing.' },
    ],
  },
  {
    id: 'share-safely', title: 'Share a file or screenshot safely', agent: 'Finister Protect',
    goal: 'Remove secrets and location data, then send it locked with a fingerprint the other side can check.',
    words: 'share send file photo picture screenshot secret password key leak redact location metadata exif encrypt lock',
    steps: [
      { tool: 'fgt.protect.leak-scanner', do: 'Paste the text or log and black out keys, passwords and personal numbers.', carry: 'The redacted text.' },
      { tool: 'fgt.protect.photo-cleaner', do: 'Strip location and camera data from any photos.', carry: 'The cleaned file.' },
      { tool: 'fgt.protect.passphrase-lock', do: 'Lock the file with a passphrase you tell the other person another way.', carry: 'The locked file.' },
      { tool: 'fgt.protect.file-fingerprint', do: 'Send the SHA-256 fingerprint separately so they can confirm it arrived unchanged.', carry: 'Nothing.' },
    ],
  },
  {
    id: 'flight-planning', title: 'Plan a VFR cross-country (planning aid)', agent: 'Finister Aerospace',
    goal: 'From the weather report to heading, fuel and balance, for study and pre-flight planning. Not for navigation; the flight manual and official sources govern.',
    words: 'flight fly flying aircraft airplane plane pilot vfr cross country navigation weather metar density altitude wind heading crosswind fuel weight balance cg',
    steps: [
      { tool: 'fgt.set47.metar', do: 'Decode the departure airport METAR.', carry: 'Altimeter setting, temperature and wind.' },
      { tool: 'fgt.aerospace.standard-atmosphere', do: 'Enter field elevation, altimeter and temperature to get density altitude.', carry: 'Density altitude, for the performance charts.' },
      { tool: 'fgt.aerospace.wind-triangle', do: 'Solve each leg for heading, groundspeed, time and fuel, and check the runway crosswind.', carry: 'Fuel burned, for the landing balance check.' },
      { tool: 'fgt.aerospace.weight-balance', do: 'Load the aircraft and check takeoff and landing CG against the envelope.', carry: 'Nothing.' },
      { tool: 'fgt.set75.geoid-cold-altimetry', do: 'On a cold day, correct published altitudes for temperature.', carry: 'Nothing.' },
    ],
  },
  {
    id: 'mission-study', title: 'Size a small satellite mission (learning)', agent: 'Finister Aerospace',
    goal: 'From launcher delta-v to the orbit, passes over you and the radio link margin.',
    words: 'satellite space spaceflight rocket launch orbit leo geo transfer hohmann delta-v pass tle ground station dish link budget radio',
    steps: [
      { tool: 'fgt.aerospace.rocket-staging', do: 'Check the launcher has enough delta-v for the target orbit.', carry: 'The orbit altitude you can reach.' },
      { tool: 'fgt.aerospace.orbit-transfer', do: 'Get the period and speed, and the burns to raise the orbit if needed.', carry: 'The orbit altitude and period.' },
      { tool: 'fgt.set75.tle-omm-pass-predictor', do: 'With an element set, list the passes over your ground station.', carry: 'Pass elevation and range.' },
      { tool: 'fgt.set93.geo-look-angles', do: 'For a geostationary relay, point the dish.', carry: 'Slant range.' },
      { tool: 'fgt.soldier.link-budget', do: 'Use the slant range and frequency to check the radio link margin.', carry: 'Nothing.' },
    ],
  },
  {
    id: 'sea-passage', title: 'Plan a coastal passage (planning aid)', agent: 'Finister Sailor',
    goal: 'Route, tide, depth under the keel, wind and traffic, for passage planning. Use official charts and notices.',
    words: 'sail sailing boat ship sea passage voyage route tide depth keel ukc wind grib ais traffic colregs lights almanac navigation',
    steps: [
      { tool: 'fgt.sailor.geodesic-rhumb', do: 'Get distance and course for each leg.', carry: 'Leg distances.' },
      { tool: 'fgt.set62.harmonic-tide-predictor', do: 'Predict the tide at the shallowest point for your arrival time.', carry: 'Tide height.' },
      { tool: 'fgt.sailor.catzoc-ukc', do: 'Check net under-keel clearance with chart uncertainty and squat.', carry: 'Maximum safe speed.' },
      { tool: 'fgt.sailor.grib2-true-wind', do: 'Read the forecast wind along the route.', carry: 'Nothing.' },
      { tool: 'fgt.sailor.ais-cpa-colregs', do: 'Underway, check closest approach to other ships.', carry: 'Nothing.' },
      { tool: 'fgt.set83.colregs-lights-signals', do: 'Check the lights and signals you and others must show.', carry: 'Nothing.' },
      { tool: 'fgt.set83.sun-aries-almanac', do: 'Get sunset and twilight times for the passage.', carry: 'Nothing.' },
    ],
  },
  {
    id: 'land-nav', title: 'Plan a foot movement with radio check (planning aid)', agent: 'Finister Soldier',
    goal: 'Grid references, bearings, load and battery endurance, and a radio link check, for training.',
    words: 'land navigation map compass grid mgrs utm bearing azimuth resection march hike load ruck battery radio',
    steps: [
      { tool: 'fgt.soldier.mgrs-utm-ups', do: 'Convert the start and finish to grid references.', carry: 'Coordinates.' },
      { tool: 'fgt.set84.landnav-gm-resection', do: 'Convert grid bearings to magnetic and fix your position by resection.', carry: 'Nothing.' },
      { tool: 'fgt.soldier.pandolf-bb2590', do: 'Estimate energy cost for the load and how long the radio batteries last.', carry: 'Nothing.' },
      { tool: 'fgt.soldier.link-budget', do: 'Check the radio link margin over the distance.', carry: 'Nothing.' },
    ],
  },
  {
    id: 'outdoor-work', title: 'Check an outdoor work day for heat, air and lifting', agent: 'Finister Angel',
    goal: 'Plan breaks, protection and lifts for a crew working outside.',
    words: 'work job site crew outdoor heat cold air quality smoke aqi wind chill lifting lift back noise hearing safety osha',
    steps: [
      { tool: 'fgt.set87.heat-index-wind-chill', do: 'Get the heat index or wind chill for the day.', carry: 'Risk level, to plan breaks.' },
      { tool: 'fgt.set87.aqi-calculator', do: 'Check the air quality index for smoke or ozone.', carry: 'Nothing.' },
      { tool: 'fgt.set87.niosh-lifting-equation', do: 'Check the heaviest regular lift.', carry: 'Nothing.' },
      { tool: 'fgt.set87.noise-dose', do: 'Add up the day\'s noise to see when hearing protection is needed.', carry: 'Nothing.' },
    ],
  },
];
