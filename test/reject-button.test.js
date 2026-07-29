'use strict';
// Regression guard for the "Reject button does nothing" bug.
//
// Review issue chips carry their severity *level* as a CSS class, and one of
// those levels is literally `reject`. When the action buttons also used the bare
// class `reject`/`approve`, `card.querySelector('.reject')` matched the issue
// chip (which renders before the button) on any invalid row, so the click
// handler was wired to the wrong element and the button appeared dead. The fix
// gives the buttons collision-proof classes (`rev-approve` / `rev-reject`). This
// test fails if a button class ever collides with an issue level again.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const raw = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'renderer.js'), 'utf8');
// Strip // line comments and /* */ block comments so the scan sees only code
// (the fix's own comment mentions the old selector by name).
const src = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:])\/\/.*$/gm, '$1');

// The severity levels an issue chip can carry as a class (see LEVEL_LABEL).
const ISSUE_LEVELS = ['reject', 'ambiguous', 'duplicate', 'warn'];

let pass = 0, fail = 0;
function check(label, cond) { if (cond) pass++; else { fail++; console.log(`  FAIL ${label}`); } }

// Pull the class list off the two review action buttons in the card markup.
const buttonClasses = [...src.matchAll(/<button class="(?:primary|ghost) ([a-z-]+)">(?:Approve|Reject)/g)]
  .map((m) => m[1]);

check('found both action buttons', buttonClasses.length === 2);
check('no action-button class collides with an issue severity level',
  buttonClasses.every((c) => !ISSUE_LEVELS.includes(c)));

// The click handlers must target those same collision-proof classes.
check('reject handler targets .rev-reject', /querySelector\('\.rev-reject'\)/.test(src));
check('approve handler targets .rev-approve', /querySelector\('\.rev-approve'\)/.test(src));

// And must NOT use the bare colliding selectors anymore.
check('no bare .reject selector remains', !/querySelector\('\.reject'\)/.test(src));
check('no bare .approve selector remains', !/querySelector\('\.approve'\)/.test(src));

console.log(`\nreject-button: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
