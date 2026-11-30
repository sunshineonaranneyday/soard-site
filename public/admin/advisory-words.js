/**
 * advisory-words.js: words the Advisory Board's staff screens and the site's server both say, kept in one place
 * ===========================================================================
 * Read by the server (functions/api/_advisory-mail.js, functions/api/_advisory-add.js) and by the pages
 * (./advisory-admin.js, ./advisory-applications.js), so what the page shows and what the server says of it are one.
 *   endSentence   a sentence that ends in something typed (an ask's title, a fundraiser's, a company): its own ? ! or .
 *                 ends it, never a second ("…a roofer?. Not sent" was Advisory Board QA round 28)
 *   signInNotSent a sign-in email that didn't go, from why: the email service's no, or the site's email not set up,
 *                 said as that and never sending staff to People or to a button that would only be refused again (round
 *                 28: "the email service refused" was said of email not set up)
 *   ADD_BUTTONS   the buttons in Add to Advisory Board's box, and pressWords: which of them a refusal of an out-of-date
 *                 box tells staff to press, from the same words the box draws them with (round 28: "press Add" beside a
 *                 box whose button is Link them)
 */

/** "Do you know a roofer?" stays as it is; "Testco" becomes "Testco." (closing quotes or brackets kept after it) */
export function endSentence(text) {
  const t = String(text ?? '').trim();
  return /[.?!…]['"’”)\]]*$/.test(t) ? t : `${t}.`;
}

/** "Ona", "Ona and Rex", "Ona, Rex and Hal" */
export const andWords = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);

/**
 * A sign-in email that didn't go, in words, from why (functions/api/_advisory-mail.js sendOutcome): one place for every
 * press that sends one (a member's row, the group's "Send the sign-in email to N", Add) and for their row on Run it after.
 * The site's email not set up is said as that, never as the email service's no, and sends nobody to People or to a
 * button that would only be refused again (Advisory Board QA round 28). names: who it was for, or their: "their sign-in
 * email"; setup: the site's email isn't set up; was: said once it is; then: what to do after the email service's no
 */
export function signInNotSent({ names = [], their = false, setup = false, was = false, then = 'then try again' } = {}) {
  const many = !their && names.length > 1;
  const who = their || !names.length ? 'their sign-in email' : many ? `the sign-in emails to ${andWords(names)}` : `${names[0]}’s sign-in email`;
  if (setup) return `The site’s email ${was ? 'wasn’t' : 'isn’t'} set up, so ${who} didn’t go.`;
  return `The email service refused ${who}, so ${many ? 'they' : 'it'} didn’t go. Check ${many ? 'their emails on their People pages' : 'their email on their People page'}, ${then}.`;
}
/** Add's next step after the email service refused their sign-in email */
export const ADD_REFUSED_THEN = 'then press Send the sign-in email on their row under Run it → Members';

/** Add to Advisory Board's box, by what its plan found: the words on each of its buttons (and while one works) */
export const ADD_BUTTONS = {
  same: 'Link them', linking: 'Linking…',
  new: 'Add them', adding: 'Adding…',
  // (someone on People has their name: the same person, or a different one; several: one button for each, "It's …")
  yes: 'The same person', other: 'A different person',
};

/**
 * Which of the box's buttons a refusal of an out-of-date box tells staff to press, for the box as it is now (the page
 * draws that plan's box as the refusal comes back): '' when it has none to press (joined, blocked, someone else adding)
 */
export function pressWords(plan) {
  if (!plan || plan.busy || plan.kind === 'joined' || plan.kind === 'blocked') return '';
  if (plan.kind === 'same') return `press ${ADD_BUTTONS.same}`;
  if (plan.kind === 'new') return `press ${ADD_BUTTONS.new}`;
  if (plan.kind === 'choose') return (plan.others || []).length ? 'press the button for who this is' : `press ${ADD_BUTTONS.yes} or ${ADD_BUTTONS.other}`;
  return '';
}
