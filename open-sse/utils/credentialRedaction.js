// Shared by public errors and operator diagnostics. Work only on the bounded
// text supplied by those callers; never decode or retain an original token.
const BARE_CREDENTIAL = /\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{8,}|AIza[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|ya29\.[A-Za-z0-9._~+/=-]+|1\/\/[A-Za-z0-9._~+/=-]{8,})/g;
const APPEAL_PARAMETER = /([?&]|\b)(plt=)[^\s&"'<>#]*/gi;

export function redactCredentialSecrets(text) {
  return text.replace(BARE_CREDENTIAL, "[REDACTED]").replace(APPEAL_PARAMETER, "$1$2[REDACTED]");
}
