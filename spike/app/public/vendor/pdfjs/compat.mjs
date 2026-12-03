// Minimal polyfills for PDF.js 5.4 on Safari versions that do not yet
// implement these newer platform APIs. Only missing methods are installed;
// native implementations are never replaced.
//
// pdf.js calls URL.parse() and Promise.withResolvers() unconditionally in
// both the main module and the worker. iPadOS 17.x has neither.

if (typeof URL.parse !== 'function') {
  // Standard URL.parse semantics: return a URL, or null when the input (with
  // an optional base) is not a valid URL. When no base is supplied, only an
  // absolute URL is accepted.
  URL.parse = function parse(url, base) {
    try {
      return base === undefined ? new URL(url) : new URL(url, base);
    } catch {
      return null;
    }
  };
}

if (typeof Promise.withResolvers !== 'function') {
  Promise.withResolvers = function withResolvers() {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    });
    return { promise, resolve, reject };
  };
}
