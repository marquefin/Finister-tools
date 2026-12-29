// Neon Functions entry: default export with fetch(request).
// Finister Global Trust, founder Marque Treyvaughn Finister.
import { createRunner } from './runner.mjs';
import { createStore } from './store.mjs';
import { neonSource } from './neon-source.mjs';
import { paypalVerifier } from './paypal.mjs';
import checkoutHtml from './checkout.html'; // bundled as text (scripts/build.sh)

const log = (o) => console.log(JSON.stringify(o));
const source = neonSource(process.env);
const store = createStore(source, log);
const app = createRunner(store, process.env, log, { testKey: source.testKey, recordCheck: source.recordCheck, signature: source.signature, lastTick: source.lastTick, autoPin: source.autoPin, autoList: () => source.autoList(), buyers: source.buyers, team: source.team,
  paypal: { verifier: paypalVerifier(process.env), settings: source.paypalSettings, apply: source.paypalApply },
  checkout: { html: checkoutHtml, plans: source.checkoutPlans, claim: source.checkoutClaim, packs: source.checkoutPacks, labelOk: source.labelOk, packClaim: source.packClaim } });
export default { fetch: (request) => app.fetch(request) };
