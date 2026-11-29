import { FUNCTION_KEYS, RULES } from '@hideseek/shared';

const sec = (ms: number): string => `${ms / 1000}s`;

/**
 * Player-facing how-to-play guide, opened from the header (游戏说明).
 * Numbers and key labels derive from RULES / FUNCTION_KEYS so tuning changes
 * flow here automatically; prose and structure must be updated by hand
 * whenever gameplay changes — see the 游戏说明页 rule in AGENT.md.
 */
export function renderHelp(el: HTMLElement): void {
  const attack = FUNCTION_KEYS.attack.label;
  const skill = FUNCTION_KEYS.escape.label;
  const special = FUNCTION_KEYS.special.label;
  const speedEdge = Math.round((RULES.seekerSpeed / RULES.hiderSpeed - 1) * 100);

  el.innerHTML = `
  <div class="flex flex-col gap-5">
    <section>
      <h3 class="text-base font-semibold mb-1.5">快速上手</h3>
      <p class="text-sm text-gray-600 leading-relaxed">
        输入昵称和房间号加入房间，或点「创建房间」后把邀请链接发给朋友。
        至少 2 人后由房主点「开始游戏」：系统随机选 1 名追击者，其余玩家都是逃跑者。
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
          <span>攻击槽 — 追击者捕捉：靠近逃跑者且视线通畅时捕捉键亮红光，按下即可抓住对方。</span>
        </li>
        <li class="flex items-start gap-2">
          <kbd class="keycap shrink-0 mt-0.5">${skill}</kbd>
          <span>技能槽 — 逃跑者「无痕」/ 追击者「鹰眼」，见下方技能说明。</span>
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
            移动会留下最近 ${sec(RULES.trailDurationMs)} 的痕迹，追击者看得见。
          </p>
        </div>
      </div>
    </section>

    <section>
      <h3 class="text-base font-semibold mb-1.5">技能（按 ${skill}）</h3>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div class="border border-gray-200 rounded-xl p-4">
          <div class="font-semibold mb-1">无痕 · 逃跑者</div>
          <p class="text-sm text-gray-600 leading-relaxed">
            发动后 ${sec(RULES.hiderSkillDurationMs)} 内不留新痕迹，冷却 ${sec(RULES.hiderSkillCooldownMs)}。技能前后的痕迹段会断开，不会跨过缺口连线。
            被痕迹盯上时用它甩掉追击者。
          </p>
        </div>
        <div class="border border-gray-200 rounded-xl p-4">
          <div class="font-semibold mb-1">鹰眼 · 追击者</div>
          <p class="text-sm text-gray-600 leading-relaxed">
            发动后 ${sec(RULES.seekerSkillDurationMs)} 内清除所有迷雾，镜头拉远 ×${RULES.seekerSkillZoomMult}，一次看清大块地图（含墙后）；冷却 ${sec(RULES.seekerSkillCooldownMs)}。
            扩/缩是平滑动画，不会丢失位置感。
          </p>
        </div>
      </div>
    </section>

    <section>
      <h3 class="text-base font-semibold mb-1.5">回合流程</h3>
      <ul class="text-sm text-gray-600 leading-relaxed flex flex-col gap-1.5 list-disc pl-5">
        <li>开局有 ${sec(RULES.startCountdownMs)} 大字倒计时，倒计时期间锁定移动。</li>
        <li>每回合 ${sec(RULES.roundDurationMs)}：抓完所有逃跑者则追击者胜；时间到仍有逃跑者存活则逃跑者胜。</li>
        <li>开局与「再来一局」仅房主可点，其他成员等待房主开始；「返回大厅」任何成员都可点。</li>
        <li>掉线后席位保留 ${sec(RULES.reconnectGraceMs)}，客户端自动重连，恢复同一角色与位置。</li>
      </ul>
    </section>
  </div>`;
}
