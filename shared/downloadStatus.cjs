'use strict';

function isNetworkError(text) {
  return /ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|getaddrinfo|network|socket hang up/i.test(String(text || ''));
}

/** Plain sentence for a weight-download failure. Empty when there is nothing to say. */
function explainDownload(input) {
  const state = String(input && input.state || '');
  const error = String(input && input.error || '');
  if (state === 'needs-folder' || /models folder/i.test(error)) {
    return 'Choose a weights folder under Paths, then try the download again.';
  }
  if (state === 'checksum-mismatch' || /sha-256/i.test(error)) {
    return 'This file does not match the published checksum. Download it again.';
  }
  if (state === 'size-mismatch') {
    return 'This file is the wrong size. Download it again.';
  }
  if (state === 'cancelled' || error === 'cancelled') {
    return 'Download cancelled. The partial file is kept, so the next download resumes.';
  }
  if (state === 'unverified') {
    return 'Downloaded. This file has no published checksum yet.';
  }
  if (state === 'partial') {
    return 'Download paused. The partial file is kept, so the next download resumes.';
  }
  if (isNetworkError(error) || isNetworkError(state)) {
    return 'The download could not reach the server. Check the connection and try again.';
  }
  if (state === 'error' || (error && state !== 'installed' && state !== 'downloading' && state !== 'starting')) {
    return 'The download did not finish. The partial file is kept, so the next download resumes.';
  }
  return '';
}

module.exports = { explainDownload, isNetworkError };
