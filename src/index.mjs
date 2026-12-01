// Neon Functions entry: default export with fetch(request).
import registry from './registry.cjs';
import { createRunner } from './runner.mjs';
import validators from './validators.generated.cjs';

const app = createRunner(registry.loadAll(), validators, process.env);
export default { fetch: (request) => app.fetch(request) };
