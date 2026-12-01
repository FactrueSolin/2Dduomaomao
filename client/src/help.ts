import {
  COMBAT_SKILLS,
  FUNCTION_KEYS,
  NOTRAIL_SKILL,
  RULES,
  SEEKER_SKILL,
  type CombatSkill,
} from '@hideseek/shared';

const sec = (ms: number): string => `${ms / 1000}s`;

/** Extra play advice per combat skill, shown under the auto-derived summary. */
const SKILL_NOTES: Record<CombatSkill, string> = {
  blind: '优先级高于「众神之父赐我视野」：追击者被致盲期间，即使发动该技能也看不到更多。',
  haste: '加速期间痕迹照常留下，配合走位拉开距离。',
  slow: '命中后追击者比你还慢，趁机转点。',
  blink: '地图上的金色小点预览落点。',
  bond: '技能键只有在范围内有队友时才能使用。',
};

/**
 * Player-facing how-to-play guide, opened from the header (游戏说明).
 * Numbers and key labels derive from RULES / FUNCTION_KEYS / the skill catalog
 * so tuning changes flow here automatically; prose and structure must be
 * updated by hand whenever gameplay changes — see the 游戏说明页 rule in AGENT.md.
 */
export function renderHelp(el: HTMLElement): void {
  const attack = FUNCTION_KEYS.attack.label;
  const skill = FUNCTION_KEYS.escape.label;
  const special = FUNCTION_KEYS.special.label;
  const speedEdge = Math.round((RULES.seekerSpeed / RULES.hiderSpeed - 1) * 100);

  const combatCards = (Object.keys(COMBAT_SKILLS) as CombatSkill[])
    .map((kind) => {
      const def = COMBAT_SKILLS[kind];
      return `
        <div class="border border-gray-200 rounded-xl p-4">
          <div class="font-semibold mb-1">${def.name} · 逃跑者进攻技能</div>
          <p class="text-sm text-gray-600 leading-relaxed">
            ${def.summary}。冷却 ${sec(def.cooldownMs)}。${SKILL_NOTES[kind]}
          </p>
        </div>`;
    })
    .join('');

  el.innerHTML = `
  <div class="flex flex-col gap-5">
    <section>
      <h3 class="text-base font-semibold mb-1.5">快速上手</h3>
      <p class="text-sm text-gray-600 leading-relaxed">
        输入昵称和房间号加入房间，或点「创建房间」后把邀请链接发给朋友。
        至少 2 人后由房主点「开始游戏」：系统随机选 1 名追击者，其余玩家都是逃跑者。
        每名逃跑者常驻「无痕」（${skill}），并在开局随机抽取一种进攻技能（${attack}，同局不重复），
        游戏内名字显示为「玩家名·进攻技能名」。
      </p>
    </section>

    <section>
      <h3 class="text-base font-semibold mb-1.5">操作方式</h3>
      <ul class="flex flex-col gap-2 text-sm text-gray-600 list-none">
        <li class="flex items-start gap-2">
          <span class="flex gap-1 shrink-0 pt-0.5"><kbd class="keycap">W</kbd><kbd class="keycap">A</kbd><kbd class="keycap">S</kbd><kbd class="keycap">D</kbd></span>
          <span>移动（方向键也可以）。移动有加速度，松手会滑行一小段。</span>
        </li>
        <li class="flex items-start gap-2">
          <kbd class="keycap shrink-0 mt-0.5">${attack}</kbd>
          <span>攻击槽 — 追击者捕捉：靠近逃跑者且视线通畅时捕捉键亮红光，按下即可抓住对方；逃跑者发动本局随机抽到的进攻技能（见下）。</span>
        </li>
        <li class="flex items-start gap-2">
          <kbd class="keycap shrink-0 mt-0.5">${skill}</kbd>
          <span>技能槽 — 逃跑者「无痕」（人人常驻）/ 追击者「${SEEKER_SKILL.name}」，见下方技能说明。</span>
        </li>
        <li class="flex items-start gap-2">
          <kbd class="keycap shrink-0 mt-0.5">${special}</kbd>
          <span>特殊预留槽 — 暂未绑定技能。</span>
        </li>
      </ul>
    </section>

    <section>
      <h3 class="text-base font-semibold mb-1.5">角色与目标</h3>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="border border-red-200 bg-red-50 rounded-xl p-4">
          <div class="font-semibold text-red-600 mb-1">追击者（红）</div>
          <p class="text-sm text-gray-600 leading-relaxed">
            在时间耗尽前抓住所有逃跑者。移动比逃跑者快 ${speedEdge}%；视野只被墙遮挡、没有距离上限——视线通畅的地方多远都看得见。
            靠近逃跑者 ${RULES.captureDistance}px 内且视线通畅时捕捉键亮起，按 ${attack} 捕捉。
          </p>
        </div>
        <div class="border border-emerald-200 bg-emerald-50 rounded-xl p-4">
          <div class="font-semibold text-emerald-600 mb-1">逃跑者（绿）</div>
          <p class="text-sm text-gray-600 leading-relaxed">
            活到回合时间结束即获胜。画面上的薄雾与追击者的盲区一致：全亮区域是追击者此刻能看到你的地方，薄雾区域暂时安全。
            移动会留下最近 ${sec(RULES.trailDurationMs)} 的痕迹，追击者看得见。常驻「无痕」（${skill}）+ 开局随机进攻技能（${attack}）。
          </p>
        </div>
      </div>
    </section>

    <section>
      <h3 class="text-base font-semibold mb-1.5">技能</h3>
      <p class="text-sm text-gray-600 mb-2">按 ${skill} 发动常驻技能；逃跑者的进攻技能按 ${attack} 发动，开局随机抽取一种。</p>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="border border-emerald-200 rounded-xl p-4">
          <div class="font-semibold mb-1">${NOTRAIL_SKILL.name} · 逃跑者常驻（${skill}）</div>
          <p class="text-sm text-gray-600 leading-relaxed">
            ${NOTRAIL_SKILL.summary}。冷却 ${sec(NOTRAIL_SKILL.cooldownMs)}。被痕迹盯上时用它甩掉追击者。
          </p>
        </div>
        <div class="border border-red-200 rounded-xl p-4">
          <div class="font-semibold mb-1">${SEEKER_SKILL.name} · 追击者（${skill}）</div>
          <p class="text-sm text-gray-600 leading-relaxed">
            ${SEEKER_SKILL.summary}；冷却 ${sec(SEEKER_SKILL.cooldownMs)}。
            扩/缩是平滑动画，不会丢失位置感。被致盲期间该技能无效（致盲优先）。
          </p>
        </div>
        ${combatCards}
      </div>
    </section>

    <section>
      <h3 class="text-base font-semibold mb-1.5">回合流程</h3>
      <ul class="text-sm text-gray-600 leading-relaxed flex flex-col gap-1.5 list-disc pl-5">
        <li>出生点每局随机重新抽取：追击者与逃跑者都出现在地图上的随机位置，每名逃跑者的出生点与追击者距离大于 ${RULES.minSpawnDistancePx}px（10× 捕捉范围），逃跑者之间不限距离。</li>
        <li>开局有 ${sec(RULES.startCountdownMs)} 大字倒计时，倒计时期间锁定移动；倒计时下方会介绍你本局的技能（常驻无痕 + 随机进攻技能）及其作用。</li>
        <li>每回合 ${sec(RULES.roundDurationMs)}：抓完所有逃跑者则追击者胜；时间到仍有逃跑者存活则逃跑者胜。</li>
        <li>开局与「再来一局」仅房主可点，其他成员等待房主开始；「返回大厅」任何成员都可点。</li>
        <li>掉线后席位保留 ${sec(RULES.reconnectGraceMs)}，客户端自动重连，恢复同一角色、技能与位置。</li>
      </ul>
    </section>
  </div>`;
}
