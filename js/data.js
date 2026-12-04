// Data layer: loads game config, item names, market prices and the player profile, and does the pricing maths.
IC.data = { game: null, names: null, prices: new Map(), summary: new Map(), profile: null, ranks: null, holiday: null };
IC.GOLD = 19;
const MIN = 60000, HOUR = 3600000;
const GAME_V = 19; // bump when slimGame's output shape changes, so cached copies are rebuilt

// ---------- game config ----------
// The endpoint returns MongoDB shell-style JSON (ObjectId("...") etc.), so it is cleaned before parsing.
function parseGameData(text) {
  // Depending on content negotiation the body is either the raw document or that document as a JSON string.
  if (text.trimStart().startsWith('"')) text = JSON.parse(text);
  const clean = text
    .replace(/ObjectId\(\s*("[^"]*")\s*\)/g, '$1')
    .replace(/ISODate\(\s*("[^"]*")\s*\)/g, '$1')
    .replace(/Number(?:Long|Int|Decimal)\(\s*"?(-?[\d.]+)"?\s*\)/g, '$1');
  return slimGame(JSON.parse(clean));
}

// Loot weights are percentages: a kill rolls once and a table that sums to under 100 leaves the rest as no drop.
// Checked against offline-progress reports (112 trolls, 39 zombies, 2026-12-02): the counts fit the raw weights and
// rule out weights as shares of the table's total. relative: only for tables known to always pay out (supply crates).
function normLoot(list, scale = 1, relative = false) {
  if (!list || !list.length) return [];
  const sum = list.reduce((a, l) => a + (l.Weight || 0), 0);
  const div = (relative && sum > 0) || sum > 100.5 ? sum : 100; // otherwise weights are percentages unless a table overshoots 100
  return list.map((l) => {
    const min = l.ItemAmountMin || 1, max = Math.max(l.ItemAmountMax || 1, min);
    return { id: l.ItemId, chance: (l.Weight / div) * scale, w: l.Weight || 0, min, max, avg: (min + max) / 2 };
  });
}

// Skill boosts on equipment (mastery capes), in percent by skill, for the skills combat uses. A completionist cape
// gives each skill the boost of that skill's own cape at the same tier (game code): 5% a tier, Exterminating 6%.
function capeBoost(i) {
  const b = i.SkillBoost, COMBAT = ['attack', 'strength', 'defence', 'archery', 'magic', 'exterminating'];
  const sk = b && b.BoostPercentage > 0 ? IC.skillById(b.Skill) : null;
  if (sk && COMBAT.includes(sk)) return { [sk]: b.BoostPercentage };
  const t = /^completionist_cape_tier_(\d)$/.exec(i.Name || '');
  if (t) { const pct = 5 * +t[1]; return { attack: pct, strength: pct, defence: pct, archery: pct, magic: pct, exterminating: 6 * +t[1] }; }
  return null;
}

function slimGame(g) {
  const items = [];
  for (const i of g.Items.Items) {
    items[i.ItemId] = {
      id: i.ItemId, key: i.Name, base: i.BaseValue || 0, noShop: !!i.CanNotBeSoldToGameShop, noTrade: !!i.CanNotBeTraded,
      buyLimit: i.PlayerMarketBuyLimit || 0, keep: !!i.NeverConsume, dead: !!(i.Discontinued || i.Unobtainable), twoHanded: !!i.TwoHanded,
      interval: i.AttackInterval || 0, style: i.Style || 0, heal: i.HealthAppliedOnConsume || 0, req: i.LevelRequirement && i.LevelRequirement.Level ? { skill: IC.skillById(i.LevelRequirement.Skill), level: i.LevelRequirement.Level } : null,
      // Conditional combat bonuses. weakBoost: % extra against regular monsters weak to the weapon's style. questBoost: % extra
      // against quest monsters. vs: % extra damage against the listed monster ids. cape: mastery cape boost per skill.
      weakBoost: i.ExtraBoostAgainstWeakEnemiesPercentage || 0, questBoost: i.ExtraBoostPercentageAgainstQuestMonsters || 0,
      vs: i.WeaponMonsterWeakness && i.WeaponMonsterWeakness.DamageBoost > 0 && (i.WeaponMonsterWeakness.WeakMonsters || []).length ? { boost: i.WeaponMonsterWeakness.DamageBoost, ids: i.WeaponMonsterWeakness.WeakMonsters } : null,
      cape: capeBoost(i),
      // Skilling gear. tool: goes in the tool hand. sb: speed boost % for one skill (tools, outfit pieces, mastery capes).
      // dbl: % chance to double the loot (skilling gloves). cons: XP % while this consumable is in the inventory.
      tool: !!i.IsTool, sb: i.SkillBoost && i.SkillBoost.BoostPercentage > 0 ? { skill: IC.skillById(i.SkillBoost.Skill), pct: i.SkillBoost.BoostPercentage } : null,
      potionSecs: i.PotionEffectDurationSeconds || 0, proc: i.ProcChance || 0, ench: i.EnchantmentBoost || 0, dbl: ((i.TriggerEffects || []).find((e) => e.TriggerType === 2) || {}).TriggerChancePercentage || 0,
      cons: i.InventoryConsumableBoost && i.InventoryConsumableBoost.BoostPercentage > 0 ? { skill: IC.skillById(i.InventoryConsumableBoost.Skill), pct: i.InventoryConsumableBoost.BoostPercentage } : null,
      stats: {
        str: i.StrengthBonus || 0, acc: i.AccuracyBonus || 0, aStr: i.ArcheryStrengthBonus || 0, aAcc: i.ArcheryAccuracyBonus || 0,
        mStr: i.MagicStrengthBonus || 0, mAcc: i.MagicAccuracyBonus || 0, def: i.DefenceBonus || 0, aDef: i.ArcheryDefenceBonus || 0, mDef: i.MagicDefenceBonus || 0,
      },
    };
  }
  const tasks = [], monsters = [];
  for (const [skillName, groups] of Object.entries(g.Tasks)) {
    for (const grp of groups) {
      for (const t of grp.Items || []) {
        // The Big ol' Turkey is flagged Disabled because it only exists inside clan combat events; keep it for the calculators.
        const event = skillName === 'Combat' && t.Name === 'big_old_turkey';
        if ((t.Disabled && !event) || t.Hidden) continue;
        if (skillName === 'Combat') {
          if (!t.EnemyHealth) continue;
          monsters.push({
            id: t.TaskId, key: t.Name, zone: grp.CustomId || '', hp: t.EnemyHealth, boss: !!t.IsBoss, keyId: t.IsBoss && t.ItemIdRequired > 0 ? t.ItemIdRequired : null,
            def: t.EnemyDefenceLevel || 0, atk: Math.max(t.EnemyRigourLevel || 0, t.EnemyArcheryLevel || 0, t.EnemyMagicLevel || 0), str: t.EnemyStrengthLevel || 0,
            // The API has no combat level; this formula reproduces the in-game "Lvl" for all 35 monsters it was checked against.
            lvl: Math.floor(((t.EnemyRigourLevel || 0) + (t.EnemyStrengthLevel || 0) + (t.EnemyArcheryLevel || 0) + (t.EnemyMagicLevel || 0)) / 4 + ((t.EnemyDefenceLevel || 0) + t.EnemyHealth) / 2 + 3.25),
            // Full stat block for the DPS calculator. style/weak: 1 stab, 2 slash, 3 pound, 4 crush, 5 archery, 6 magic.
            req: t.LevelRequirement || 0, // Exterminating level needed, for enemies in that zone
            // Clan combat event boss: everyone attacks on one fixed timer, it never hits back, and loot is one roll per 500 damage.
            event, fixedMs: event ? g.SharedSettings.Settings.MinigameSkillAttackInterval || 3000 : 0, lootEvery: event ? 500 : 0,
            interval: t.EnemyAttackInterval || 3000, respawn: t.EnemyRespawnTime || 0, style: t.UsedAttackStyle || 0, weak: t.AttackStyleWeakness || 0,
            s: {
              att: t.EnemyRigourLevel || 0, str: t.EnemyStrengthLevel || 0, def: t.EnemyDefenceLevel || 0, arch: t.EnemyArcheryLevel || 0, mag: t.EnemyMagicLevel || 0,
              strB: t.EnemyStrengthBonus || 0, accB: t.EnemyAccuracyBonus || 0, aStrB: t.EnemyArcheryStrengthBonus || 0, aAccB: t.EnemyArcheryAccuracyBonus || 0,
              mStrB: t.EnemyMagicStrengthBonus || 0, mAccB: t.EnemyMagicAccuracyBonus || 0,
              defB: t.EnemyDefenceBonus || 0, aDefB: t.EnemyArcheryDefenceBonus || 0, mDefB: t.EnemyMagicDefenceBonus || 0,
            },
            loot: normLoot(t.Loot),
          });
          continue;
        }
        if (!(t.BaseTime > 0)) continue; // enchanting scrolls etc. have no fixed cycle
        const skill = IC.skillById(t.Skill) || skillName.toLowerCase();
        // Plundering only pays out on a successful attempt; the chance depends on the player (see IC.successChance).
        const plunder = (t.PlunderingLoot || []).length > 0;
        const out = [];
        if (t.ItemReward >= 0 && t.ItemAmount > 0) out.push({ id: t.ItemReward, amt: t.ItemAmount });
        for (const l of normLoot(t.PlunderingLoot)) out.push({ id: l.id, amt: l.chance * l.avg, chance: l.chance, gated: true });
        for (const l of normLoot(t.Loot)) out.push({ id: l.id, amt: l.chance * l.avg, chance: l.chance });
        const reqs = [{ skill, level: t.LevelRequirement || 1 }];
        for (const r of t.AdditionalLevelRequirements || []) reqs.push({ skill: IC.skillById(r.Skill), level: r.Level });
        if (t.MagicLevelRequirement > 0) reqs.push({ skill: 'magic', level: t.MagicLevelRequirement });
        tasks.push({
          uid: skillName + ':' + t.TaskId + ':' + t.Name, key: t.Name, skill, group: skillName, sub: grp.CustomId || '', level: t.LevelRequirement || 1, reqs, time: t.BaseTime, xp: t.ExpReward || 0,
          out, costs: (t.Costs || []).map((c) => ({ id: c.Item, amt: c.Amount })), mainOut: t.ItemReward >= 0 ? t.ItemReward : null,
          baseSuccess: plunder ? (t.BaseSuccessChancePercentage || 0) / 100 : null,
          adv: plunder ? (t.SkillAdvantages || []).map((a) => ({ skill: IC.skillById(a.Skill), cap: a.LevelCap })).filter((a) => a.skill && a.cap > 0) : [],
        });
      }
    }
  }
  const shop = {};
  for (const s of g.ShopItems.Items) if (s.ShopType === 0 && s.RewardType === 0 && s.Cost > 0) shop[s.EntityId] = s.Cost;
  const S = g.SharedSettings.Settings;
  const potion = {}, potionChance = {}; // effect strength (%) and trigger chance (%) by potion item key
  for (const i of g.Items.Items) { const d = i.PotionType ? ((g.PotionData || {}).Items || []).find((x) => x.PotionType === i.PotionType) : null; if (d) { potion[i.Name] = d.EffectStrengthPercentage || 0; potionChance[i.Name] = d.ChanceOfTriggeringEffect || 0; } }
  // Exterminating: each master hands out one of its assignments at random, by weight, among those the player's level allows.
  const X = g.ExterminatingInfo || {};
  const exterm = {
    masters: (X.ExterminatingExperts || []).map((e) => ({
      key: e.NameLocKey, difficulty: e.DifficultyLocKey, health: e.HealthLevelRequirement || 1, points: e.PointsPerAssignment || 0,
      tasks: (e.Assignments || []).map((a) => ({ mon: a.MonsterName, req: a.LevelRequirement || 1, min: a.MinAmount || 1, max: Math.max(a.MaxAmount || 1, a.MinAmount || 1), weight: a.Weight || 0 })),
    })),
    shop: (X.ShopUnlocks || []).map((s) => ({ key: s.NameLocKey, cost: s.Cost || 0 })),
    crate: normLoot(X.SupplyCrateLoot, 1, true),
  };
  return {
    v: GAME_V, items, tasks, monsters, shop, exterm,
    upgrades: g.Upgrades.Items.filter((u) => !u.Discontinued).map((u) => ({
      type: u.Type, tiers: u.Tiers || 0, bulk: !!u.CanPurchaseInBulk, names: u.TierNameLocKeys || [], values: u.TierUnlocks || [], costs: u.Costs || [],
      itemCosts: (u.ItemCosts || []).map((c) => ({ id: c.Item, amt: c.Amount })),
      reqs: (u.SkillRequirements || []).map((r) => ({ skill: IC.skillById(r.Skill), levels: r.Requirements || [] })),
    })),
    settings: { tax: S.PlayerShopTaxPercentage, offlineBase: S.BaseOfflineProgressCapHours, offlinePremium: S.OfflineHoursFromPremium, respawnMs: S.EnemyRespawnTimeMS, eventXp: S.CombatExperienceEventExpMultiplier || 6, unarmedMs: S.UnarmedAttackSpeedMS || 3600, weakDef: S.CombatNpcWeaknessDefenceReductionPct || 20, weakDmg: S.CombatNpcWeaknessDamageBoostPct || 20, potion, potionChance, dailyXp: S.DailyAdsExperienceBoostPct || 30,
      // Clan: skilling XP % of each clan house tier, and the Gatherers upgrade's time cut for the four gathering skills.
      houses: ((g.Houses || {}).Items || []).map((h) => h.GlobalSkillingBoost || 0), gatherers: (((g.ClanUpgrades || {}).Items || []).find((u) => u.Type === 23) || { TierUnlocks: [5] }).TierUnlocks[0], version: S.ConfigVersion },
  };
}

// ---------- loaders ----------
IC.loadBase = async function (force) {
  const D = IC.data;
  const [game, meta, prices] = await Promise.all([
    IC.api('/Configuration/game-data', { ttl: 12 * HOUR, text: true, transform: parseGameData, force: false }),
    IC.api('/Items/metadata', { ttl: 24 * HOUR }),
    IC.api('/PlayerMarket/items/prices/latest?includeAveragePrice=true', { ttl: 5 * MIN, force }),
  ]);
  D.game = game.v === GAME_V ? game : await IC.api('/Configuration/game-data', { ttl: 12 * HOUR, text: true, transform: parseGameData, force: true });
  D.names = new Map(meta.map((m) => [m.id, m]));
  D.prices = new Map(prices.map((p) => [p.itemId, p]));
  D.pricesTime = Date.now();
  // 7-day summary gives liquidity + a steadier average. Nice to have, so failures are tolerated.
  try {
    const sum = await IC.api('/PlayerMarket/items/prices/summary?period=7d', { ttl: 30 * MIN, force });
    D.summary = new Map(Object.values(sum).map((s) => {
      let v = 0, pv = 0;
      (s.prices || []).forEach((p, i) => { const vol = (s.volumes || [])[i] || 0; v += vol; pv += p * vol; });
      // Volume-weighted median: unlike the averages, one absurd trade cannot move it.
      const pts = (s.prices || []).map((p, i) => [p, (s.volumes || [])[i] || 0]).filter((x) => x[1] > 0).sort((a, b) => a[0] - b[0]);
      let med7 = 0, acc = 0;
      for (const [p, vol] of pts) { acc += vol; if (acc >= v / 2) { med7 = p; break; } }
      return [s.itemId, { vol7: s.tradeVolume || 0, avg7: v ? pv / v : 0, med7, last: s.lastTradeTimestamp, prices: s.prices || [] }];
    }));
  } catch (e) { D.summaryError = e.message; }
};

IC.loadProfile = async function (name, force) {
  const D = IC.data;
  D.profile = null; D.ranks = null; IC.levels = null;
  if (!name) return null;
  const p = await IC.api('/Player/profile/' + encodeURIComponent(name), { ttl: 2 * MIN, force });
  D.profile = p;
  IC.computeLevels();
  IC.buffs.see(p);
  return p;
};
IC.computeLevels = function () {
  const p = IC.data.profile; if (!p) { IC.levels = null; return; }
  const over = IC.store.get('levels.' + p.username.toLowerCase(), {});
  IC.levels = {}; IC.xp = {};
  for (const s of IC.SKILLS) {
    const xp = (p.skillExperiences || {})[s] || 0;
    IC.xp[s] = xp;
    IC.levels[s] = over[s] || IC.levelForXp(xp);
  }
};
IC.totalLevel = () => IC.levels ? IC.SKILLS.reduce((a, s) => a + IC.levels[s], 0) : 0;

// ---------- Local market upgrades ----------
// Profile key -> game-data upgrade Type. The first seven follow the enum order; the rest were matched by cost and item.
IC.UPGRADE_KEYS = { 0: 'housing', 1: 'keepItSpacious', 2: 'theLumberjack', 3: 'theFisherman', 4: 'autoEating', 5: 'autoLooting', 6: 'offlineProgress', 8: 'farmingTrickery', 9: 'powerForager', 10: 'smeltingMagic', 11: 'mostEfficientFisherman', 12: 'plankBargain', 13: 'ammo-saver', 15: 'monsterHunter', 24: 'teamwork',
  25: 'bossSlayer', 26: 'toolbeltUpgrade', 27: 'lazyRaider', 28: 'ancientWisdom', 29: 'masterCrafter', 34: 'extraLoadouts', 36: 'kronosWho?', 39: 'keepItBurning', 40: 'betterSkinner', 41: 'betterFisherman', 42: 'betterLumberjack', 43: 'arrowCrafter', 44: 'delicateManufacturing', 45: 'responsibleDrinking', 46: 'lastNegotiation',
  47: 'showUsTheMoney', 48: 'pickyEater', 49: 'prestigiousWoodworking', 50: 'gettingInSync', 53: 'upgrade_bounty_hunter', 55: 'upgrade_bloodmoon_preparation', 56: 'upgrade_bloodmoon_exterminator', 57: 'upgrade_bloodmoon_fisherman', 58: 'upgrade_bloodmoon_helmet_upgrade',
  60: 'upgrade_pet_here_fishy_fishy', 61: 'upgrade_pet_theyre_not_rocks_theyre_minerals', 62: 'upgrade_pet_whos_a_good_boy', 63: 'upgrade_pet_how_to_train_your_demon_pet', 64: 'upgrade_principles_of_combat', 66: 'upgrade_loadouts_combat', 69: 'theTaskmaster' };
// What each upgrade does (wiki wording), for the editor in Settings. used: the calculators apply it. v: the tier's number.
IC.UPGRADE_INFO = {
  housing: { group: 'Skilling', used: 1, per: 5, fx: (v) => `+${v}% skilling XP` },
  toolbeltUpgrade: { group: 'Skilling', used: 1, label: 'Toolbelt', fx: (v) => `Tools up to tier ${v} work from the belt, so a Guardian tool in hand keeps the tool's speed` },
  theFisherman: { group: 'Skilling', used: 1, per: 20, fx: (v) => `${v}% chance to double caught fish` },
  theLumberjack: { group: 'Skilling', used: 1, per: 20, fx: (v) => `${v}% chance to double chopped logs` },
  powerForager: { group: 'Skilling', used: 1, per: 10, fx: (v) => `${v}% chance to double foraged loot` },
  farmingTrickery: { group: 'Skilling', used: 1, per: 10, fx: (v) => `${v}% chance to save your seeds` },
  plankBargain: { group: 'Skilling', used: 1, per: 30, fx: (v) => `Carpentry gold cost down ${v}%` },
  smeltingMagic: { group: 'Skilling', used: 1, per: 10, fx: (v) => `${v}% chance that a smelt uses up none of its inputs (not Astronomical or Otherworldly)` },
  mostEfficientFisherman: { group: 'Skilling', used: 1, per: 10, fx: (v) => `${v}% of caught fish are cooked for you (needs the Cooking level; can be switched off in game)` },
  betterFisherman: { group: 'Skilling', used: 1, per: 25, fx: (v) => `${v}% XP for the extra fish from The fisherman` },
  betterLumberjack: { group: 'Skilling', used: 1, per: 25, fx: (v) => `${v}% XP for the extra logs from The lumberjack` },
  arrowCrafter: { group: 'Skilling', used: 1, per: 10, fx: (v) => `${v}% more arrows per craft` },
  delicateManufacturing: { group: 'Skilling', used: 1, per: 20, fx: () => '20% less flax for non-astronomical fabrics' },
  prestigiousWoodworking: { group: 'Skilling', used: 1, per: 10, fx: (v) => `${v}% more gold for planks and heartwood sold to the game` },
  'ammo-saver': { group: 'Combat', used: 1, label: 'Ammo saver', per: 15, fx: (v) => `${v}% chance to save the arrow on a shot` },
  monsterHunter: { group: 'Combat', used: 1, per: 20, fx: (v) => `${v}% more damage to clan quest monsters` },
  upgrade_bounty_hunter: { group: 'Combat', used: 1, per: 10, fx: (v) => `+${v}% offensive stats against your Exterminating assignment` },
  upgrade_principles_of_combat: { group: 'Combat', used: 1, per: 5, fx: (v) => `Minimum hit of ${v}% of your max hit` },
  upgrade_bloodmoon_exterminator: { group: 'Combat', used: 1, per: 10, fx: (v) => `+${v}% Exterminating XP` },
  betterSkinner: { group: 'Combat', used: 1, fx: () => 'Leather drops in combat are doubled' },
  autoEating: { group: 'Combat', used: 1, fx: () => 'Eats for you in combat (Food tab advice)' },
  pickyEater: { group: 'Combat', used: 1, fx: () => 'Eats the food closest to your missing health (Food tab advice)' },
  keepItBurning: { group: 'Combat', used: 1, fx: () => 'Cooks meat dropped in combat (Food tab advice)' },
  offlineProgress: { group: 'General', used: 1, per: 1, fx: (v) => `+${v} hours of offline progress` },
  teamwork: { group: 'Combat', per: 8, fx: (v) => `${v}% bonus XP in group combat` },
  showUsTheMoney: { group: 'Combat', per: 25, fx: (v) => `${v}% chance another team member also gets boss loot` },
  'kronosWho?': { group: 'Combat', label: 'Kronos who?' },
  responsibleDrinking: { group: 'General', per: 10, fx: (v) => `Potions last ${v}% longer` },
  lastNegotiation: { group: 'General', used: true, fx: () => 'Permanent Potion of negotiation effect: the game shop pays more' },
  gettingInSync: { group: 'General', per: 10, fx: (v) => `${v}% more XP from clan skilling events` },
  ancientWisdom: { group: 'Skilling', fx: () => 'Read several Enchantment scrolls at once' },
  masterCrafter: { group: 'Skilling', fx: () => 'Break gemstones for Crafting XP' },
  upgrade_bloodmoon_fisherman: { group: 'Skilling', label: 'Bloodmoon fishing' },
  upgrade_loadouts_combat: { group: 'Combat', label: 'Combat loadouts' },
  upgrade_bloodmoon_helmet_upgrade: { group: 'Combat', label: 'Power of the moon' },
  upgrade_pet_here_fishy_fishy: { group: 'Pets', label: 'Here, fishie, fishie!' },
  upgrade_pet_theyre_not_rocks_theyre_minerals: { group: 'Pets', label: "They're not rocks, they're minerals!" },
  upgrade_pet_whos_a_good_boy: { group: 'Pets', label: "Who's a good boy?" },
  upgrade_pet_how_to_train_your_demon_pet: { group: 'Pets', label: 'How to train your demon pet' },
};
IC.upLabel = (key) => (IC.UPGRADE_INFO[key] || {}).label || IC.pretty(key.replace(/^upgrade_/, '')).replace(/ ([A-Z])/g, (m, c) => ' ' + c.toLowerCase());
IC.upDef = function (key) {
  const type = Object.keys(IC.UPGRADE_KEYS).find((t) => IC.UPGRADE_KEYS[t] === key);
  return type == null || !IC.data.game ? null : IC.data.game.upgrades.find((u) => u.type === +type) || null;
};
// Highest tier there is, or null when it can be bought without limit (inventory space).
IC.upMax = function (key) { const d = IC.upDef(key); if (!d) return 1; return d.bulk && !d.tiers ? null : Math.max(d.tiers || 1, 1); };
// Tier the game's servers report for the loaded character.
IC.upOwned = (key) => ((IC.data.profile || {}).upgrades || {})[key] || 0;
// The player's own corrections, kept per character: { key: tier }. They win over what the API reports.
IC.upStoreKey = () => 'upgrades.' + (IC.data.profile ? IC.data.profile.username.toLowerCase() : '_none');
IC.upOverrides = () => IC.store.get(IC.upStoreKey(), {});
IC.upSet = function (key, tier) {
  const o = IC.upOverrides();
  if (tier == null || tier === IC.upOwned(key)) delete o[key]; else o[key] = tier;
  IC.store.set(IC.upStoreKey(), o);
};
// Tier every calculator works with: the correction if there is one, else what the game reports.
IC.upTier = function (key) { const o = IC.upOverrides(); return o[key] != null ? o[key] : IC.upOwned(key); };
// The number behind a tier (usually a percentage), 0 when not owned. per: value per tier when the game data lists none.
IC.upVal = function (key, per, tier) {
  const t = tier == null ? IC.upTier(key) : tier; if (!(t > 0)) return 0;
  const d = IC.upDef(key), vals = (d && d.values) || [];
  if (per == null) per = (IC.UPGRADE_INFO[key] || {}).per || 0;
  return vals.length ? vals[Math.min(t, vals.length) - 1] || 0 : per * t;
};
// Short list of the skilling upgrades in force, for the notes under the tables.
IC.upSummary = function () {
  return Object.keys(IC.UPGRADE_INFO).filter((k) => IC.UPGRADE_INFO[k].group === 'Skilling' && IC.UPGRADE_INFO[k].used && IC.upTier(k) > 0)
    .map((k) => `${IC.upLabel(k)}${IC.upMax(k) > 1 ? ' ' + IC.upTier(k) : ''}${k in IC.upOverrides() ? ' (set by you)' : ''}`);
};

// ---------- names ----------
IC.itemName = function (id) {
  if (id === IC.GOLD) return 'Gold';
  const m = IC.data.names && IC.data.names.get(id);
  // About a third of items have no English name in the API and come back as their raw key.
  if (m && m.name) return m.name === m.nameLocKey || m.name.includes('_') ? IC.pretty(m.name) : m.name;
  const it = IC.data.game && IC.data.game.items[id];
  return it ? IC.pretty(it.key) : 'Item #' + id;
};
IC.taskName = (t) => (t.mainOut != null ? IC.itemName(t.mainOut) : IC.pretty(t.key));

// ---------- game mode ----------
// Ironman and group ironman characters cannot buy from or list on the player market (wiki: Ironman, Group Ironman), so
// for them everything is valued at what the game shop pays and nothing can be bought except from the game shop.
// The API reports each character's mode (profile gameMode: "default", "ironman", "groupIronman"); the player can
// overrule it per character under Settings: 'auto' (follow the game), 'on' or 'off'.
IC.ironKey = () => 'ironman.' + (IC.data.profile ? IC.data.profile.username.toLowerCase() : '_none');
IC.ironSetting = () => IC.store.get(IC.ironKey(), 'auto');
IC.ironByGame = () => /iron/i.test((IC.data.profile || {}).gameMode || '');
IC.ironman = function () { const s = IC.ironSetting(); return s === 'on' || (s !== 'off' && IC.ironByGame()); };

// ---------- pricing ----------
IC.taxMult = () => 1 - ((IC.data.game && IC.data.game.settings.tax) || 1) / 100;
// What the game shop pays for one unit, 0 when it will not take the item. From the game's own code: base value, times
// the clan upgrade An offer they can't refuse, times the Potion of negotiation effect when Last negotiation makes it
// permanent, times Prestigious woodworking for planks and heartwood (always its first tier's value).
IC.shopValue = function (id) {
  const g = IC.data.game, it = g.items[id];
  if (!it || it.noShop || !(it.base > 0)) return 0;
  let v = it.base;
  if (IC.settings.offerRefuse) v *= 1.1;
  if (IC.upTier('lastNegotiation') > 0 || IC.buffs.potion('negotiation')) v *= 1 + (g.settings.potion.potion_of_negotiation || 5) / 100;
  if (/plank|heartwood/.test(it.key) && IC.upTier('prestigiousWoodworking') > 0) v *= 1 + IC.upVal('prestigiousWoodworking', 10, 1) / 100;
  return v;
};
// What it costs to acquire one unit right now (cheapest of market listing and gold shop). An ironman has only the gold shop.
IC.buyCost = function (id) {
  if (id === IC.GOLD) return 1;
  const p = IC.data.prices.get(id), shop = IC.data.game.shop[id];
  if (IC.ironman()) return shop || null;
  let best = null;
  if (p && p.lowestSellPrice > 0) best = p.lowestSellPrice;
  if (shop && (best == null || shop < best)) best = shop;
  if (best == null && p && p.dailyAveragePrice > 0) best = p.dailyAveragePrice;
  if (best == null) { const s = IC.data.summary.get(id); if (s && s.avg7 > 0) best = s.avg7; }
  return best;
};
// What using up one unit costs. Normally the price to buy it. An ironman cannot buy on the market: an item the gold shop
// sells costs its shop price, anything else is made or gathered, and using it costs what the game shop would have paid
// for it (nothing, when the shop will not take it).
IC.useCost = function (id) { const c = IC.buyCost(id); return c == null && IC.ironman() ? IC.shopValue(id) : c; };
// Words for where IC.useCost's figure comes from.
IC.costWord = () => (IC.ironman() ? 'what the game shop would pay for it' : 'the cheapest current offer');
// What one unit is worth when sold. Returns { value, src } or null when nothing is known.
IC.sellValue = function (id, mode) {
  if (id === IC.GOLD) return { value: 1, src: 'gold' };
  mode = mode || IC.settings.sellMode;
  const it = IC.data.game.items[id], p = IC.data.prices.get(id), s = IC.data.summary.get(id);
  const shop = IC.shopValue(id);
  let market = 0;
  if (it && !it.noTrade && !IC.ironman()) {
    if (mode === 'instant') market = p ? p.highestBuyPrice || 0 : 0;
    else if (mode === 'list') market = p ? p.lowestSellPrice || p.dailyAveragePrice || 0 : 0;
    else if (mode === 'avg') {
      market = (p && p.dailyAveragePrice) || (s && s.avg7) || (p && p.lowestSellPrice) || 0;
      // A single outlier trade can inflate the averages a thousandfold; fall back to the 7-day median then.
      if (s && s.med7 > 0 && market > s.med7 * 3) market = s.med7;
    }
  }
  const net = market * IC.taxMult();
  if (mode === 'shop' || shop >= net) return shop > 0 ? { value: shop, src: 'shop' } : (net > 0 ? { value: net, src: 'market' } : null);
  return net > 0 ? { value: net, src: 'market' } : null;
};
IC.vol7 = (id) => { const s = IC.data.summary.get(id); return s ? s.vol7 : 0; };

// ---------- task maths ----------
IC.canDo = function (task) {
  if (!IC.levels) return { ok: true, missing: [] };
  const missing = task.reqs.filter((r) => r.skill && (IC.levels[r.skill] || 1) < r.level);
  return { ok: !missing.length, missing };
};
// Plundering success chance (0..1), or null for tasks that cannot fail.
// Fitted to in-game values: base + (100% - base) × average of level/cap over the task's advantage skills.
IC.successChance = function (task) {
  if (task.baseSuccess == null) return null;
  if (!IC.levels || !task.adv.length) return Math.min(1, task.baseSuccess + (IC.settings.groupEffort ? 0.10 : 0));
  const f = task.adv.reduce((a, x) => a + Math.min(IC.levels[x.skill] || 1, x.cap) / x.cap, 0) / task.adv.length;
  // Group effort (clan upgrade) adds flat percentage points; the game caps the total at 100%.
  return Math.min(1, task.baseSuccess + (1 - task.baseSuccess) * f + (IC.settings.groupEffort ? 0.10 : 0));
};
// A task's outputs and inputs once the character's Local market upgrades are applied (see IC.upTier). Returns
// { out, costs, xp (multiplier), notes }. Rules read from the game client: the doubling upgrades act on the task's main
// item; Smelting magic saves the whole cost of a smelt; Plank bargain's factor is rounded to one decimal and the gold
// rounded up; Delicate manufacturing is a fixed 20%; Arrow crafter's output is rounded; Most efficient fisherman cooks
// its share of the catch, doubles included. Values per tier come from the game data, with the wiki's as a fallback.
IC.taskFx = function (task) {
  const items = IC.data.game.items, key = (id) => (items[id] || {}).key || '', notes = [];
  let out = task.out, costs = task.costs, xp = 1;
  const main = (f) => { out = out.map((o) => (o.id === task.mainOut && o.chance == null ? Object.assign({}, o, { amt: o.amt * f }) : o)); };
  const cut = (test, f) => { costs = costs.map((c) => (test(c) ? Object.assign({}, c, { amt: c.amt * f }) : c)); };
  const dbl = { fishing: ['theFisherman', 'betterFisherman'], woodcutting: ['theLumberjack', 'betterLumberjack'], foraging: ['powerForager', null] }[task.skill];
  if (dbl) {
    const p = IC.upVal(dbl[0], 20);
    if (p) {
      main(1 + p / 100); notes.push(`${IC.upLabel(dbl[0])}: ${p}% chance of a double`);
      // The doubled item gives no XP by itself; the "Better" upgrade adds a quarter of it back.
      if (dbl[1] && IC.upTier(dbl[1]) > 0) { const v = IC.upVal(dbl[1], 25); xp *= 1 + (p / 100) * (v / 100); notes.push(`${IC.upLabel(dbl[1])}: ${v}% XP for the extra one`); }
    }
  }
  if (task.sub === 'crafting_ammunition') { const p = IC.upVal('arrowCrafter', 10); if (p) { out = out.map((o) => (o.id === task.mainOut && o.chance == null ? Object.assign({}, o, { amt: Math.round(o.amt * (1 + p / 100)) }) : o)); notes.push(`Arrow crafter: ${p}% more arrows`); } }
  // Gear and clan buffs picked in the buffs panel (IC.buffs). Doubles from different kinds of source multiply (game code).
  const G = IC.buffs.gear(task.skill), gather = IC.buffs.GATHER.includes(task.skill), special = /astronomical|otherworldly/.test(task.key);
  if (G.gloves && !(task.skill === 'smithing' && special)) {
    // Wiki: 5% chance to double your loot, no XP for the extra. Plundering has no main item, so its whole haul is scaled.
    if (task.baseSuccess != null) out = out.map((o) => Object.assign({}, o, { amt: o.amt * (1 + G.gloves / 100) })); else main(1 + G.gloves / 100);
    notes.push(`${IC.skillName(task.skill)} gloves: ${G.gloves}% chance of a double`);
  }
  if (gather && IC.buffs.clan('dbl')) { main(1.2); notes.push('Double Gathering clan buff: 20% chance of a double'); }
  // Potion of trickery (wiki): 25% chance to also be paid the gathered item's plain sell price, doubles included, without
  // any shop price boost and not for the Guardian tools' extras.
  if (gather && task.mainOut != null && IC.buffs.potion('trickery')) {
    const got = out.find((o) => o.id === task.mainOut && o.chance == null), base = (items[task.mainOut] || {}).base || 0, c = IC.data.game.settings.potionChance.potion_of_trickery || 25;
    if (got && base > 0) { out = out.concat([{ id: IC.GOLD, amt: got.amt * base * c / 100 }]); notes.push(`Potion of trickery: ${c}% chance of ${base} gold on top`); }
  }
  if (task.skill === 'fishing' && task.mainOut != null) {
    const p = IC.upVal('mostEfficientFisherman', 10);
    const cook = p ? IC.data.game.tasks.find((t) => t.skill === 'cooking' && t.mainOut != null && t.costs.length === 1 && t.costs[0].id === task.mainOut && t.costs[0].amt === 1) : null;
    if (cook && IC.canDo(cook).ok) {
      const raw = out.find((o) => o.id === task.mainOut && o.chance == null);
      if (raw) { out = out.map((o) => (o === raw ? Object.assign({}, o, { amt: o.amt * (1 - p / 100) }) : o)).concat([{ id: cook.mainOut, amt: raw.amt * p / 100 }]); notes.push(`Most efficient fisherman: ${p}% of the catch comes out cooked`); }
    }
  }
  if (task.skill === 'farming') { const p = IC.upVal('farmingTrickery', 10); if (p && costs.some((c) => /seed/.test(key(c.id)))) { cut((c) => /seed/.test(key(c.id)), 1 - p / 100); notes.push(`Farming trickery: ${p}% of seeds saved`); } }
  if (task.sub === 'smelting' && !/^(astronomical|otherworldly)_/.test(task.key)) { const p = IC.upVal('smeltingMagic', 10); if (p) { cut(() => true, 1 - p / 100); notes.push(`Smelting magic: ${p}% of smelts use up nothing`); } }
  if (task.skill === 'carpentry') { const p = IC.upVal('plankBargain', 30); if (p && costs.some((c) => c.id === IC.GOLD)) { costs = costs.map((c) => (c.id === IC.GOLD ? Object.assign({}, c, { amt: Math.ceil(Math.round((1 - Math.min(p, 100) / 100) * 10) / 10 * c.amt) }) : c)); notes.push(`Plank bargain: gold cost down ${p}%`); } }
  if (task.sub === 'crafting_fabric' && !/^astronomical_/.test(task.key)) { const p = IC.upTier('delicateManufacturing') > 0 ? 20 : 0; if (p) { cut((c) => /flax/.test(key(c.id)), 1 - p / 100); notes.push(`Delicate manufacturing: ${p}% less flax`); } }
  // Guardian tools (wiki and game data): the lamp gives coal on the six best ores, the mallet a plank of the log being cut
  // (a third as often for Ignis), the brewing spoon cuts every ingredient, rounded to a whole number as the game does.
  if (G.guardian) {
    const pc = G.guardian;
    if (task.skill === 'mining' && /^(gold|platinum|meteorite|diamond|titanium|obsidian)_ore$/.test(task.key)) { const coal = items.findIndex((i) => i && i.key === 'coal_ore'); if (coal >= 0) { out = out.concat([{ id: coal, amt: pc / 100 }]); notes.push(`Guardian's lamp: ${pc}% chance of a coal`); } }
    if (task.skill === 'woodcutting' && task.mainOut != null) {
      const plank = IC.data.game.tasks.find((t) => t.sub === 'planks' && t.mainOut != null && t.costs.some((c) => c.id === task.mainOut));
      const p = plank && /ignis/.test(task.key) ? pc / 3 : pc;
      if (plank) { out = out.concat([{ id: plank.mainOut, amt: p / 100 }]); notes.push(`Guardian's mallet: ${fmt.dec(p, 1)}% chance of a plank`); }
    }
    if (task.skill === 'brewing' && costs.length) { costs = costs.map((c) => Object.assign({}, c, { amt: IC.roundEven(c.amt * (1 - pc / 100)) })); notes.push(`Guardian's brewing spoon: ${pc}% fewer ingredients`); }
  }
  // Potion of forgery (wiki): 10% chance to save the bars when smithing, not Astronomical or Otherworldly ones.
  if (task.skill === 'smithing' && task.sub !== 'smelting' && IC.buffs.potion('forgery')) {
    const c = IC.data.game.settings.potionChance.potion_of_forgery || 10, bar = (x) => /_bar$/.test(key(x.id)) && !/^(astronomical|otherworldly)_/.test(key(x.id));
    if (costs.some(bar)) { cut(bar, 1 - c / 100); notes.push(`Potion of forgery: ${c}% of bars saved`); }
  }
  const cons = G.cons; if (cons) notes.push(`Consumable: +${cons}% XP`);
  return { out, costs, xp, notes };
};
// Real time of one action in ms (game code): the speed boost shortens the action, time = BaseTime × (1 − speed%),
// truncated to whole ms, and never under 20% of the base time. Double the actions therefore needs 50% speed, not 100%.
IC.SPEED_CAP = 80;
// The speed % is the sum of everything picked in the buffs panel for the task's skill (IC.buffs.speed). The clan upgrade
// Gatherers is not part of that sum: it cuts the time that is left by its own 5%, for the four gathering skills.
IC.taskTime = function (task) {
  const s = Math.max(0, IC.buffs.speed(task.skill).total);
  let t = Math.trunc(task.time * (100 - s) / 100 + 1e-9);
  if (IC.buffs.clan('gatherers') && IC.buffs.GATHER.includes(task.skill)) t = Math.trunc(t * (100 - IC.data.game.settings.gatherers) / 100 + 1e-9);
  return Math.max(t, Math.trunc(task.time * (100 - IC.SPEED_CAP) / 100 + 1e-9), 1);
};
// Round half to even, as the game's Math.Round does.
IC.roundEven = (x) => { const r = Math.round(x); return Math.abs(x % 1) === 0.5 && r % 2 ? r - 1 : r; };
IC.calcTask = function (task, mode) {
  const S = IC.settings, base = task;
  const fx = IC.taskFx(task);
  task = Object.assign({}, base, { out: fx.out, costs: fx.costs, xp: base.xp * fx.xp });
  const success = IC.successChance(task);
  const perHr = HOUR / IC.taskTime(base);
  // A failed plunder gives no experience (the game only awards it on success).
  const xpm = IC.buffs.xpMult(base.skill);
  const xpHr = task.xp * perHr * xpm * (success == null ? 1 : success);
  let cost = 0, rev = 0, unknownIn = false, unknownOut = false, shopSold = false, minVolRatio = Infinity;
  for (const c of task.costs) {
    const price = IC.useCost(c.id);
    if (price == null) unknownIn = true; else cost += price * c.amt;
  }
  for (const o of task.out) {
    const v = IC.sellValue(o.id, mode);
    if (!v) { if (o.id === task.mainOut) unknownOut = true; continue; }
    rev += v.value * o.amt * (o.gated ? success : 1);
    if (v.src === 'shop') shopSold = true;
    if (v.src === 'market' && o.id === task.mainOut) minVolRatio = Math.min(minVolRatio, IC.vol7(o.id) / (o.amt * perHr * 24));
  }
  const known = !unknownIn && !unknownOut;
  const profit = rev - cost;
  return {
    out: fx.out, costs: fx.costs, xpEach: task.xp, xpMult: xpm, ups: fx.notes, perHr, xpHr, costHr: cost * perHr, revHr: rev * perHr, profitHr: known ? profit * perHr : null, profitPer: known ? profit : null,
    goldPerXp: known && task.xp > 0 && success !== 0 ? profit / (task.xp * xpm * (success == null ? 1 : success)) : null,
    unknownIn, unknownOut, shopSold, success,
    // "thin": the whole market trades less of this in a week than you would make in a day
    thin: minVolRatio < 1, vol7: task.mainOut != null ? IC.vol7(task.mainOut) : null,
    can: IC.canDo(base),
  };
};
IC.allTaskRows = function (mode) { return IC.data.game.tasks.map((t) => Object.assign({ task: t }, IC.calcTask(t, mode))); };

// A monster's drop table as this character gets it: Better skinner doubles leather drops.
IC.combatLoot = function (m) {
  if (!(IC.upTier('betterSkinner') > 0)) return m.loot;
  const items = IC.data.game.items;
  return m.loot.map((l) => (/(^|_)leather$/.test((items[l.id] || {}).key || '') ? Object.assign({}, l, { min: l.min * 2, max: l.max * 2, avg: l.avg * 2 }) : l));
};
// Expected sale value of a loot table per roll.
IC.lootValue = function (loot, mode) {
  let gold = 0, items = 0;
  for (const l of loot) {
    if (l.id === IC.GOLD) { gold += l.chance * l.avg; continue; }
    const v = IC.sellValue(l.id, mode);
    if (v) items += l.chance * l.avg * v.value;
  }
  return { gold, items, total: gold + items };
};
