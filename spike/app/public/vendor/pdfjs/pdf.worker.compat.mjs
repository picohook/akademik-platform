// PDF.js worker entry point with compatibility polyfills loaded first.
// Keep the static-import order: pdf.worker.mjs evaluates URL.parse and
// Promise.withResolvers as soon as it loads. The re-export is required by
// PDFWorker._setupFakeWorkerGlobal, which dynamically imports workerSrc and
// reads worker.WorkerMessageHandler when a Worker cannot be created.
import './compat.mjs';
import './pdf.worker.mjs';
export * from './pdf.worker.mjs';
