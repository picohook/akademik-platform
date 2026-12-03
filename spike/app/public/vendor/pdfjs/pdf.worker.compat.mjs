// PDF.js worker entry point with compatibility polyfills loaded first.
// Keep the static-import order: pdf.worker.mjs evaluates URL.parse and
// Promise.withResolvers as soon as it loads.
import './compat.mjs';
import './pdf.worker.mjs';
