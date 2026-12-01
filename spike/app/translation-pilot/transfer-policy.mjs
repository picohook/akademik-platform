// Local-document transfer contract for a future UI. The pilot does not send
// local documents. A caller may transmit ONLY the selected text, after an
// explicit user action and consent; file metadata, notes and the full document
// are rejected here, before any provider call.

const FORBIDDEN_FIELDS = ['document', 'fullDocument', 'fileName', 'filename', 'path', 'notes', 'note'];

export class TransferPolicyError extends Error {
  constructor(code) {
    super(code);
    this.name = 'TransferPolicyError';
    this.code = code;
  }
}

export function buildExplicitTranslationTransfer(input = {}) {
  for (const key of FORBIDDEN_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(input, key)) throw new TransferPolicyError('document_metadata_forbidden');
  }
  if (input.explicitAction !== true || input.consent !== true) throw new TransferPolicyError('consent_required');
  const text = String(input.text ?? '').trim();
  if (!text) throw new TransferPolicyError('empty_selection');
  if (text.length > 2000) throw new TransferPolicyError('selection_too_long');
  if (!['tr', 'en'].includes(input.sourceLang) || !['tr', 'en'].includes(input.targetLang)) {
    throw new TransferPolicyError('unsupported_language');
  }
  if (input.sourceLang === input.targetLang) throw new TransferPolicyError('same_source_and_target');
  // This exact shape is the only thing that may cross the network boundary.
  return { text, sourceLang: input.sourceLang, targetLang: input.targetLang };
}
