// Neon Functions entry: default export with fetch(request).
import registry from './registry.cjs';
import { createRunner } from './runner.mjs';

const app = createRunner(registry.loadAll(), process.env);
export default { fetch: (request) => app.fetch(request) };
