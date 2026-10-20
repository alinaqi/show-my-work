// Consent is denied by default. It is intentionally in-memory: a new process
// must obtain fresh, explicit permission before transmitting data to an AI API.
let granted = false;

export class ConsentRequiredError extends Error {
  constructor() {
    super('Explicit user consent is required before sending data to the AI endpoint. Call grantConsent() after asking the user, or explicitly pass { consent: true }.');
    this.name = 'ConsentRequiredError';
    this.code = 'CONSENT_REQUIRED';
  }
}

/** Record that the user explicitly authorized sending data to the AI service. */
export function grantConsent() {
  granted = true;
}

/** Withdraw permission for future calls. */
export function revokeConsent() {
  granted = false;
}

export function hasConsent() {
  return granted;
}

/** Refuse network access unless consent has been explicitly granted. */
export function assertConsent(consent = granted) {
  if (consent !== true) throw new ConsentRequiredError();
}
