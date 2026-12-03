// DPS calculator: reproduces the game's premium "DPS" panel for any enemy and any gear set.
// The formulas and the way boosts combine follow the game's own shared combat code (read from the client, December 2026);
// the base formulas were also checked against in-game panels for melee. What the server decides on its own (arrow use,
// the loot roll, eating) is not in the client and still follows the wiki or players' reports.
IC.combat = (() => {
  const T = Math.trunc;
  const STYLE = ['None', 'Stab', 'Slash', 'Pound', 'Crush', 'Archery', 'Magic', 'Random', 'All', 'Dragonfire']; // 7: picked at random when the fight starts (Kronos), 8: weak to every style
  const kind = (style) => (style === 5 ? 'archery' : style === 6 || style === 9 ? 'magic' : 'melee');
  const HELMET = 889, DAGGER = 965, CHEFS_HAT = 676; // Bloodmoon helmet, Exterminator's parrying dagger, Chef's hat (named in the game code)
  // Accuracy and defence ratings: (bonus + 64) × (level + 8) / 10, rounded down.
  const aug = (bonus, level) => Math.floor((bonus + 64) * (level + 8) / 10);
  const stage = (a, d) => (a < d ? (a - 1) / (2 * d) : 1 - (d + 1) / (2 * a));
  // A hit is decided by two dice. From the ratings comes h; the attacker rolls a whole number under floor(100h), the
  // defender one under floor(101 − 100h), and the attack lands only if its roll is strictly higher. Accuracy boosts
  // multiply the attacker's roll (atk) and defence boosts the defender's (def); neither touches the ratings.
  const rolls = (acc, def) => { const h = stage(acc, Math.max(def, 1)); return { A: Math.floor(100 * h), D: Math.floor(101 - 100 * h) }; };
  const hitP = (A, D, atk, def) => {
    if (A <= 0) return 0; if (D <= 0) return 1;
    const k = (atk || 1) / (def || 1); let n = 0;
    for (let a = 0; a < A; a++) n += Math.min(D, Math.max(0, Math.ceil(a * k - 1e-9)));
    return n / (A * D);
  };
  const chance = (acc, def, atkPct, defPct) => { const r = rolls(acc, def); return hitP(r.A, r.D, 1 + (atkPct || 0) / 100, 1 + (defPct || 0) / 100); };
  const maxHit = (bonus, level) => Math.max(0, Math.floor((bonus / 8 + level + 13 + bonus * level / 64) / 10));
  // Expected attacks to kill: each attack hits with chance p for a whole number from min (normally 1) to max, capped by remaining HP.
  function attacksToKill(hp, p, max, min) {
    if (!(p > 0) || max < 1) return Infinity;
    min = Math.min(Math.max(1, min || 1), max);
    // Very long fights (the clan event boss): the in-game panel's own shortcut, exact to a fraction of an attack.
    if (hp > 50 * (min + max) / 2) return (hp / ((min + max) / 2) + 0.5) / p;
    const E = [0], n = max - min + 1;
    for (let h = 1; h <= hp; h++) {
      let s = 0;
      for (let d = min; d <= max; d++) s += E[Math.max(0, h - d)];
      E[h] = (1 + (p / n) * s) / p;
    }
    return E[hp];
  }
  // Boosts read straight from the loaded profile: jewellery enchantments and owned combat upgrades.
  function auto() {
    const p = IC.data.profile || {};
    // Ammo saver (upgrade type 13): the owned tier's chance, in percent, that a shot does not use up its arrow.
    const ammoSave = IC.upVal('ammo-saver', 15), U = IC.upTier;
    return { ench: p.enchantmentBoosts || {}, monsterHunter: U('monsterHunter') > 0, bountyHunter: U('upgrade_bounty_hunter') > 0, principles: U('upgrade_principles_of_combat') > 0, moonPower: U('upgrade_bloodmoon_helmet_upgrade') > 0, ammoSave };
  }
  const upgradeValue = (type, fallback) => { const u = IC.data.game.upgrades.find((x) => x.type === type); return (u && u.values[0]) || fallback; };
  // gear: { slot: itemId }. Returns summed bonuses plus the weapon. A two-handed weapon disables the off-hand.
  function gearTotals(gear) {
    const items = IC.data.game.items, tot = { str: 0, acc: 0, aStr: 0, aAcc: 0, mStr: 0, mAcc: 0, def: 0, aDef: 0, mDef: 0 };
    const weapon = gear.rightHand >= 0 ? items[gear.rightHand] : null;
    for (const [slot, id] of Object.entries(gear)) {
      const it = id >= 0 ? items[id] : null;
      if (!it || (slot === 'leftHand' && weapon && weapon.twoHanded)) continue;
      for (const k of Object.keys(tot)) tot[k] += it.stats[k] || 0;
    }
    return { tot, weapon };
  }
  // levels: { attack, strength, defence, archery, magic, agility }. m: monster from game data.
  // opts: the boxes on the DPS tab (see IC.views.dps.BOOSTS) plus royal, the number of Royal extermination purchases.
  // Boosts that follow from the profile or the gear (enchantments, upgrades, capes, weapon bonuses) are always applied.
  // A boost lands in one of five places, as in the game's code:
  //   the skill level   (on-assignment Exterminating bonuses; arcane ammunition storage for archery accuracy)
  //   the gear bonus    (pool E: weapon bonuses against weak, listed or quest monsters, Bounty hunter), accuracy and strength alike
  //   the max hit       (pool M: weakness, clan damage buff, cape, enchantment, Monster hunter, potions), all added up, one rounding down
  //   the enemy's defence rating (weakness)
  //   the accuracy roll (cape, enchantment, potions)
  function calc(gear, levels, m, opts) {
    const g = IC.data.game.settings, items = IC.data.game.items, { tot, weapon } = gearTotals(gear);
    const o = Object.assign(auto(), opts || {}), pot = g.potion || {}, potC = g.potionChance || {}, notes = [];
    const L = (k) => levels[k] || 1;
    const style = weapon ? weapon.style : 0, type = kind(style);
    const worn = Object.entries(gear).map(([slot, id]) => ({ slot, it: id >= 0 ? items[id] : null })).filter((x) => x.it && !(x.slot === 'leftHand' && weapon && weapon.twoHanded));
    const has = (id) => worn.some((x) => x.it.id === id);
    const accSkill = { melee: 'attack', archery: 'archery', magic: 'magic' }[type], dmgSkill = { melee: 'strength', archery: 'archery', magic: 'magic' }[type];
    const weak = style > 0 && (m.weak === style || m.weak === 8);
    const quest = !!o.quest && !m.event, ownQuest = !!o.ownQuest && !m.event, assign = !!o.assign && !m.event;
    // Enchantments (Potion of ancient knowledge makes them half as strong again) and skill boosts on worn items (capes).
    const ak = o.ancient ? 1 + (pot.potion_of_ancient_knowledge || 50) / 100 : 1;
    const ench = (k) => Math.round((+o.ench[k] || 0) * ak * 10) / 10;
    const capePct = (k) => T(worn.reduce((a, x) => a + ((x.it.cape || {})[k] || 0), 0));
    const boostFor = (k) => capePct(k) + ench(k) + (assign ? capePct('exterminating') + ench('exterminating') : 0);
    if (ak > 1) notes.push('Potion of ancient knowledge: enchantments ×' + ak);

    // Skill levels. Against your assignment some gear raises the accuracy and damage levels themselves.
    let ext = 0;
    if (assign) {
      if (has(HELMET)) ext += o.moonPower ? 12 : 6;
      if (has(DAGGER)) ext += 5;
      if (m.zone === 'exterminating') ext += Math.min(20, Math.max(0, Math.round(+o.royal || 0)));
      if (ext) notes.push(`On assignment: +${ext}% accuracy and damage levels`);
    }
    const arcane = type === 'archery' && o.arcane ? 5 : 0;
    if (arcane) notes.push('Arcane ammunition storage +5% Archery accuracy level and damage');
    const lvl = (k, extra) => { let v = L(k); if (ext) v = Math.round(v * (1 + ext / 100)); if (extra) v = Math.round(v * (1 + extra / 100)); return v; };

    // Pool E: percentages added together, then applied to the gear's accuracy bonus and strength bonus.
    let E = 0;
    const addE = (label, pct) => { if (pct > 0) { E += pct; notes.push(`${label} +${pct}% gear bonuses`); } };
    if (assign && o.bountyHunter) addE('Bounty hunter', upgradeValue(53, 10));
    const q = (quest ? 1 : 0) + (ownQuest ? 1 : 0);
    for (const { it } of worn) {
      if (q && it.questBoost) addE(`${IC.itemName(it.id)} against a quest monster`, q * it.questBoost);
      if (it.weakBoost && !m.boss && (m.weak === 8 || m.weak === it.style)) addE(`${IC.itemName(it.id)} against a weak enemy`, it.weakBoost);
      if (it.vs && it.vs.ids.includes(m.id)) addE(`${IC.itemName(it.id)} against this enemy`, it.vs.boost);
    }
    let strTot = { melee: tot.str, archery: tot.aStr, magic: tot.mStr }[type];
    if (type === 'archery' && o.bullseye) { strTot = Math.round(strTot * 1.2); notes.push('Bullseye: Archery strength bonus ×1.2'); }
    const accBonus = Math.floor({ melee: tot.acc, archery: tot.aAcc, magic: tot.mAcc }[type] * (1 + E / 100));
    const strBonus = strTot * (1 + E / 100);

    // Pool M: everything here is added into one factor (the game adds them as single-precision numbers) on the max hit.
    let M = 1;
    const addM = (label, pct) => { if (pct > 0) { M = Math.fround(M + Math.fround(pct / 100)); if (label) notes.push(`${label} +${+pct.toFixed(2)}% damage`); } };
    if (weak) addM('', g.weakDmg);
    if (o.clanDmg) addM('Clan quest buff', 10);
    addM(assign && (capePct('exterminating') || ench('exterminating')) ? 'Capes and enchantments (Exterminating included)' : 'Capes and enchantments', boostFor(dmgSkill));
    if (quest && o.monsterHunter && !m.boss) addM('Monster hunter', questBoost());
    let accB = boostFor(accSkill);
    if (accB) notes.push(`Capes and enchantments +${+accB.toFixed(1)}% on the accuracy roll`);
    if (o.purePower && type === 'melee') { const v = pot.potion_of_pure_power || 20; addM('Potion of pure power', v); accB += v; notes.push(`Potion of pure power +${v}% on the accuracy roll`); }
    if (o.greatSight && type === 'archery') { const v = pot.potion_of_great_sight || 10; addM('Potion of great sight', v); accB += v; notes.push(`Potion of great sight +${v}% on the accuracy roll`); }
    if (arcane) addM('', arcane);
    if (o.darkMagic && type === 'magic') { const v = pot.potion_of_dark_magic || 105, c = potC.potion_of_dark_magic || 25; M = Math.fround(M + Math.fround(c / 100) * Math.fround(v / 100)); notes.push(`Potion of dark magic: ${c}% of hits get +${v}% damage (averaged in)`); }

    const max = Math.floor(maxHit(strBonus, lvl(dmgSkill)) * M);
    const min = o.principles ? Math.max(1, Math.ceil(max * upgradeValue(64, 5) / 100)) : 1;
    if (min > 1) notes.push(`Principles of combat: minimum hit ${min}`);

    let enemyDef = aug({ melee: m.s.defB, archery: m.s.aDefB, magic: m.s.mDefB }[type], m.s.def);
    if (weak) enemyDef = Math.max(0, T(enemyDef - enemyDef * g.weakDef / 100));
    const hit = chance(aug(accBonus, lvl(accSkill, arcane)), enemyDef, accB, 0);

    let interval = m.fixedMs || (weapon && weapon.interval) || g.unarmedMs; // event bosses ignore weapon speed
    if (!m.fixedMs) {
      if (o.swiftness) { const v = pot.potion_of_swiftness || 10; interval = T(Math.round(interval * (1 - v / 100) * 10) / 10); notes.push(`Potion of swiftness: attacks ${v}% sooner`); }
      interval = Math.ceil(interval / 10) * 10;
    }
    let respawn = m.event ? 0 : (m.respawn || g.respawnMs) / 1000;
    if (o.getUp && respawn) { respawn *= 0.5; notes.push('Get Up! halves the respawn wait'); }
    if (o.resurrection && respawn) { const v = pot.potion_of_resurrection || 40; respawn *= 1 - v / 100; notes.push(`Potion of resurrection: respawn wait -${v}%`); }
    // Experience bonuses do not change the fight, only the XP rows.
    let xpMult = 1;
    if (o.clanXp && !m.event) { xpMult *= 1.1; notes.push('Strength in numbers +10% combat XP'); }
    if (o.dailyXp) { xpMult *= 1 + (g.dailyXp || 30) / 100; notes.push(`Daily boost +${g.dailyXp || 30}% XP`); }
    const secs = attacksToKill(m.hp, hit, max, min) * interval / 1000 + respawn;
    const kills = 3600 / secs, dmgHr = kills * m.hp;
    // Arrows: one per shot, hit or miss (the wiki's Ammo saver table counts "shots per arrow"; a miss using one is an
    // assumption, the server decides it), less the Ammo saver's chance. Items flagged NeverConsume are never used up.
    const ammo = gear.ammunition >= 0 ? items[gear.ammunition] || null : null;
    const attacksHr = isFinite(secs) && secs > 0 ? (3600 / secs) * (secs - respawn) / (interval / 1000) : 0;
    const usesAmmo = type === 'archery' && !!ammo && ammo.stats.aStr > 0 && !ammo.keep;
    const arrowsHr = usesAmmo ? attacksHr * (1 - o.ammoSave / 100) : 0;

    // The enemy attacking you: same ratings and dice. Your Defence cape and enchantments multiply your defence roll, a
    // clan defence buff raises the rating, and dodge is rolled first. (The in-game panel shows the enemy's hit chance
    // with your dodge already taken off; an earlier version of this page mistook that for a separate 0.8712 factor.)
    const eType = kind(m.style);
    const theirs = { melee: [m.s.accB, m.s.att, m.s.strB, m.s.str], archery: [m.s.aAccB, m.s.arch, m.s.aStrB, m.s.arch], magic: [m.s.mAccB, m.s.mag, m.s.mStrB, m.s.mag] }[eType];
    const defB = capePct('defence') + ench('defence');
    if (defB) notes.push(`Capes and enchantments +${+defB.toFixed(1)}% on your defence roll`);
    let myDef = aug({ melee: tot.def, archery: tot.aDef, magic: tot.mDef }[m.style === 9 ? 'melee' : eType], L('defence'));
    if (o.clanDef) { myDef *= 1.15; notes.push('Clan quest buff +15% defence rating'); }
    const eHit = m.event ? 0 : chance(aug(theirs[0], theirs[1]), myDef, 0, defB), eMax = maxHit(theirs[2], theirs[3]);
    const eAvg = eMax >= 1 ? (eMax + 1) / 2 : 0; // a hit that lands does 1 to its max hit, never 0
    const dodge = L('agility') * 0.0018;
    // Damage you take: the enemy only attacks while it is alive, so the respawn wait is excluded.
    const fightShare = isFinite(secs) ? (secs - respawn) / secs : 1;
    const takenHr = fightShare * 3600 / (m.interval / 1000) * eHit * (1 - dodge) * eAvg;
    return {
      tot, weapon, style, type, weak, quest, assign, notes, min, xpMult, interval, hit, max, secs, respawn, kills: isFinite(kills) ? kills : 0, dps: isFinite(secs) ? m.hp / secs : 0, dmgHr: isFinite(dmgHr) ? dmgHr : 0,
      dodge, takenHr, ammo, attacksHr, arrowsHr, ammoSave: o.ammoSave, gear, levels, opts, chefsHat: has(CHEFS_HAT),
      enemy: { type: eType, hit: eHit, max: eMax, avg: eAvg, dps: eHit * eAvg / (m.interval / 1000) },
    };
  }
  // Monster hunter (upgrade type 15): clan quest monsters take this much more damage. The API shows whether the
  // upgrade is owned but not which monsters the clan's quests currently target, so the player ticks a box.
  function questBoost() { return upgradeValue(15, 20); }
  const hasMonsterHunter = () => IC.upTier('monsterHunter') > 0;
  return { STYLE, kind, aug, chance, rolls, hitP, maxHit, attacksToKill, gearTotals, calc, questBoost, hasMonsterHunter, auto, upgradeValue };
})();

IC.views.dps = {
  label: 'DPS Calculator',
  blurb: 'Hit chance, max hit, DPS and kills per hour against any enemy, with your current gear or any gear you want to try.',
  SLOTS: ['rightHand', 'leftHand', 'head', 'body', 'legs', 'gloves', 'boots', 'cape', 'amulet', 'jewellery', 'bracelet', 'earrings', 'belt', 'ammunition', 'pet'],
  SLOT_LABEL: { rightHand: 'Weapon', leftHand: 'Off-hand', jewellery: 'Ring', ammunition: 'Ammunition' },
  state: { user: null, gear: null, monster: null, topExtOn: false, topArrow: true },
  slotLabel(s) { return this.SLOT_LABEL[s] || IC.pretty(s); },
  worn() { return Object.assign({}, (IC.data.profile && IC.data.profile.equipment) || {}); },
  // The tick boxes in the Boosts card. own: profile upgrade key the box depends on (greyed out without it).
  BOOSTS: [
    { key: 'quest', group: 'Enemy', label: 'Clan quest monster', what: 'Your clan has a kill quest on this enemy. Monster hunter adds 20% damage (never against bosses), and each Otherworldly weapon adds 25% to your gear bonuses.' },
    { key: 'ownQuest', group: 'Enemy', label: 'My own quest target', what: 'One of your own quests targets this enemy: Otherworldly weapons add 25% to your gear bonuses. Counts on top of a clan quest.' },
    { key: 'assign', group: 'Enemy', label: 'My Exterminating assignment', what: "Switches on everything that only works against your assignment: Bounty hunter (+10% gear bonuses), Bloodmoon helmet (+6% levels, +12% with Power of the moon), Exterminator's parrying dagger (+5% levels), the Exterminating cape and enchantments, and Royal extermination." },
    { key: 'purePower', group: 'Potions', label: 'Potion of pure power', what: '+20% melee damage and +20% on the accuracy roll.' },
    { key: 'greatSight', group: 'Potions', label: 'Potion of great sight', what: '+10% Archery damage and +10% on the accuracy roll.' },
    { key: 'darkMagic', group: 'Potions', label: 'Potion of dark magic', what: 'A quarter of Magic hits get +105% damage. Shown as the average.' },
    { key: 'swiftness', group: 'Potions', label: 'Potion of swiftness', what: 'Attacks come 10% sooner. Does not work in clan events or clan boss fights.' },
    { key: 'resurrection', group: 'Potions', label: 'Potion of resurrection', what: 'Enemies respawn 40% sooner.' },
    { key: 'ancient', group: 'Potions', label: 'Potion of ancient knowledge', what: 'Jewellery enchantments are half as strong again.' },
    { key: 'getUp', group: 'Clan', label: 'Get Up! clan upgrade', what: 'Enemy respawn wait halved. The game does not publish which upgrades a clan owns.' },
    { key: 'bullseye', group: 'Clan', label: 'Bullseye clan upgrade', what: 'Your whole Archery strength bonus (bow, arrows and the rest) counts 20% higher.' },
    { key: 'clanXp', group: 'Clan', label: 'Strength in numbers clan upgrade', what: '+10% combat experience, per the wiki (the game client holds no rule for it). Does not apply in clan combat events.' },
    { key: 'clanDmg', group: 'Clan', label: 'Clan quest damage buff', what: 'The temporary +10% damage buff from a completed clan quest, for the style you are using.' },
    { key: 'clanDef', group: 'Clan', label: 'Clan quest defence buff', what: 'The temporary "All defences +15%" buff from a completed clan quest.' },
    { key: 'arcane', group: 'Storage', label: 'Arcane ammunition storage', what: 'Ammunition storage at its arcane tier: +5% Archery accuracy level and +5% Archery damage.' },
    { key: 'dailyXp', group: 'Experience', label: 'Daily experience boost', what: 'The +30% experience boost from the daily reward, while it is running.' },
  ],
  owns(b) { return !b.own || IC.upTier(b.own) > 0; },
  // The quest box also drives otherworldly weapons, so it stays usable when one is equipped.
  usable(b, weapon) { return this.owns(b) || (b.key === 'quest' && !!weapon && weapon.questBoost > 0); },
  opts() {
    const saved = IC.store.get('dpsBoosts', {}), o = {}, items = IC.data.game.items, g = this.state.gear || {};
    const weapon = g.rightHand >= 0 ? items[g.rightHand] : null;
    for (const b of this.BOOSTS) o[b.key] = !!saved[b.key] && this.usable(b, weapon);
    o.royal = Math.min(20, Math.max(0, Math.round(+saved.royal || 0))); // Royal extermination purchases (clan upgrade)
    return o;
  },
  boostsHtml(r) {
    const saved = IC.store.get('dpsBoosts', {}), name = IC.data.profile.username;
    const groups = [...new Set(this.BOOSTS.map((b) => b.group))];
    const box = (b) => {
      const ok = this.usable(b, r.weapon);
      return `<label style="display:block;margin:4px 0;${ok ? '' : 'opacity:.55;cursor:not-allowed'}" title="${esc(b.what)}"><input type="checkbox" data-boost="${b.key}" ${saved[b.key] && ok ? 'checked' : ''} ${ok ? '' : 'disabled'}> ${esc(b.label)} <span class="muted small">${esc(b.what)}${ok ? '' : ` ${esc(name)} does not own ${esc(b.buy)} yet (change under Settings if that is wrong).`}</span></label>`;
    };
    return `<div class="card"><h3>Boosts</h3>
      ${groups.map((gr) => `<h4 style="margin:8px 0 2px">${gr}</h4>${this.BOOSTS.filter((b) => b.group === gr).map(box).join('')}${gr === 'Clan' ? `<label style="display:block;margin:4px 0" title="Clan upgrade, up to 20 purchases. Each adds 1% to your accuracy and damage levels against an Exterminating enemy that is your assignment.">Royal extermination purchases <input type="number" data-boostnum="royal" min="0" max="20" value="${+saved.royal || 0}" style="width:64px"> <span class="muted small">+1% accuracy and damage levels each, against your assignment in the Exterminating zone.</span></label>` : ''}`).join('')}
      <p class="muted small"><b>Applied now:</b> ${[...(r.weak ? ['Enemy weakness'] : []), ...r.notes].map(esc).join(' · ') || 'nothing beyond gear and levels'}.</p>
      <p class="muted small">Enchanted jewellery, mastery capes, Principles of combat and weapons with a bonus against certain enemies are picked up automatically from ${esc(name)}'s profile and the gear chosen here. Enchantment boosts come from the jewellery ${esc(name)} is actually wearing and do not change when you swap jewellery on this page. How boosts combine follows the game's own combat code: some raise your levels, some your gear bonuses, some are added together on the max hit, and accuracy boosts multiply your accuracy roll.</p></div>`;
  },
  monster() { const ms = IC.data.game.monsters; return ms.find((m) => m.key === this.state.monster) || ms[0]; },
  // Gear the calculators should use: whatever is set up on this tab for the loaded character, else what is worn.
  gearFor() { if (!IC.data.profile) return this.worn(); this.sync(); return this.state.gear; },
  // Keeps the gear on this tab in step with the game: a new character starts from what is worn, and when the worn gear
  // changes (seen after Refresh) every slot that was not changed by hand here takes the newly worn item.
  sync() {
    const st = this.state, p = IC.data.profile, worn = this.worn(), id = (v) => (v == null ? -1 : v);
    if (!st.gear || st.user !== p.username) { st.gear = Object.assign({}, worn); st.user = p.username; st.base = worn; return; }
    if (st.base) for (const s of Object.keys(Object.assign({}, worn, st.base))) if (id(worn[s]) !== id(st.base[s]) && id(st.gear[s]) === id(st.base[s])) st.gear[s] = worn[s];
    st.base = worn;
  },
  // The gear table with its totals. bindGear makes the item names and Reset buttons work; after() redraws the page.
  gearHtml(r) {
    const st = this.state, items = IC.data.game.items, worn = this.worn(), C = IC.combat;
    const twoH = r.weapon && r.weapon.twoHanded;
    const slots = this.SLOTS.filter((s) => s in st.gear || s in worn).concat(Object.keys(st.gear).filter((s) => !this.SLOTS.includes(s)));
    return `<div class="tablewrap"><table><tbody>${slots.map((slot) => {
      const id = st.gear[slot], it = id >= 0 ? items[id] : null, changed = (worn[slot] == null ? -1 : worn[slot]) !== (id == null ? -1 : id);
      const off = slot === 'leftHand' && twoH;
      return `<tr><td class="muted">${esc(this.slotLabel(slot))}</td>
        <td><button class="link" data-slot="${slot}" title="Choose a different item">${it ? esc(IC.itemName(id)) : '<span class="muted">empty</span>'}</button>${changed ? '<span class="tag warn">changed</span>' : ''}${off && it ? '<span class="tag">unused: two-handed weapon</span>' : ''}
          ${it ? `<div class="muted small">${esc(this.bonusText(it, r.type))}${it.interval && slot === 'rightHand' ? ` · ${fmt.dec(it.interval / 1000, 2)}s ${C.STYLE[it.style] || ''}` : ''}</div>` : ''}</td>
        <td class="num"><button class="ghost small" data-reset="${slot}" title="Set this slot back to what you are wearing" ${changed ? '' : 'disabled'}>Reset</button></td></tr>`;
    }).join('')}</tbody></table></div>
      <div class="dps-bonus"><div><b>Melee</b> Strength: ${r.tot.str} | Accuracy: ${r.tot.acc} | Defence: ${r.tot.def}</div>
      <div><b>Archery</b> Strength: ${r.tot.aStr} | Accuracy: ${r.tot.aAcc} | Defence: ${r.tot.aDef}</div>
      <div><b>Magic</b> Strength: ${r.tot.mStr} | Accuracy: ${r.tot.mAcc} | Defence: ${r.tot.mDef}</div></div>`;
  },
  bindGear(box, after) {
    box.onclick = (e) => {
      const pick = e.target.closest('[data-slot]'), re = e.target.closest('[data-reset]');
      if (re) this.reset(re.dataset.reset, after); else if (pick) this.picker(pick.dataset.slot, after);
    };
  },
  gearChanged() { const g = this.gearFor(), w = this.worn(); return Object.keys(Object.assign({}, g, w)).some((k) => (g[k] == null ? -1 : g[k]) !== (w[k] == null ? -1 : w[k])); },
  loot(m, r) {
    const loot = IC.combatLoot(m), shop = IC.lootValue(loot, 'shop').total, market = IC.lootValue(loot).total, key = m.keyId != null ? IC.useCost(m.keyId) || 0 : 0;
    const perHr = m.lootEvery ? r.dmgHr / m.lootEvery : r.kills; // event bosses roll loot per 500 damage, not per kill
    return { shop, market, key, shopHr: shop * perHr, marketHr: (market - key) * perHr };
  },
  // Arrows that can be shot, weakest first.
  arrowList() { const N = IC.data.names; return IC.data.game.items.filter((i) => i && !i.dead && i.stats.aStr > 0 && (N.get(i.id) || {}).equipmentSlot === 'ammunition').sort((a, b) => a.stats.aStr - b.stats.aStr); },
  // What the arrows shot in an hour cost to buy, for a result from IC.combat.calc.
  arrowCost(r) {
    const price = r.ammo && r.arrowsHr > 0 && !r.ammo.noTrade ? IC.useCost(r.ammo.id) : null;
    return { price, perHr: r.arrowsHr, costHr: r.arrowsHr * (price || 0) };
  },
  // The same fight with each arrow in turn: what the extra damage earns against what the arrows cost.
  arrowRows(r, m) {
    const cur = r.gear.ammunition == null ? -1 : r.gear.ammunition;
    return this.arrowList().map((a) => {
      const c = a.id === cur ? r : IC.combat.calc(Object.assign({}, r.gear, { ammunition: a.id }), r.levels, m, r.opts);
      const k = this.arrowCost(c), loot = this.loot(m, c).marketHr;
      return { a, c, k, loot, net: loot - k.costHr, cur: a.id === cur };
    });
  },
  arrowHtml(r, m) {
    if (r.type !== 'archery') return '';
    const rows = this.arrowRows(r, m), base = this.loot(m, r).marketHr - this.arrowCost(r).costHr;
    const best = rows.reduce((b, x) => (!b || x.net > b.net ? x : b), null);
    const diff = (v, d) => `<span class="small ${v > 1e-9 ? 'good' : v < -1e-9 ? 'bad' : 'muted'}">${v >= 0 ? '+' : ''}${d ? fmt.dec(v, d) : fmt.int(v)}</span>`;
    return `<div class="card"><h3>Arrows against ${esc(IC.pretty(m.key))}</h3>
      <div class="tablewrap"><table><thead><tr><th>Arrow</th><th class="num" title="Archery strength bonus">Str</th><th class="num" title="Cheapest current offer">Price</th><th class="num">DPS</th><th class="num">Arrows/hr</th><th class="num">Arrow cost/hr</th><th class="num" title="Market loot per hour before arrows">Loot/hr</th><th class="num" title="Market loot per hour less the arrows shot, and the change from the arrow you have on">Gold/hr after arrows</th></tr></thead><tbody>
      ${rows.map((x) => `<tr><td><button class="link" data-arrow="${x.a.id}" title="Put this arrow on">${esc(IC.itemName(x.a.id))}</button>${x.cur ? '<span class="tag good">selected</span>' : ''}${x === best ? '<span class="tag good">most gold</span>' : ''}${x.a.keep ? '<span class="tag">never used up</span>' : ''}${x.a.req && (IC.levels[x.a.req.skill] || 1) < x.a.req.level ? `<span class="tag warn">${esc(IC.skillName(x.a.req.skill))} ${x.a.req.level}</span>` : ''}</td>
        <td class="num">${x.a.stats.aStr}</td><td class="num">${x.a.keep ? '<span class="muted">–</span>' : x.k.price == null ? '<span class="muted">no price</span>' : fmt.int(x.k.price)}</td>
        <td class="num">${fmt.dec(x.c.dps, 2)} ${x.cur ? '' : diff(x.c.dps - r.dps, 2)}</td><td class="num">${fmt.int(x.k.perHr)}</td><td class="num">${fmt.int(x.k.costHr)}</td><td class="num">${fmt.int(x.loot)}</td>
        <td class="num"><b class="${x.net >= 0 ? '' : 'bad'}">${fmt.int(x.net)}</b> ${x.cur ? '' : diff(x.net - base)}</td></tr>`).join('') || '<tr><td colspan="8" class="muted">The game data lists no arrows.</td></tr>'}
      </tbody></table></div>
      <p class="muted small">Each row is this fight with that arrow and the rest of your gear unchanged. A better arrow raises your max hit, so you kill faster and earn more loot, but each shot costs more. One arrow is used per shot, hit or miss${r.ammoSave ? `, and your Ammo saver keeps ${r.ammoSave}% of them` : '; the Ammo saver upgrade (Local market) would save a share of them'}. Your Ammo saver tier is read from the game and can be changed under <button class="link" data-goto="settings">Settings</button>. Arrows are priced at the cheapest current offer. Food is not counted here. Click an arrow to put it on.</p></div>`;
  },
  // The two result cards ("Your stats" and the enemy), shared with the monster dialog on the Combat tab.
  statsHtml(r, m, lootLink) {
    const C = IC.combat, L = IC.levels, lv = this.loot(m, r);
    const row = (label, value, title) => `<tr title="${esc(title || '')}"><td class="muted">${label}</td><td class="num"><b>${value}</b></td></tr>`;
    let arrows = '';
    if (r.type === 'archery') {
      const k = this.arrowCost(r), isArrow = r.ammo && r.ammo.stats.aStr > 0, after = lv.marketHr - k.costHr;
      const best = this.arrowRows(r, m).reduce((b, x) => (!b || x.net > b.net ? x : b), null);
      arrows = row('Arrows used per hour', !isArrow ? '<span class="warn">no arrows on</span>' : r.ammo.keep ? '0 <span class="muted small">never used up</span>' : fmt.int(k.perHr), `${fmt.int(r.attacksHr)} shots per hour, one arrow each${r.ammoSave ? `, less the ${r.ammoSave}% your Ammo saver keeps` : ''}`)
        + row('Arrow cost per hour', isArrow && !r.ammo.keep && k.price == null ? 'no price' : fmt.int(k.costHr), k.price == null ? '' : `${IC.itemName(r.ammo.id)} at ${fmt.int(k.price)} gold each, ${IC.costWord()}`)
        + row((IC.ironman() ? 'Shop' : 'Market') + ' loot per hour after arrows', `<span class="${after >= 0 ? 'good' : 'bad'}">${fmt.int(after)}</span>`, (IC.ironman() ? 'Loot per hour at game shop prices' : 'Loot per hour, player market') + ', less the arrow cost per hour')
        + (best ? row('Best arrow for gold here', `${esc(IC.itemName(best.a.id))} ${best.cur ? '<span class="tag good">selected</span>' : `<span class="small good">+${fmt.int(best.net - after)}/hr</span>`}`, 'The arrow that leaves the most gold per hour after paying for the arrows. The Arrows card below compares them all.') : '');
    }
    const why = (label) => (lootLink && !m.event ? `<button class="link" data-lootinfo title="Show how this is worked out">${label}</button>` : label);
    return `<div class="cols">
      <div class="card"><h3>Your stats</h3><table><tbody>
        ${row('Hit chance', fmt.pct(r.hit, 2))}
        ${row('Dodge chance', fmt.pct(r.dodge, 2), '0.18% per Agility level, rolled before the enemy hit roll')}
        ${row('Max hit', fmt.int(r.max) + (r.weak ? '<span class="tag good">weakness</span>' : '') + (r.notes.length ? '<span class="tag good">boosted</span>' : ''))}
        ${row('DPS', fmt.dec(r.dps, 2), 'Damage per second including the respawn wait and damage wasted on the killing blow')}
        ${row('Estimated kills per hour', fmt.int(Math.floor(r.kills)), `${fmt.dec(r.secs, 1)} seconds per kill including respawn`)}
        ${row('Average kill time', isFinite(r.secs) ? `${fmt.dec(r.secs - r.respawn, 1)}s` : '–', `Fighting time only. With the ${fmt.dec(r.respawn, 2)}s respawn wait it is ${fmt.dec(r.secs, 1)}s per kill. This is the number the Combat tab's "My average kill time" box expects.`)}
        ${r.type === 'melee' ? row('Mixed exp per hour', fmt.int(r.dmgHr * r.xpMult * 4 / 3), 'Per skill on the Mixed style, as the game shows it. Total combat XP is 4 per damage, plus 1 per damage to Health. Accurate, Aggressive and Defensive put all 4 into one skill.')
    : row(`${IC.pretty(r.type)} exp per hour, Accurate style`, fmt.int(r.dmgHr * r.xpMult * 4), `4 per damage to ${IC.pretty(r.type)} on the Accurate style. Any other style gives ${IC.pretty(r.type)} only 2 per damage (${fmt.int(r.dmgHr * r.xpMult * 2)} per hour).`)}
        ${row('Total combat exp per hour', fmt.int(r.dmgHr * r.xpMult * 4))}
        ${row('Health exp per hour', fmt.int(r.dmgHr * r.xpMult))}
        ${row(why('Loot per hour, base sell value'), fmt.int(lv.shopHr))}
        ${row(why('Loot per hour, player market'), fmt.int(lv.marketHr), lv.key ? `After ${fmt.short(lv.key)} per kill for the key` : '')}
        ${arrows}
      </tbody></table>
      <p class="muted small">${esc(IC.pretty(r.type))} attack${r.weapon ? ` with ${esc(IC.itemName(r.weapon.id))}` : ', unarmed'} every ${fmt.dec(r.interval / 1000, 2)}s${r.style ? ` (${C.STYLE[r.style]})` : ''}. Levels used: Attack ${L.attack}, Strength ${L.strength}, Defence ${L.defence}, Archery ${L.archery}, Magic ${L.magic}, Agility ${L.agility}.${lootLink ? ' Click a loot line to see how it is worked out.' : ''}</p></div>
      <div class="card"><h3>${esc(IC.pretty(m.key))} <span class="muted small">Lvl ${m.lvl} · ${fmt.int(m.hp)} HP</span></h3><table><tbody>
        ${row('Hit chance', fmt.pct(r.enemy.hit, 2), 'Before your dodge chance')}
        ${row('Hit chance after your dodge', fmt.pct(r.enemy.hit * (1 - r.dodge), 2), 'The chance an attack actually damages you. This is the figure the in-game panel shows as the enemy hit chance.')}
        ${row('Max hit', fmt.int(r.enemy.max), 'A hit that lands does 1 to this much')}
        ${row('DPS', fmt.dec(r.enemy.dps * (1 - r.dodge), 4), 'Average damage per second while it is alive, after your dodge chance')}
        ${row('Weakness', C.STYLE[m.weak] || 'None')}
        ${row('Attack style', esc(IC.pretty(r.enemy.type)))}
        ${row('Attack / Strength / Defence', `${m.s.att} / ${m.s.str} / ${m.s.def}`)}
        ${row('Archery / Magic', `${m.s.arch} / ${m.s.mag}`)}
      </tbody></table></div></div>`;
  },
  // Top 10 enemies by XP and by gold per hour for the gear currently set on this tab.
  bestHtml() {
    const st = this.state, foods = this.foods();
    const food = foods.find((f) => f.id === IC.store.get('dpsFood', null)) || foods[Math.floor(foods.length / 2)];
    const foodPrice = food && !food.noTrade ? IC.useCost(food.id) : null;
    const maxLvl = +st.topMax || Infinity, ext = (IC.levels && IC.levels.exterminating) || 1;
    const items = IC.data.game.items, bow = ((st.gear.rightHand >= 0 && items[st.gear.rightHand]) || {}).style === 5, withArrows = bow && st.topArrow;
    const curArrow = st.gear.ammunition == null ? -1 : st.gear.ammunition, arrowOpts = this.arrowList();
    let hidden = 0;
    const rows = [];
    for (const m of IC.data.game.monsters) {
      if (m.lvl > maxLvl || m.event) continue;
      const inv = m.zone === 'invocation', boss = !inv && (m.boss || m.keyId != null);
      const exterm = m.zone === 'exterminating', locked = exterm && m.req > ext;
      if ((boss && !st.topBoss) || (inv && !st.topInv) || (exterm && !st.topExtOn) || (locked && !st.topExt)) { hidden++; continue; }
      const r = IC.combat.calc(st.gear, IC.levels, m, this.opts());
      if (!(r.kills > 0)) continue;
      const foodCost = food && foodPrice != null ? (r.takenHr / this.heal(food, r)) * foodPrice : 0;
      const arrowCost = withArrows ? this.arrowCost(r).costHr : 0;
      rows.push({ m, r, xp: r.dmgHr * r.xpMult * 5, gold: this.loot(m, r).marketHr - foodCost - arrowCost, arrowsHr: r.arrowsHr, foodHr: food ? r.takenHr / this.heal(food, r) : null, locked });
    }
    const list = (key, label, value) => {
      const top = rows.slice().sort((a, b) => b[key] - a[key]).slice(0, 10);
      return `<div><h4 style="margin:0 0 6px">${label}</h4><div class="tablewrap"><table><thead><tr><th>#</th><th>Enemy</th><th class="num">Lvl</th><th class="num">${value}</th><th class="num">Kills/hr</th><th class="num" title="Pieces of the selected food eaten per hour">Food/hr</th>${withArrows ? '<th class="num" title="Arrows used up per hour">Arrows/hr</th>' : ''}</tr></thead><tbody>
        ${top.map((x, i) => `<tr><td class="muted">${i + 1}</td><td><button class="link" data-goto-mon="${esc(x.m.key)}" title="Load this enemy above">${esc(IC.pretty(x.m.key))}</button>${x.m.key === this.monster().key ? '<span class="tag good">selected</span>' : ''}${x.locked ? `<span class="tag warn">Exterminating ${x.m.req}</span>` : ''}</td><td class="num">${x.m.lvl}</td><td class="num"><b>${fmt.int(x[key])}</b></td><td class="num">${fmt.int(Math.floor(x.r.kills))}</td><td class="num">${x.foodHr == null ? '–' : fmt.dec(x.foodHr, x.foodHr < 10 ? 1 : 0)}</td>${withArrows ? `<td class="num">${fmt.int(x.arrowsHr)}</td>` : ''}</tr>`).join('') || '<tr><td colspan="7" class="muted">No enemies match.</td></tr>'}
      </tbody></table></div></div>`;
    };
    return `<div class="card"><h3>Best enemies with this gear</h3>
      <div class="controls"><label title="Hide enemies above this level">Max level <input type="number" id="dTopMax" min="1" placeholder="any" value="${esc(st.topMax || '')}"></label>
        <span class="muted">Include:</span>
        <label><input type="checkbox" data-top="topBoss" ${st.topBoss ? 'checked' : ''}> Bosses</label>
        <label><input type="checkbox" data-top="topInv" ${st.topInv ? 'checked' : ''}> Invocation enemies</label>
        <label><input type="checkbox" data-top="topExtOn" ${st.topExtOn ? 'checked' : ''}> Exterminating enemies</label>
        <label${st.topExtOn ? '' : ' class="muted"'}><input type="checkbox" data-top="topExt" ${st.topExt ? 'checked' : ''} ${st.topExtOn ? '' : 'disabled'}> Exterminating enemies I have not unlocked</label>
        <label${bow ? '' : ' class="muted"'} title="${bow ? 'Take the arrows you shoot off the gold per hour' : 'Only applies with a bow or crossbow as your weapon'}"><input type="checkbox" data-top="topArrow" ${withArrows ? 'checked' : ''} ${bow ? '' : 'disabled'}> Arrow costs</label>
        ${withArrows ? `<label title="Changes the Ammunition slot in the gear on the left">Arrow <select id="dTopArrow">${arrowOpts.some((a) => a.id === curArrow) ? '' : `<option value="${curArrow}" selected>${curArrow >= 0 && items[curArrow] ? esc(IC.itemName(curArrow)) : 'None'}</option>`}${arrowOpts.map((a) => { const pr = a.keep || a.noTrade ? null : IC.useCost(a.id); return `<option value="${a.id}" ${a.id === curArrow ? 'selected' : ''}>${esc(IC.itemName(a.id))} (+${a.stats.aStr} strength${a.keep ? ', never used up' : pr == null ? '' : `, ${fmt.int(pr)} each`})</option>`; }).join('')}</select></label>` : ''}</div>
      <div class="cols">${list('xp', 'Top 10 by XP per hour', 'XP/hr')}${list('gold', 'Top 10 by gold per hour', 'Gold/hr')}</div>
      <p class="muted small">Recalculated whenever you change a piece of gear. XP is total combat plus Health XP (5 per damage). Gold is market loot at the sell price chosen above${food && foodPrice != null ? `, less the cost of ${esc(IC.itemName(food.id))} eaten` : ''}${withArrows ? ', less the arrows shot (one per shot, hit or miss, after your Ammo saver)' : ''}. Click an enemy to load it above.${hidden ? ` ${hidden} enemies are hidden by the unticked boxes above.` : ''} It does not check whether you can survive the fight: watch the Food/hr column and the enemy's max hit.</p></div>`;
  },
  foods() { return IC.data.game.items.filter((i) => i && i.heal > 0 && !i.dead).sort((a, b) => a.heal - b.heal); },
  // Health one piece restores in a fight: the Chef's hat adds 20%, rounded (game code).
  heal(food, r) { return r && r.chefsHat ? Math.round(food.heal * 1.2) : food.heal; },
  foodHtml(r, m) {
    const foods = this.foods(); if (!foods.length) return '';
    const saved = IC.store.get('dpsFood', null), food = foods.find((f) => f.id === saved) || foods[Math.floor(foods.length / 2)];
    const heal = this.heal(food, r), perHr = r.takenHr / heal, price = food.noTrade ? null : IC.useCost(food.id), lv = this.loot(m, r);
    const row = (label, value, title) => `<tr title="${esc(title || '')}"><td class="muted">${label}</td><td class="num"><b>${value}</b></td></tr>`;
    // Tip: the food that leaves the most gold per hour. Food cost here is damage taken × gold per health point, so that is
    // the cheapest gold per health. A cheap first offer is often tiny, so a food only counts if the amount on offer at
    // that price covers a day of this fight; when none does, the plain cheapest is named with how long it would last.
    const perHp = (f) => { const pr = f.noTrade ? null : IC.useCost(f.id); return pr == null ? null : pr / f.heal; };
    const lasts = (f) => { const p = IC.data.prices.get(f.id) || {}; return r.takenHr > 0 && p.lowestSellPrice > 0 && p.lowestSellPrice === IC.buyCost(f.id) ? (p.lowestPriceVolume || 0) * f.heal / r.takenHr : Infinity; };
    const priced = foods.filter((f) => perHp(f) != null).sort((a, b) => perHp(a) - perHp(b));
    const tipFood = priced.find((f) => lasts(f) >= 24) || priced[0];
    let tip = '';
    if (tipFood) {
      const hrs = lasts(tipFood), short = hrs < 24 ? ` Only ${fmt.int((IC.data.prices.get(tipFood.id) || {}).lowestPriceVolume || 0)} are on offer at that price, about ${IC.fmt.hours(hrs)} of this fight.` : '';
      const how = `The food that costs the least gold per health point, priced at ${IC.costWord()}, among foods with at least a day of this fight on offer at that price.${short}`;
      const mine = perHp(food), gain = mine == null ? null : r.takenHr * (mine - perHp(tipFood));
      const foodHrs = lasts(food);
      tip = tipFood.id !== food.id && mine != null && mine <= perHp(tipFood)
        ? `<span class="muted small" title="${esc(how)}">Tip: this is the cheapest healing right now (${fmt.dec(mine, 1)} gold per health), but only ${fmt.int((IC.data.prices.get(food.id) || {}).lowestPriceVolume || 0)} are on offer at that price, about ${IC.fmt.hours(foodHrs)} of this fight. After that <button class="link" data-food="${tipFood.id}" title="Switch to this food">${esc(IC.itemName(tipFood.id))}</button> is next at ${fmt.dec(perHp(tipFood), 1)}.</span>`
        : tipFood.id === food.id
        ?`<span class="muted small" title="${esc(how)}">Tip: this is the cheapest healing on the market right now (${fmt.dec(mine, 1)} gold per health), so it keeps the most gold per hour.</span>`
        : `<span class="small" title="${esc(how)}">Tip: <button class="link" data-food="${tipFood.id}" title="Switch to this food">${esc(IC.itemName(tipFood.id))}</button> is the cheapest healing right now at ${fmt.dec(perHp(tipFood), 1)} gold per health${mine == null ? '' : `, against ${fmt.dec(mine, 1)} for ${esc(IC.itemName(food.id))}`}${gain > 0.5 ? `: <span class="good">+${fmt.int(gain)} gold/hr</span> after food` : ''}.${short ? ' <span class="warn">Small supply.</span>' : ''}</span>`;
    }
    return `<div class="card"><h3>Food</h3>
      <div class="controls"><label>Food <select id="dFood">${foods.map((f) => `<option value="${f.id}" ${f.id === food.id ? 'selected' : ''}>${esc(IC.itemName(f.id))} (heals ${fmt.int(f.heal)})</option>`).join('')}</select></label>${tip}</div>
      <table><tbody>
        ${row('Damage taken per hour', fmt.dec(r.takenHr, 1), 'Enemy hit chance × chance you fail to dodge × average hit (1 to its max) × its attacks per hour while it is alive')}
        ${row(`${esc(IC.itemName(food.id))} eaten per hour`, fmt.dec(perHr, perHr < 10 ? 2 : 1), `Damage taken ÷ ${fmt.int(heal)} health per piece${r.chefsHat ? ' (Chef hat: +20%)' : ''}`)}
        ${row('One piece lasts', perHr > 0 ? IC.fmt.hours(1 / perHr) : '–')}
        ${row('Food cost per hour', price == null ? 'no price' : fmt.int(perHr * price), price == null ? '' : `${fmt.int(price)} gold each, ${IC.costWord()}`)}
        ${price == null ? '' : row((IC.ironman() ? 'Shop' : 'Market') + ' loot per hour after food', `<span class="${lv.marketHr - perHr * price >= 0 ? 'good' : 'bad'}">${fmt.int(lv.marketHr - perHr * price)}</span>`)}
      </tbody></table>
      <p class="muted small">Long-run average. It assumes every point of healing is used; eating at high health wastes some, so real use is a little higher. A hit that lands does 1 to the enemy's max hit, each equally likely.</p></div>`;
  },
  render(el) {
    const p = IC.data.profile, st = this.state;
    if (!p) { el.innerHTML = `<h2>DPS calculator</h2>${IC.ui.needUser()}`; return; }
    this.sync();
    if (!st.monster) st.monster = IC.store.get('dpsMonster', '') || IC.data.game.monsters[0].key;
    const zones = [...new Set(IC.data.game.monsters.map((m) => m.zone))];
    el.innerHTML = `<h2>DPS calculator</h2>
      ${IC.ui.ironNote('food, arrows and keys you use up are costed at what the game shop would have paid you for them (or the gold shop price, where it sells them), and loot is valued at game shop prices.')}
      <p class="muted">Starts from the gear ${esc(p.username)} is wearing right now. Click any piece to try a different one; the numbers update straight away.</p>
      <div class="dps-layout">
        <div class="card"><div class="dps-head"><b>Gear</b><button id="dReset" title="Re-load what you are actually wearing from the game">Reset all to worn gear</button></div><div id="dGear"></div></div>
        <div>
          <div class="controls"><label>Enemy <select id="dMon">${zones.map((z) => `<optgroup label="${esc(IC.pretty(z || 'Other'))}">${IC.data.game.monsters.filter((m) => m.zone === z).sort((a, b) => a.lvl - b.lvl).map((m) => `<option value="${esc(m.key)}">${esc(IC.pretty(m.key))} (Lvl ${m.lvl})</option>`).join('')}</optgroup>`).join('')}</select></label>${IC.ui.sellModeSelect()}</div>
          <div id="dOut"></div>
        </div>
      </div>
      <p class="muted small">Formulas and the way boosts combine follow the game's own combat code; the melee numbers were also matched against the in-game DPS panel. Boosts are set in the Boosts card. Not included: lifesteal (Health cape, Wand of lifesteal), clan boss and raid rules, and Kronos's random weakness. Loot per hour is a long-run average and ignores food and deaths; a death ends the fight. The in-game panel's own loot per hour reads higher than this because it never counts a kill that drops nothing.</p>`;
    el.querySelector('#dMon').value = this.monster().key;
    el.querySelector('#dMon').onchange = (e) => { st.monster = e.target.value; IC.store.set('dpsMonster', st.monster); this.draw(el); };
    const redraw = () => { if (IC.currentView === 'dps') this.draw(el); };
    el.querySelector('#dReset').onclick = () => this.reset(null, redraw);
    this.bindGear(el.querySelector('#dGear'), redraw);
    IC.ui.bindSellMode(el, () => this.draw(el));
    this.draw(el);
  },
  // Re-fetch the profile, then restore one slot (or everything) to what is actually equipped.
  async reset(slot, after) {
    const st = this.state, name = IC.data.profile.username;
    try { await IC.loadProfile(name, true); } catch (e) { /* keep the copy we have */ }
    if (!IC.data.profile) return;
    this.sync();
    const worn = this.worn();
    if (slot) st.gear[slot] = worn[slot]; else st.gear = worn;
    after();
  },
  bonusText(it, type) {
    const s = it.stats, parts = [];
    const add = (label, v) => { if (v) parts.push(`${label} ${v > 0 ? '+' : ''}${v}`); };
    if (type === 'archery') { add('Str', s.aStr); add('Acc', s.aAcc); } else if (type === 'magic') { add('Str', s.mStr); add('Acc', s.mAcc); } else { add('Str', s.str); add('Acc', s.acc); }
    add('Def', s.def); add('Arch def', s.aDef); add('Mag def', s.mDef);
    return parts.join(' · ');
  },
  draw(el) {
    const st = this.state, m = this.monster();
    const r = IC.combat.calc(st.gear, IC.levels, m, this.opts());
    el.querySelector('#dGear').innerHTML = this.gearHtml(r);

    const out = el.querySelector('#dOut');
    out.innerHTML = this.statsHtml(r, m, true) + this.arrowHtml(r, m) + this.boostsHtml(r) + this.foodHtml(r, m) + this.bestHtml();
    out.onclick = (e) => {
      const go = e.target.closest('[data-goto-mon]'), arrow = e.target.closest('[data-arrow]');
      if (arrow) { st.gear.ammunition = +arrow.dataset.arrow; this.draw(el); return; }
      const eat = e.target.closest('[data-food]');
      if (eat) { IC.store.set('dpsFood', +eat.dataset.food); this.draw(el); return; }
      if (go) { st.monster = go.dataset.gotoMon; IC.store.set('dpsMonster', st.monster); el.querySelector('#dMon').value = st.monster; this.draw(el); el.querySelector('#dMon').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
      else if (e.target.closest('[data-lootinfo]')) IC.views.combat.lootDialog(m.key);
    };
    const tMax = out.querySelector('#dTopMax');
    if (tMax) tMax.onchange = () => { st.topMax = tMax.value; this.draw(el); };
    out.querySelectorAll('[data-top]').forEach((b) => { b.onchange = () => { st[b.dataset.top] = b.checked; this.draw(el); }; });
    out.querySelectorAll('[data-boost]').forEach((c) => { c.onchange = () => { const b = IC.store.get('dpsBoosts', {}); b[c.dataset.boost] = c.checked; IC.store.set('dpsBoosts', b); this.draw(el); }; });
    out.querySelectorAll('[data-boostnum]').forEach((c) => { c.onchange = () => { const b = IC.store.get('dpsBoosts', {}); b[c.dataset.boostnum] = Math.min(20, Math.max(0, Math.round(+c.value || 0))); IC.store.set('dpsBoosts', b); this.draw(el); }; });
    const topArrow = out.querySelector('#dTopArrow');
    if (topArrow) topArrow.onchange = () => { st.gear.ammunition = +topArrow.value; this.draw(el); };
    const food = out.querySelector('#dFood');
    if (food) food.onchange = () => { IC.store.set('dpsFood', +food.value); this.draw(el); };
  },
  // Dialog listing every item for a slot, ranked by the DPS it would give against the selected enemy.
  picker(slot, after) {
    const st = this.state, items = IC.data.game.items, m = this.monster(), cur = st.gear[slot];
    const base = IC.combat.calc(st.gear, IC.levels, m, this.opts());
    const rows = [{ id: -1, it: null }];
    for (const it of items) {
      if (!it || it.dead) continue;
      const meta = IC.data.names.get(it.id);
      if (meta && meta.equipmentSlot === slot) rows.push({ id: it.id, it });
    }
    for (const r of rows) {
      const c = IC.combat.calc(Object.assign({}, st.gear, { [slot]: r.id }), IC.levels, m, this.opts());
      r.dps = c.dps; r.eHit = c.enemy.hit; r.type = c.type;
      r.unmet = !!(r.it && r.it.req && r.it.req.skill && (IC.levels[r.it.req.skill] || 1) < r.it.req.level);
      r.price = r.it && !r.it.noTrade ? IC.buyCost(r.id) : null;
    }
    const body = IC.ui.dialog(`<div class="dlg-head"><div><h2>${esc(this.slotLabel(slot))}</h2><div class="muted small">DPS shown is against ${esc(IC.pretty(m.key))} with the rest of your selected gear.</div></div><button class="ghost" data-close>Close</button></div>
      <div class="controls"><input type="search" id="pQ" placeholder="Search item…"><label><input type="checkbox" id="pCan" checked> Only items I meet the level for</label></div><div id="pT"></div>`);
    const show = () => {
      const q = body.querySelector('#pQ').value.trim().toLowerCase(), can = body.querySelector('#pCan').checked;
      IC.ui.table(body.querySelector('#pT'), {
        rows: rows.filter((r) => (!can || !r.unmet || r.id === cur) && (!q || (r.it ? IC.itemName(r.id).toLowerCase().includes(q) : 'empty'.includes(q)))),
        sort: 1, limit: 60, rowClass: (r) => (r.unmet ? 'locked' : ''), empty: 'No items match.',
        cols: [
          { label: 'Item', val: (r) => (r.it ? IC.itemName(r.id) : ''), html: (r) => `<button class="link" data-pick="${r.id}">${r.it ? esc(IC.itemName(r.id)) : 'Empty slot'}</button>${r.id === (cur == null ? -1 : cur) ? '<span class="tag good">selected</span>' : ''}${r.it && r.it.twoHanded ? '<span class="tag">2H</span>' : ''}${r.it && r.it.req ? `<span class="tag ${r.unmet ? 'warn' : ''}">${esc(IC.skillName(r.it.req.skill))} ${r.it.req.level}</span>` : ''}${r.it ? `<div class="muted small">${esc(this.bonusText(r.it, r.type))}</div>` : ''}` },
          { label: 'DPS', num: true, val: (r) => r.dps, html: (r) => `${fmt.dec(r.dps, 2)} <span class="small ${r.dps > base.dps + 1e-9 ? 'good' : r.dps < base.dps - 1e-9 ? 'bad' : 'muted'}">${r.dps - base.dps >= 0 ? '+' : ''}${fmt.dec(r.dps - base.dps, 2)}</span>` },
          { label: 'Enemy hit', num: true, val: (r) => r.eHit, html: (r) => fmt.pct(r.eHit, 2), title: 'Chance the enemy hits you with this item equipped' },
          { label: 'Price', num: true, val: (r) => r.price, html: (r) => (r.price == null ? '<span class="muted">–</span>' : fmt.short(r.price)) },
        ],
      });
    };
    body.querySelector('#pQ').oninput = show; body.querySelector('#pCan').onchange = show;
    body.querySelector('#pT').addEventListener('click', (e) => {
      const b = e.target.closest('[data-pick]'); if (!b) return;
      st.gear[slot] = +b.dataset.pick;
      document.getElementById('dialog').close();
      after();
    });
    show();
  },
};
