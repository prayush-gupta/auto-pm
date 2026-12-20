'use strict';

const credentialValue = /-----BEGIN [^-]*PRIVATE KEY-----|\bbearer\s+[\w.+/-]{8,}|\bsk-[\w-]{12,}|\bgh[pousr]_\w+|\bgithub_pat_\w+|\bAKIA[A-Z0-9]{16}\b|\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/i;
const accessParameter = /(?:^|[?&#;/:=])(?:[\w.-]*?(?:token|signature|password|passwd|credential|secret|api[_-]?key|access[_-]?key|authorization|session(?:[_-]?id)?)[\w.-]*|sig|hmac|key|auth|code|jwt|sso|samlresponse|policy|googleaccessid|authkey|resourcekey|rlkey|x-amz-[\w-]+|x-goog-[\w-]+|x-ms-[\w-]+)\s*=/i;
const embeddedUserInfo = /https?:\/\/[^/\s?#]*@/i;

function referenceUrl(address) {
 if (typeof address !== 'string' || address.length > 2000 || /[\s\\\x00-\x1f\x7f]/.test(address) ||
     !/^https?:\/\//i.test(address) || embeddedUserInfo.test(address)) return null;
 try {
  const url = new URL(address);
  if (url.username || url.password || url.href.length > 2000) return null;
  // Inspect decoded components as well as raw text, including nested/encoded links.
  let components = url.pathname + url.search + url.hash;
  for (;;) {
   if (credentialValue.test(components) || accessParameter.test(components) || embeddedUserInfo.test(components)) return null;
   const decoded = components.replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
   if (decoded === components) return url.href;
   components = decoded;
  }
 } catch {
  return null;
 }
}

function containsCredential(line) {
 return credentialValue.test(line) ||
  /\b(?:password|secret|api[_ -]?key|token|authorization)\s*[:=]\s*\S+/i.test(line) ||
  (line.match(/https?:\/\/[^\s<>"`]+/gi) || []).some(address => !referenceUrl(address));
}

module.exports = {referenceUrl, containsCredential};
