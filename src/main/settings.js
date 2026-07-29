'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = require('../../config/defaultRules.json');

function deepMerge(base, over) {
  if (Array.isArray(over)) return over.slice();
  if (over && typeof over === 'object') {
    const out = Array.isArray(base) ? [] : { ...base };
    for (const k of Object.keys(over)) out[k] = deepMerge(base ? base[k] : undefined, over[k]);
    return out;
  }
  return over === undefined ? base : over;
}

class Settings {
  constructor(userDataDir) {
    this.file = path.join(userDataDir, 'settings.json');
    this.user = {};
    try { this.user = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { this.user = {}; }
  }

  /** Effective rules = defaults with user overrides applied. */
  rules() { return deepMerge(DEFAULTS, this.user); }

  get(key, fallback) {
    const eff = this.rules();
    return key in eff ? eff[key] : fallback;
  }

  /** Persist a partial override object (only what the user changed). */
  save(partial) {
    this.user = deepMerge(this.user, partial);
    fs.writeFileSync(this.file, JSON.stringify(this.user, null, 2), 'utf8');
    return this.rules();
  }

  reset() {
    this.user = {};
    try { fs.unlinkSync(this.file); } catch {}
    return this.rules();
  }
}

module.exports = { Settings, DEFAULTS };
