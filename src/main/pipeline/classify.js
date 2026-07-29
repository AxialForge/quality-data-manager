'use strict';
/**
 * Decide a flagged row's disposition given the review-acceptance policy.
 *
 * `reject`-level issues can NEVER be auto-allowed (bad/missing required data must
 * be seen by a human). `ambiguous` and `duplicate` can each be auto-allowed via
 * settings (behavior.autoAllow) — when a row's only blocking issues are of an
 * allowed kind, it commits directly and carries a `reviewNote` recording that it
 * was let through (e.g. "allowed: duplicate") so nothing enters silently.
 *
 * @param {{hasReject:boolean, hasAmbiguous:boolean, hasWarn:boolean, isDup:boolean}} flags
 * @param {{duplicate?:boolean, ambiguous?:boolean}} autoAllow
 * @returns {{status:'commit'|'quarantine', reviewNote:string}}
 */
function classifyDisposition(flags, autoAllow = {}) {
  const { hasReject = false, hasAmbiguous = false, isDup = false } = flags || {};
  const allowDup = !!autoAllow.duplicate;
  const allowAmb = !!autoAllow.ambiguous;

  const blocked = hasReject || (hasAmbiguous && !allowAmb) || (isDup && !allowDup);
  if (blocked) return { status: 'quarantine', reviewNote: '' };

  const allowed = [];
  if (isDup && allowDup) allowed.push('duplicate');
  if (hasAmbiguous && allowAmb) allowed.push('ambiguous');
  return { status: 'commit', reviewNote: allowed.length ? `allowed: ${allowed.join(', ')}` : '' };
}

module.exports = { classifyDisposition };
