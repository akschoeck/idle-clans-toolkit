// Buffs: the tools, gear, potions, clan boosts and Local market upgrades that change skilling, kept per character, and
// the side panel that edits them. The maths that uses them is in data.js (IC.taskFx, IC.taskTime, IC.shopValue).
// Rules come from the game client's own code where it holds them and from the wiki otherwise (Boosts, Tools, Skilling
// gloves, Enchanting, Clan, the potion and Guardian tool pages), with every number read from the game data:
// - Speed: tool + outfit pieces + mastery cape + enchantments add up to one percentage that shortens the action, to
//   a floor of 20% of the base time. Potion of ancient knowledge multiplies the enchantment part by 1.5.
// - The Toolbelt upgrade lets a tool work from the belt. Without it, a Guardian tool in hand replaces the tool's speed.
// - XP: personal housing and the clan house add together; consumables, the daily boost and anything extra multiply.
IC.buffs = {};
(() => {
  const B = IC.buffs;
  B.GATHER = ['woodcutting', 'fishing', 'mining', 'foraging'];
  // Toolbelt upgrade tier that covers each skill's tool (wiki: Toolbelt upgrade).
  B.TOOLBELT = { woodcutting: 1, fishing: 1, mining: 2, smithing: 2, cooking: 3, crafting: 3, agility: 4, plundering: 4, foraging: 5, farming: 5, brewing: 6, carpentry: 6, invocation: 7 };
  B.GUARDIAN = { mining: 'guardians_lamp', woodcutting: 'guardians_mallet', brewing: 'guardians_brewspoon' };
  B.POTIONS = {
    trickery: { key: 'potion_of_trickery', text: '25% chance of the sell price on top of each gathered item (Woodcutting, Fishing, Mining, Foraging)' },
    forgery: { key: 'potion_of_forgery', text: '10% chance to save the bars when smithing (not Astronomical or Otherworldly)' },
    negotiation: { key: 'potion_of_negotiation', text: 'The game shop pays 5% more' },
    ancient: { key: 'potion_of_ancient_knowledge', text: 'Enchantments count 50% more' },
  };

  // ---------- storage ----------
  let memoKey = null, memo = null;
  const storeKey = () => 'buffs.' + (IC.data.profile ? IC.data.profile.username.toLowerCase() : '_none');
  B.state = function () {
    const k = storeKey();
    if (k !== memoKey) { memoKey = k; memo = Object.assign({ gear: {}, seen: {}, potions: {}, clan: {}, daily: false }, IC.store.get(k, {})); }
    return memo;
  };
  const save = () => IC.store.set(storeKey(), B.state());
  B.potion = (name) => !!B.state().potions[name];
  B.clan = (name) => B.state().clan[name] || 0;

  // ---------- what each skill can wear ----------
  const all = () => IC.data.game.items.filter(Boolean);
  const isCape = (i) => /_cape_tier_\d$/.test(i.key);
  B.options = function (skill) {
    const its = all(), by = (a, b) => a.sb.pct - b.sb.pct;
    const gl = its.find((i) => i.key === skill + '_gloves' && i.dbl > 0), gu = its.find((i) => i.key === B.GUARDIAN[skill]);
    return {
      tools: its.filter((i) => i.tool && i.sb && i.sb.skill === skill && !/^guardians_/.test(i.key) && !i.dead).sort(by),
      outfit: its.filter((i) => !i.tool && i.sb && i.sb.skill === skill && !isCape(i) && !i.dead).sort((a, b) => b.sb.pct - a.sb.pct),
      capes: its.filter((i) => i.sb && i.sb.skill === skill && isCape(i)).sort(by),
      gloves: gl && skill !== 'agility' ? gl.dbl : 0, // Agility gloves turn chests into keys instead
      guardian: gu ? gu.proc : 0,
      cons: its.filter((i) => i.cons && i.cons.skill === skill).sort((a, b) => a.cons.pct - b.cons.pct),
    };
  };
  // Skilling gear the game shows on the character right now. Only the current task's gear is worn, so each sighting is
  // remembered per skill and used as the starting point until the player picks something else.
  B.see = function (p) {
    if (!p || !IC.data.game) return;
    const st = B.state(), items = IC.data.game.items, found = {};
    const f = (s) => (found[s] = found[s] || { outfit: 0 });
    for (const id of Object.values(p.equipment || {})) {
      const i = items[id]; if (!i) continue;
      const comp = /^completionist_cape_tier_(\d)$/.exec(i.key);
      if (comp) { st.seen._cape = +comp[1]; continue; }
      const g = /^(\w+)_gloves$/.exec(i.key);
      if (g && i.dbl > 0) { f(g[1]).gloves = true; continue; }
      const gs = Object.keys(B.GUARDIAN).find((s) => B.GUARDIAN[s] === i.key);
      if (gs) { f(gs).guardian = true; continue; }
      if (!i.sb || !IC.data.game.tasks.some((t) => t.skill === i.sb.skill)) continue;
      if (i.tool) f(i.sb.skill).tool = id; else if (isCape(i)) f(i.sb.skill).cape = i.sb.pct; else f(i.sb.skill).outfit++;
    }
    for (const [s, v] of Object.entries(found)) { if (!v.outfit) delete v.outfit; st.seen[s] = Object.assign({}, st.seen[s], v); }
    if (Object.keys(found).length) save();
  };
  // The gear in force for one skill: the player's pick, else what was last seen on the character, else nothing.
  B.gear = function (skill) {
    const st = B.state(), o = st.gear[skill] || {}, s = st.seen[skill] || {}, opt = B.options(skill), items = IC.data.game.items;
    const pick = (k, d) => (o[k] != null ? o[k] : s[k] != null ? s[k] : d);
    const tool = items[pick('tool', 0)], capeMax = opt.capes.length ? opt.capes[opt.capes.length - 1].sb.pct : 0;
    const game = ((IC.data.profile || {}).enchantmentBoosts || {})[skill] || 0;
    return {
      tool: tool && tool.sb && tool.sb.skill === skill ? tool.id : 0, toolPct: tool && tool.sb && tool.sb.skill === skill ? tool.sb.pct : 0,
      outfit: Math.min(pick('outfit', 0), opt.outfit.length), outfitPct: opt.outfit.slice(0, pick('outfit', 0)).reduce((a, i) => a + i.sb.pct, 0),
      cape: Math.min(o.cape != null ? o.cape : s.cape != null ? s.cape : st.seen._cape ? st.seen._cape * 5 : 0, capeMax),
      gloves: opt.gloves && pick('gloves', false) ? opt.gloves : 0,
      guardian: opt.guardian && pick('guardian', false) ? opt.guardian : 0,
      ench: o.ench != null ? o.ench : game, enchGame: game, enchSet: o.ench != null,
      cons: opt.cons.some((i) => i.cons.pct === o.cons) ? o.cons : 0,
      set: Object.keys(o).length > 0,
    };
  };
  B.setGear = function (skill, k, v) {
    const st = B.state(), o = (st.gear[skill] = st.gear[skill] || {});
    if (v == null) delete o[k]; else o[k] = v;
    if (!Object.keys(o).length) delete st.gear[skill];
    save();
  };
  // Speed boost for a skill, in percent, with its parts for display.
  B.speed = function (skill) {
    const g = B.gear(skill), belt = IC.upTier('toolbeltUpgrade') >= (B.TOOLBELT[skill] || 99);
    const handTaken = g.guardian > 0 && !belt; // the Guardian tool sits in the tool hand
    const ench = g.ench > 0 && B.potion('ancient') ? Math.round(g.ench * (1 + (IC.data.game.settings.potion.potion_of_ancient_knowledge || 50) / 100) * 10) / 10 : g.ench;
    const parts = { tool: handTaken ? 0 : g.toolPct, outfit: g.outfitPct, cape: g.cape, ench, extra: Math.max(0, IC.settings.speedBoost || 0) };
    const sum = parts.tool + parts.outfit + parts.cape + parts.ench + parts.extra;
    return { parts, sum, total: Math.min(sum, IC.SPEED_CAP), handTaken, gatherers: B.clan('gatherers') && B.GATHER.includes(skill) ? IC.data.game.settings.gatherers : 0 };
  };
  // XP multiplier for a skill (game code): housing and the clan house add together; everything else multiplies.
  B.xpParts = function (skill) {
    const S = IC.data.game.settings, house = IC.upVal('housing', 5), clan = S.houses[B.clan('house') - 1] || 0;
    return { house, clan, cons: B.gear(skill).cons, daily: B.state().daily ? S.dailyXp : 0, extra: Math.max(0, IC.settings.xpBoost || 0) };
  };
  B.xpMult = function (skill) { const p = B.xpParts(skill); return (1 + (p.house + p.clan) / 100) * (1 + p.cons / 100) * (1 + p.daily / 100) * (1 + p.extra / 100); };

  // ---------- side panel ----------
  const UPS = ['theFisherman', 'betterFisherman', 'mostEfficientFisherman', 'theLumberjack', 'betterLumberjack', 'powerForager', 'farmingTrickery', 'smeltingMagic', 'plankBargain', 'prestigiousWoodworking', 'arrowCrafter', 'delicateManufacturing', 'lastNegotiation', 'toolbeltUpgrade', 'housing'];
  const open = { gear: true, ups: true, potions: true, clan: true, xp: true };
  // opts: { skill: () => skill to show first (or null), onChange: () => void }
  B.panel = function (el, opts) {
    const skills = [...new Set(IC.data.game.tasks.map((t) => t.skill))];
    const doing = IC.data.game.tasks.find((t) => t.key === (IC.data.profile || {}).taskNameOnLogout);
    let skill = (opts.skill && opts.skill()) || B.panelSkill || (doing && doing.skill) || skills[0];
    if (!skills.includes(skill)) skill = skills[0];
    const changed = () => { render(); if (opts.onChange) opts.onChange(); };
    const sec = (id, title, sum, body) => `<details data-sec="${id}" ${open[id] ? 'open' : ''}><summary><b>${title}</b><span class="muted small">${sum}</span></summary>${body}</details>`;
    const pctTxt = (n) => fmt.dec(n, 1).replace(/\.0$/, '') + '%';
    function render() {
      B.panelSkill = skill;
      const p = IC.data.profile, st = B.state(), S = IC.settings, G = IC.data.game.settings;
      const o = B.options(skill), g = B.gear(skill), sp = B.speed(skill), xp = B.xpParts(skill), lvl = IC.levels ? IC.levels[skill] : null;
      const seen = st.seen[skill] || {}, mine = st.gear[skill] || {};
      const from = (k) => (mine[k] != null ? '' : seen[k] != null ? '<span class="tag" title="Seen on your character in game. Pick something else to overrule it.">from game</span>' : '');
      // tip: what the buff does, shown when the pointer is over its name.
      const row = (label, control, extra, tip) => `<label class="buff-row"><span${tip ? ` data-tip="${esc(tip)}"` : ''}>${label}${extra || ''}</span>${control}</label>`;
      const gItem = IC.data.game.items.find((i) => i && i.key === B.GUARDIAN[skill]);
      const gearRows = [
        o.tools.length ? row('Tool', `<select data-gear="tool"><option value="0">None</option>${o.tools.map((i) => `<option value="${i.id}" ${i.id === g.tool ? 'selected' : ''}>${esc(IC.itemName(i.id))} ${i.sb.pct}%${lvl != null && i.req && i.req.level > lvl ? ' (lvl ' + i.req.level + ')' : ''}</option>`).join('')}</select>`, from('tool'), 'Shortens every action in this skill while it is in your hand, or in your bag once the Toolbelt upgrade covers the skill. 4% for a Normal tool up to 25% for an Otherworldly one.') : '',
        o.outfit.length ? row('Outfit pieces', `<select data-gear="outfit">${Array.from({ length: o.outfit.length + 1 }, (_, n) => `<option value="${n}" ${n === g.outfit ? 'selected' : ''}>${n ? `${n} (${o.outfit.slice(0, n).reduce((a, i) => a + i.sb.pct, 0)}%)` : 'None'}</option>`).join('')}</select>`, from('outfit'), `Pieces of the ${IC.skillName(skill)} outfit you are wearing. Each one makes the skill's actions ${o.outfit[0] ? o.outfit[0].sb.pct : 2}% faster.`) : '',
        o.capes.length ? row('Mastery cape', `<select data-gear="cape"><option value="0">None</option>${o.capes.map((i, n) => `<option value="${i.sb.pct}" ${i.sb.pct === g.cape ? 'selected' : ''}>Tier ${n + 1} (${i.sb.pct}%)</option>`).join('')}</select>`, from('cape'), 'Mastery cape from the Local market. 5% faster per tier; the tiers need level 90, 100, 110 and 120. A completionist cape counts as the same tier for every skill.') : '',
        row('Enchantments', `<span><input type="number" data-gear="ench" min="0" max="60" step="0.5" value="${g.enchSet ? g.ench : ''}" placeholder="${g.enchGame}"> %</span>`, g.enchSet ? '' : p ? '<span class="tag" title="The game reports the total of your enchanted jewellery for each skill. Type a number to overrule it.">from game</span>' : '', 'Speed from jewellery enchanted for this skill, added up: 1.5% for each silver piece, 3% for gold, 5% for diamond. The game reports your total; type a number to try another.'),
        o.gloves ? row(`<input type="checkbox" data-gear="gloves" ${g.gloves ? 'checked' : ''}> ${esc(IC.skillName(skill))} gloves`, `<span class="muted small">${o.gloves}% double loot</span>`, from('gloves'), `${o.gloves}% chance to double what an action gives you. The extra item gives no XP. Won at skilling party clan events.${skill === 'smithing' ? ' Not for Astronomical or Otherworldly items.' : ''}`) : '',
        o.guardian ? row(`<input type="checkbox" data-gear="guardian" ${g.guardian ? 'checked' : ''}> ${esc(IC.itemName(gItem.id))}`, `<span class="muted small">${skill === 'mining' ? o.guardian + '% coal on top ores' : skill === 'woodcutting' ? o.guardian + '% bonus plank' : o.guardian + '% fewer ingredients'}</span>`, from('guardian'), (skill === 'mining' ? `${o.guardian}% chance of a coal on top of each gold, platinum, meteorite, diamond, titanium or obsidian ore.` : skill === 'woodcutting' ? `${o.guardian}% chance of a plank of the same wood on top of each log (a third as often for Ignis).` : `Every potion uses ${o.guardian}% fewer ingredients.`) + ` It is held in the tool hand, so your ${skill === 'mining' ? 'pickaxe' : skill === 'woodcutting' ? 'hatchet' : "philosopher's stone"} only keeps its speed with Toolbelt tier ${B.TOOLBELT[skill]}. A rare drop from Guardians of the Citadel.`) : '',
        o.cons.length ? row('Consumable', `<select data-gear="cons"><option value="0">None</option>${o.cons.map((i) => `<option value="${i.cons.pct}" ${i.cons.pct === g.cons ? 'selected' : ''}>${esc(IC.itemName(i.id))} +${i.cons.pct}% XP</option>`).join('')}</select>`, '', 'Extra XP for each action while you carry it; one is used up per action. It does not change the gold you make, and its own cost is not counted.') : '',
      ].join('');
      const parts = [['tool', 'tool'], ['outfit', 'outfit'], ['cape', 'cape'], ['ench', 'enchantments'], ['extra', 'extra']].filter(([k]) => sp.parts[k] > 0).map(([k, n]) => `${n} ${pctTxt(sp.parts[k])}`).join(' + ');
      const upRow = (k) => {
        const info = IC.UPGRADE_INFO[k] || {}, max = IC.upMax(k), tier = IC.upTier(k), set = k in IC.upOverrides();
        const label = (t) => (!t ? 'Not owned' : max === 1 ? 'Owned' : `Tier ${t}${info.per ? ` (${IC.upVal(k, info.per, t)}%)` : ''}`);
        const def = IC.upDef(k), next = def && tier < (max || 1) ? (def.costs || [])[tier] : 0;
        const tip = (info.fx ? (tier > 0 ? '' : 'Not owned. Tier 1: ') + info.fx(IC.upVal(k, info.per, Math.max(tier, 1))) + '.' : '') + (next ? ` ${tier > 0 ? 'Next tier' : 'It'} costs ${fmt.short(next)} gold.` : '');
        return row(esc(IC.upLabel(k)), `<select data-up="${esc(k)}">${Array.from({ length: (max || 1) + 1 }, (_, t) => `<option value="${t}" ${t === Math.min(tier, max || 1) ? 'selected' : ''}>${label(t)}</option>`).join('')}</select>`, set ? '<span class="tag warn" title="Changed by you. The game says ' + (IC.upOwned(k) ? 'tier ' + IC.upOwned(k) : 'not owned') + '.">yours</span>' : '', tip);
      };
      const ups = UPS.filter((k) => IC.upDef(k));
      const nUp = ups.filter((k) => IC.upTier(k) > 0).length, nPot = Object.keys(B.POTIONS).filter(B.potion).length;
      const chk = (attr, on, label, title) => `<label class="buff-check"><input type="checkbox" ${attr} ${on ? 'checked' : ''}> <span${title ? ` data-tip="${esc(title)}"` : ''}>${label}</span></label>`;
      const xpTotal = (B.xpMult(skill) - 1) * 100;
      el.innerHTML = `<div class="card buffs">
        <h3>Buffs${p ? ' for ' + esc(p.username) : ''}</h3>
        <p class="muted small">Everything here changes the table straight away and is kept for this character. Other tabs use it too.</p>
        ${sec('gear', 'Tools and gear', `${esc(IC.skillName(skill))}: ${pctTxt(sp.total)} speed`, `
          ${row('Skill', `<select data-skill>${skills.map((s) => `<option value="${s}" ${s === skill ? 'selected' : ''}>${esc(IC.skillName(s))}${IC.levels ? ` (${IC.levels[s]})` : ''} · ${pctTxt(B.speed(s).total)}</option>`).join('')}</select>`)}
          ${gearRows}
          <div class="buff-total"><b>${pctTxt(sp.total)} faster</b>${sp.gatherers ? `, then ${sp.gatherers}% off the time (Gatherers)` : ''}<div class="muted small">${parts || 'Nothing set for this skill yet.'}${sp.sum > IC.SPEED_CAP ? ` The game stops at ${IC.SPEED_CAP}%.` : ''}</div>
            ${sp.handTaken ? `<div class="warn small">The Guardian tool is in your tool hand, so the ${esc(IC.itemName(g.tool) || 'tool')} gives no speed. Toolbelt tier ${B.TOOLBELT[skill]} lets both work.</div>` : ''}</div>
          <div class="buff-btns"><button class="ghost small" data-best ${IC.levels ? '' : 'disabled'} title="Sets every skill's tool to the best one your level can use. Change any you do not own.">Best tools for my levels</button>
            <button class="ghost small" data-cleargear ${Object.keys(st.gear).length ? '' : 'disabled'} title="Forget your gear picks for every skill and go back to what was seen in game">Reset gear</button></div>`)}
        ${sec('ups', 'Local market upgrades', `${nUp} owned`, ups.map(upRow).join('') + `<p class="muted small">Read from the game; change one to try a tier before buying it. The rest are under <button class="link" data-goto="settings">Settings</button>.</p>`)}
        ${sec('potions', 'Potions', nPot ? `${nPot} on` : 'none', Object.entries(B.POTIONS).map(([k, v]) => chk(`data-potion="${k}"`, B.potion(k), esc(IC.pretty(v.key)) + (k === 'negotiation' && IC.upTier('lastNegotiation') > 0 ? ' <span class="tag good">permanent</span>' : ''), v.text + `. Each potion lasts ${Math.round(((IC.data.game.items.find((i) => i && i.key === v.key) || {}).potionSecs || 600) / 60)} minutes.`)).join('')
          + '<p class="muted small">A ticked potion is treated as always running. What the potions cost you is not taken off the profit.</p>')}
        ${sec('clan', 'Clan', [B.clan('house') ? 'house' : '', B.clan('gatherers') ? 'Gatherers' : '', S.offerRefuse ? 'Offer' : '', S.groupEffort ? 'Group effort' : '', B.clan('dbl') ? 'Double gathering' : ''].filter(Boolean).join(', ') || 'none', `
          ${row('Clan house', `<select data-clan="house"><option value="0">None</option>${G.houses.map((h, n) => `<option value="${n + 1}" ${B.clan('house') === n + 1 ? 'selected' : ''}>${['Tent', 'Barn', 'Windmill', 'House', 'Manor', 'Castle'][n] || 'Tier ' + (n + 1)} (+${h}% XP)</option>`).join('')}</select>`, '', 'Skilling XP for everyone in the clan: 5% per tier. It is added to your own Housing upgrade.')}
          ${chk('data-clan="gatherers"', B.clan('gatherers'), 'Gatherers', `Clan upgrade: ${G.gatherers}% off the action time in Woodcutting, Fishing, Mining and Foraging`)}
          ${chk('data-set="offerRefuse"', S.offerRefuse, "An offer they can't refuse", 'Clan upgrade: the game shop pays 10% more. Shared by all your characters.')}
          ${chk('data-set="groupEffort"', S.groupEffort, 'Group effort', 'Clan upgrade: +10 percentage points of Plundering success. Shared by all your characters.')}
          ${chk('data-clan="dbl"', B.clan('dbl'), 'Double Gathering quest buff', 'Clan quest buff: 20% chance to double gathered materials. Lasts until the end of the week after it was won.')}
          <p class="muted small">The game does not publish what a clan owns, so tick what yours has.</p>`)}
        ${sec('xp', 'XP', `${esc(IC.skillName(skill))}: +${pctTxt(xpTotal)}`, `
          <div class="muted small">Housing ${xp.house}% + clan house ${xp.clan}%${xp.cons ? `, consumable ×${1 + xp.cons / 100}` : ''}${xp.daily ? `, daily boost ×${1 + xp.daily / 100}` : ''}${xp.extra ? `, extra ×${1 + xp.extra / 100}` : ''}</div>
          ${chk('data-daily', st.daily, `Daily boost (+${G.dailyXp}% XP)`, 'The XP boost you claim in game: two hours a claim, up to four claims a day.')}
          ${row('Extra XP', `<span><input type="number" data-num="xpBoost" min="0" max="500" value="${S.xpBoost}"> %</span>`, '', 'Any XP boost not listed in this panel, such as a holiday event. It multiplies the rest.')}
          ${row('Extra speed', `<span><input type="number" data-num="speedBoost" min="0" max="${IC.SPEED_CAP}" value="${S.speedBoost}"> %</span>`, '', 'Any speed boost not listed in this panel. It is added to the gear speed of every skill.')}
          ${S.xpBoost > 0 || S.speedBoost > 0 ? '<div class="warn small">The extras are added on top of everything above. If they are totals you typed before this panel existed, set them to 0.</div>' : '<p class="muted small">For anything not listed, such as a holiday event.</p>'}`)}
      </div>`;
    }
    el.onchange = (e) => {
      const t = e.target, st = B.state();
      if (t.matches('[data-skill]')) { skill = t.value; render(); return; }
      if (t.dataset.gear) {
        const k = t.dataset.gear;
        if (k === 'ench') B.setGear(skill, k, t.value === '' ? null : Math.max(0, +t.value || 0));
        else B.setGear(skill, k, t.type === 'checkbox' ? t.checked : +t.value);
      } else if (t.dataset.up) IC.upSet(t.dataset.up, +t.value);
      else if (t.dataset.potion) { st.potions[t.dataset.potion] = t.checked; save(); }
      else if (t.dataset.clan) { st.clan[t.dataset.clan] = t.type === 'checkbox' ? (t.checked ? 1 : 0) : +t.value; save(); }
      else if (t.dataset.set) { IC.settings[t.dataset.set] = t.checked; IC.saveSettings(); }
      else if (t.hasAttribute('data-daily')) { st.daily = t.checked; save(); }
      else if (t.dataset.num) { IC.settings[t.dataset.num] = Math.min(t.dataset.num === 'speedBoost' ? IC.SPEED_CAP : 500, Math.max(0, +t.value || 0)); IC.saveSettings(); }
      else return;
      changed();
    };
    el.onclick = (e) => {
      if (e.target.closest('[data-best]')) {
        for (const s of skills) { const ok = B.options(s).tools.filter((i) => !i.req || i.req.level <= IC.levels[s]); if (ok.length) B.setGear(s, 'tool', ok[ok.length - 1].id); }
        changed();
      } else if (e.target.closest('[data-cleargear]')) { B.state().gear = {}; save(); changed(); }
    };
    el.addEventListener('toggle', (e) => { const d = e.target; if (d.dataset && d.dataset.sec) open[d.dataset.sec] = d.open; }, true);
    render();
    return { show(s) { if (s && skills.includes(s) && s !== skill) { skill = s; render(); } } };
  };
})();
