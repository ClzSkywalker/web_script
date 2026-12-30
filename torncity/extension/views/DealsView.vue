<template>
  <div class="deals">
    <div class="d-head">
      <div>
        <h1>扫货</h1>
        <div class="dim" style="font-size:12.5px">{{ subline }}</div>
      </div>
      <div class="d-seg" style="margin-left:auto">
        <button class="btn" :class="{ on: store.viewMode === 'card' }" @click="store.setViewMode('card')">▦ 卡片</button>
        <button class="btn" :class="{ on: store.viewMode === 'list' }" @click="store.setViewMode('list')">☰ 列表 · 新买点流</button>
      </div>
      <div class="d-seg">
        <button class="btn on">清单捡漏</button>
        <button class="btn plan">$1 扫货（规划中）</button>
        <button class="btn plan">全市场（规划中）</button>
      </div>
      <button class="btn" :class="{ 'btn-on': !store.paused }" @click="store.setPaused(!store.paused)"
        :title="store.paused ? '启动扫货：立即扫一拍' : '暂停扫货：释放扫描权，零请求零唤醒'">
        {{ store.paused ? '▶ 启动' : '⏸ 暂停' }}
      </button>
      <button class="btn" :disabled="store.refreshing || store.paused" title="强制扫描全池；普通节拍按每件目标间隔只扫到期物品" @click="store.refresh">
        {{ store.refreshing ? '刷新中…' : '立即刷新' }}
      </button>
      <button class="btn" @click="store.modalOpen = true">⚙ 监控配置</button>
    </div>

    <div class="d-status">
      <span><i class="d-lamp" :class="lampClass"></i>{{ lampText }}</span>
      <span v-if="store.paused" class="badge b-yellow">⏸ 已暂停（零请求）</span>
      <span>池 <b>{{ store.stats?.pool ?? 0 }}</b> 件 · 命中 <b>{{ store.hitCount }}</b> 个卖家 / {{ store.hitCards.length }} 物品</span>
      <span>近 60s filler {{ store.stats?.fillerUsed ?? 0 }}/{{ store.stats?.fillerCap ?? 540 }} · full {{ store.stats?.fullUsed ?? 0 }}/{{ store.stats?.fullCap ?? 54 }}</span>
      <span>每件约每 <b>{{ store.stats?.effectiveInterval ?? 60 }}</b>s 扫一次</span>
      <span>数据时点 <b>{{ lastRoundText }}</b>（第 {{ store.stats?.round ?? 0 }} 批）</span>
      <span v-if="store.stats && store.stats.suspendedMs > 0" class="badge b-yellow">限速中（429/窗口满），{{ Math.ceil(store.stats.suspendedMs / 1000) }}s 后恢复</span>
      <span v-else-if="store.stats && store.stats.fillerUsed >= store.stats.fillerCap" class="badge b-yellow">filler 窗口已满，本轮中止</span>
      <span v-else-if="store.stats?.quotaStretched" class="badge b-yellow">filler 额度紧张（已用 ≥80%）</span>
    </div>

    <div v-if="store.suppressedBanner" class="d-banner">
      🌙 免打扰期间错过 <b>{{ store.stats?.suppressedCount }}</b> 个机会（保留 24 小时，事件已入流水）
      <button class="btn" @click="openSuppressed">查看流水</button>
      <button class="btn" @click="store.dismissSuppressed()">忽略</button>
    </div>
    <div v-if="store.error" class="d-banner"><span class="badge b-red">加载失败</span><span>{{ store.error }}</span></div>

    <!-- 页内过滤配置条（D20：本页直接改，改动即时生效） -->
    <div class="d-cfgbar">
      <div class="hd" @click="store.cfgbarOpen = !store.cfgbarOpen">
        🎛️ <b>过滤配置</b>（本页直接改，随物品归属配置生效）
        <span class="sum">
          <span class="badge cfgA">{{ layerBadge('A') }}</span>
          <span class="badge cfgB">{{ layerBadge('B') }}</span>
        </span>
        <a @click.stop="store.modalOpen = true; store.modalTab = 'pool'">物品池与完整配置 ›</a>
        <span class="arrow">{{ store.cfgbarOpen ? '▾' : '▸' }}</span>
      </div>
      <div class="d-cfgbody" :class="{ open: store.cfgbarOpen }">
        <ProfileCard profile-id="A" />
        <ProfileCard profile-id="B" />
      </div>
    </div>

    <!-- ═══ 卡片视图（主形态） ═══ -->
    <template v-if="store.viewMode === 'card'">
      <div class="d-grid">
        <article v-for="c in visibleCards" :key="c.itemId" class="d-card" :class="{ dim: c.invalid }">
          <div class="d-card-h">
            <img v-if="c.image" class="thumb" :src="c.image" alt="" loading="lazy">
            <div class="thumb placeholder" v-else></div>
            <div class="ttl">
              <div class="nm">{{ c.itemName }} <span class="mini">[{{ c.itemId }}]</span>
                <span class="badge" :class="c.profileId === 'A' ? 'cfgA' : 'cfgB'">配置 {{ c.profileId }}</span>
              </div>
              <div class="prices">
                <span v-if="c.bazaarAverage != null">AVG <b>{{ kfmt(c.bazaarAverage) }}</b></span>
                <span v-if="c.marketPrice != null">MRKT <b>{{ kfmt(c.marketPrice) }}</b></span>
                <span class="npc">NPC <b>{{ c.npcPrice != null ? kfmt(c.npcPrice) : '—' }}</b></span>
              </div>
            </div>
            <span class="close" title="移出监控池" @click="confirmDelete(c)">✕</span>
          </div>

          <div v-if="c.invalid" class="d-invalid-note">
            ⚠️ 物品失效（404 Item not found）—— 已移出轮询
            <button class="btn" @click="store.revive(c.itemId)">复活</button>
          </div>
          <template v-else-if="c.rows.length">
            <div class="d-card-top"><b>TOP {{ Math.min(3, c.rows.length) }}</b> 符合过滤
              <span v-if="c.rows.length > 3">（共 {{ c.rows.length }} 个卖家）</span>
              <span class="n">基准 {{ c.baseLabel }} {{ c.base != null ? money(c.base) : '待补' }}<template v-if="c.baseCountry"> · {{ regionZh(c.baseCountry) }}<template v-if="c.baseShop"> · {{ c.baseShop }}</template><span v-if="flightMin(c.baseCountry)" class="mini" :title="`最高价在${regionZh(c.baseCountry)}${c.baseShop ? ' · ' + c.baseShop : ''}（单程 ${flightMin(c.baseCountry)} 分钟）`"> ✈{{ flightMin(c.baseCountry) }}分</span></template></span>
            </div>
            <div v-for="(r, i) in c.rows.slice(0, 3)" :key="`${r.sellerId ?? 'x'}-${r.price}-${i}`" class="d-row" :class="{ dim: r.stale || r.sold || r.clicked }">
              <span class="rank">{{ i + 1 }}</span>
              <a class="seller seller-link" :href="bazaarUrl(r)" target="_blank" rel="noopener"
                :title="`打开 ${r.sellerName} 的 bazaar，同时复制物品名「${c.itemName}」（由你自己下单）`"
                @click="copyItemNameOnOpen(c.itemName, r.sellerId)">{{ r.sellerName }}</a>
              <span class="qty" :title="`全买合计 ${r.qty} 件 / ${r.rowCount} 条挂单 · 合计成本 ${money(r.cost)}`">×{{ r.qty }}<span v-if="r.rowCount > 1" class="mini"> · {{ r.rowCount }}条</span></span>
              <span class="prc" :title="`该卖家 ${r.rowCount} 条挂单里的最低单价`">{{ money(r.price) }}</span>
              <span class="pft up" :title="r.specialHit ? `特殊价值过滤：${r.specialText}` : '全买该卖家该物品的总利润'"><template v-if="r.specialHit"><span class="pv">{{ r.specialText }}</span></template><template v-else><span>+{{ r.pct.toFixed(1) }}%</span><span class="pv">+{{ money(r.profit) }}</span></template></span>
              <span class="ago" :title="`首次扫到 ${hhmm(r.firstSeenAt)} · 本轮核实于 ${hhmm(r.checkedAt)}（重复扫描不刷新时点）`">{{ agoText(r.firstSeenAt) }}</span>
              <span v-if="r.clicked" class="badge b-gray" title="1 分钟内点过该卖家 bazaar；满 1 分钟且扫到他的新物品后解除置灰">已点过</span>
              <span v-if="r.specialHit" class="badge b-yellow" :title="`特殊价值过滤：${r.specialText}`">特殊</span>
              <span v-else-if="r.sold" class="badge b-gray">已售</span>
              <span v-else-if="r.stale" class="badge b-yellow">过期</span>
              <span v-else-if="r.notifyLevel" class="badge b-green" title="达到通知门槛">通知级</span>
            </div>
            <div class="d-card-f">
              门槛（全买合计）：展示 +{{ thresholdsOf(c).showPct }}%/{{ kfmt(thresholdsOf(c).showAmt) }} · 通知 +{{ thresholdsOf(c).notifyPct }}%/{{ kfmt(thresholdsOf(c).notifyAmt) }} · 最低赚 ≥{{ kfmt(thresholdsOf(c).minProfit) }}
              <a class="lnk" style="cursor:pointer" @click="store.drawerItemId = c.itemId">全部挂单 ›</a>
              <a class="lnk" style="cursor:pointer;margin-left:8px" title="打开监控配置并定位到该物品" @click="openItemConfig(c.itemId)">⚙ 配置</a>
            </div>
          </template>
          <div v-else class="d-empty-note">{{ c.baselinePending ? '已入池，下一轮建立去重基线…' : '监控中，暂无击穿展示门槛的挂单' }}</div>
        </article>
        <div class="d-morechip">其余 {{ restCount }} 件监控中，暂无击穿展示门槛的挂单（不显示空卡）；事件流水在「列表」视图底部
          <a class="lnk" style="cursor:pointer;margin-left:8px" @click="store.modalOpen = true; store.modalTab = 'pool'">⚙ 物品池管理 ›</a>
        </div>
      </div>
    </template>

    <!-- ═══ 列表视图（新买点流） ═══ -->
    <template v-else>
      <div class="d-toolbar">
        <button class="btn" :class="{ on: store.listFilter === 'all' }" @click="store.listFilter = 'all'">全部</button>
        <button class="btn" :class="{ on: store.listFilter === 'A' }" @click="store.listFilter = 'A'">配置 A</button>
        <button class="btn" :class="{ on: store.listFilter === 'B' }" @click="store.listFilter = 'B'">配置 B</button>
        <button class="btn" :class="{ on: store.listFilter === 'new' }" @click="store.listFilter = 'new'">只看新卖家</button>
        <span style="width:1px;height:18px;background:var(--c-border)"></span>
        <button class="btn" :class="{ on: store.listSort === 'new' }" @click="store.listSort = 'new'">⏱ 最新优先</button>
        <button class="btn" :class="{ on: store.listSort === 'profit' }" @click="store.listSort = 'profit'">📈 利润优先</button>
        <span class="hint">新卖家命中插入列表顶部；卡片模式看单件物品的完整挂单结构</span>
      </div>
      <div class="tbl-wrap tbl-stack tbl-compact">
        <table class="emp" :style="shell.style">
          <colgroup v-html="shell.colgroup"></colgroup>
          <thead>
            <tr>
              <th v-for="col in cols" :key="col.key" :class="col.cls">{{ col.label }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(r, i) in store.listRows" :key="`${r.card.itemId}-${r.sellerId}-${r.price}-${i}`"
              :class="{ 'd-li-stale': r.stale, 'd-li-sold': r.sold, 'd-li-clicked': r.clicked }">
              <td><b>{{ r.card.itemName }}</b> <span class="mini">[{{ r.card.itemId }}]</span></td>
              <td><span class="badge" :class="r.card.profileId === 'A' ? 'cfgA' : 'cfgB'">配置 {{ r.card.profileId }}</span></td>
              <td class="num" :title="`该卖家 ${r.rowCount} 条挂单里的最低单价`">{{ money(r.price) }}</td>
              <td class="num" :title="`买下该卖家全部 ${r.qty} 件 / ${r.rowCount} 条挂单的总成本 Σ(挂单价 × 数量)`">{{ money(r.cost) }}</td>
              <td>{{ r.card.base != null ? money(r.card.base) : '待补' }} <span class="mini">{{ r.card.baseLabel }}<template v-if="r.card.baseCountry"> · {{ basePlace(r.card.baseCountry, r.card.baseShop) }}</template></span></td>
              <td class="num c-green" :title="r.specialHit ? `特殊价值过滤：${r.specialText}` : '全买该卖家该物品的总利润'"><template v-if="r.specialHit">{{ r.specialText }}</template><template v-else>+{{ r.pct.toFixed(1) }}% / +{{ money(r.profit) }}</template></td>
              <td><a class="seller-link" :href="bazaarUrl(r)" target="_blank" rel="noopener"
                :title="`打开 ${r.sellerName} 的 bazaar，同时复制物品名「${r.card.itemName}」`"
                @click="copyItemNameOnOpen(r.card.itemName, r.sellerId)">{{ r.sellerName }}</a></td>
              <td class="num" :title="`合计 ${r.qty} 件 / ${r.rowCount} 条挂单`">×{{ r.qty }}</td>
              <td>
                <span v-if="r.clicked" class="badge b-gray" title="1 分钟内点过该卖家 bazaar；满 1 分钟且扫到他的新物品后解除置灰">已点过</span>
                <span v-if="r.specialHit" class="badge b-yellow" :title="`特殊价值过滤：${r.specialText}`">特殊</span>
                <span v-else-if="r.sold" class="badge b-gray">已售</span>
                <span v-else-if="isNewRow(r)" class="badge b-green">新卖家</span>
                <span v-else-if="r.notifyLevel" class="badge b-green">通知级</span>
                <span v-else class="badge b-gray">仅列表</span>
              </td>
              <td class="mini" :title="`首次扫到 ${hhmm(r.firstSeenAt)} · 本轮核实于 ${hhmm(r.checkedAt)}（重复扫描不刷新时点）`">{{ agoText(r.firstSeenAt) }} · {{ hhmm(r.firstSeenAt) }}</td>
              <td style="white-space:nowrap"><button class="btn" title="编辑此物品的监控配置" @click="openItemConfig(r.card.itemId)">⚙</button> <button class="btn btn-danger" @click="blockSeller(r)">屏蔽</button></td>
            </tr>
            <tr v-if="!store.listRows.length">
              <td :colspan="cols.length" style="padding:30px;text-align:center;color:var(--c-dim)">无命中 —— 池里 {{ store.stats?.pool ?? 0 }} 件物品正在监控，暂无击穿展示门槛的挂单</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="d-toolbar" style="margin-top:14px"><span class="dim" style="font-size:12.5px">事件流水</span>
        <button class="btn" style="margin-left:auto" @click="store.modalOpen = true; store.modalTab = 'notify'">通知设置 ›</button>
      </div>
      <div class="d-ev">
        <div v-for="e in store.recentEvents" :key="e.id ?? `${e.itemId}-${e.at}-${e.type}`" class="d-ev-row" :class="eventCls(e)">
          <span class="t">{{ hhmmMs(e.at) }}</span>
          <span class="ty">[{{ typeLabel(e.type) }}]</span>
          <span>{{ eventText(e) }}</span>
        </div>
        <div v-if="!store.recentEvents.length" class="d-ev-row"><span>暂无流水。命中/降价/已售都会记在这里。</span></div>
      </div>
    </template>

    <!-- ═══ 监控配置弹窗 ═══ -->
    <div v-if="store.modalOpen" class="d-modal-scrim" @click.self="store.modalOpen = false">
      <div class="d-modal">
        <div class="d-modal-h">
          <h2>⚙ 监控配置</h2>
          <span class="mini">配置查哪些物品 · 利润过滤 · 通知行为</span>
          <span class="x" @click="store.modalOpen = false">✕</span>
        </div>
        <div class="d-mtabs">
          <button v-for="t in [['pool', '物品池'], ['filter', '利润过滤'], ['notify', '通知与运行']] as const" :key="t[0]"
            :class="{ on: store.modalTab === t[0] }" @click="store.modalTab = t[0]">{{ t[1] }}</button>
        </div>
        <div class="d-mbody">
          <!-- 物品池 -->
          <template v-if="store.modalTab === 'pool'">
            <div class="d-pooladd">
              <div class="d-addbox">
                <h4>① 搜索添加</h4>
                <input v-model="search" class="in" placeholder="输入物品名或 ID，如 Xanax / 206" @input="onSearch">
                <div class="d-sugg">
                  <a v-for="s in suggestions" :key="s.id" :class="{ 'in-pool': inPool(s.id) }" @click="store.addItemFromCatalog(s.id)">
                    {{ s.name }} [{{ s.id }}]{{ s.type ? ` · ${s.type}` : '' }} → 建议配置 {{ s.sellPrice != null ? 'A' : 'B' }}{{ inPool(s.id) ? ' · 已在池' : '' }}
                  </a>
                  <span v-if="!search.trim()" class="mini">输入至少 1 个字符显示候选（内置官方物品表 1509 件）</span>
                  <span v-else-if="!suggestions.length" class="mini">无匹配候选</span>
                </div>
              </div>
              <div class="d-addbox">
                <h4>② 批量填充 ID</h4>
                <textarea v-model="bulk" rows="3" placeholder="粘贴物品 ID，逗号 / 空格 / 换行分隔"></textarea>
                <div style="margin-top:6px">
                  <button class="btn" @click="store.addBulkIds(bulk); bulk = ''">校验并添加</button>
                  <span class="mini" style="margin-left:8px">按内置物品表校验；无效 ID 列出并跳过；已在池中的去重</span>
                </div>
              </div>
              <div class="d-addbox" style="grid-column:1/-1">
                <h4>③ 从分类导入（按可回收价给配置归属默认建议：可回收 → A，否则 → B）</h4>
                <div class="d-sugg" style="flex-direction:row;flex-wrap:wrap;max-height:none">
                  <label v-for="cat in categories" :key="cat" style="display:flex;gap:6px;align-items:center;font-size:12.5px;color:var(--c-dim)">
                    <input type="checkbox" v-model="checkedCats" :value="cat"> {{ cat }}（{{ typeCount(cat) }} 件）
                  </label>
                </div>
                <div style="margin-top:8px"><button class="btn" @click="addCheckedCats">加入所选分类</button></div>
              </div>
            </div>
            <div v-if="kickedOut.length" class="d-cfgnote" style="margin:8px 0;color:var(--c-yellow)">
              ⚠️ 以下 <b>{{ kickedOut.length }}</b> 件「配置 A」物品不在你选的回收国家内，<b>已暂停扫描（不占额度）</b>：
              {{ kickedOut.map((k) => k.name).join('、') }}
              —— 在「利润过滤 › 回收国家」里加入对应国家，或把它们改为「配置 B」继续按市场口径监控。
            </div>
            <div class="mini" style="margin-bottom:8px;display:flex;align-items:center;gap:10px">
              <button class="btn btn-danger" style="margin-left:auto" :disabled="!store.items.length" @click="confirmClearPool">全部删除</button>
            </div>
            <!-- 查找与筛选条（v0.16 可用性改造：大池定位单件物品，需求 F3 #3「排序/搜索」落地） -->
            <div class="d-poolbar">
              <input v-model="poolSearch" class="in" style="width:190px" placeholder="按物品名 / ID 过滤已入池物品">
              <button class="btn" :class="{ on: poolFilter === 'all' }" @click="poolFilter = 'all'">全部 {{ poolCounts.all }}</button>
              <button class="btn" :class="{ on: poolFilter === 'A' }" @click="poolFilter = 'A'">配置A {{ poolCounts.A }}</button>
              <button class="btn" :class="{ on: poolFilter === 'B' }" @click="poolFilter = 'B'">配置B {{ poolCounts.B }}</button>
              <button class="btn" :class="{ on: poolFilter === 'custom' }" @click="poolFilter = 'custom'" title="开启了门槛覆盖的物品">自定义 {{ poolCounts.custom }}</button>
              <button class="btn" :class="{ on: poolFilter === 'special' }" @click="poolFilter = 'special'" title="配置了特殊价值过滤（低于价 / 比基准低）的物品">特殊 {{ poolCounts.special }}</button>
              <button class="btn" :class="{ on: poolFilter === 'invalid' }" @click="poolFilter = 'invalid'">失效 {{ poolCounts.invalid }}</button>
              <button v-if="poolCounts.kicked > 0" class="btn" :class="{ on: poolFilter === 'kicked' }" title="配置A 物品不在回收国家白名单内，已暂停扫描" @click="poolFilter = 'kicked'">被踢出 {{ poolCounts.kicked }}</button>
              <select v-model="poolSort" title="排序">
                <option value="pool">池内顺序</option>
                <option value="name">按名称</option>
                <option value="id">按 ID</option>
              </select>
              <span class="mini" style="margin-left:auto">筛选后 <b>{{ filteredItems.length }}</b> / {{ store.items.length }} 件</span>
            </div>
            <table class="d-pool">
              <thead><tr><th>物品</th><th>配置归属</th><th>生效门槛</th><th>特殊过滤</th><th>通知</th><th>监控状态</th><th></th></tr></thead>
              <tbody>
                <template v-for="it in filteredItems" :key="it.itemId">
                  <tr>
                    <td><b>{{ itemNameOf(it.itemId) }}</b> <span class="mini">[{{ it.itemId }}]</span></td>
                    <td>
                      <select :value="it.profileId" @change="store.setProfile(it.itemId, ($event.target as HTMLSelectElement).value as 'A' | 'B')">
                        <option value="A">配置 A · 回收</option>
                        <option value="B">配置 B · 市场</option>
                      </select>
                    </td>
                    <td class="mini d-thsum" :title="`${it.ovOn ? '自定义覆盖生效中' : '跟随所属配置默认值'}；点右侧「⚙ 编辑」修改`">{{ thresholdSummary(it) }}</td>
                    <td class="mini">{{ specialSummary(it) }}</td>
                    <td class="mini">{{ notifyLabel(it) }}</td>
                    <td class="mini">
                      <span v-if="it.invalid" class="c-red">失效（404）</span>
                      <span v-else-if="store.snapshots[it.itemId]">{{ store.snapshots[it.itemId]!.listings.length }} 条挂单 · 共 {{ store.snapshots[it.itemId]!.totalCount ?? '—' }}</span>
                      <span v-else>监控中，暂无快照</span>
                      <button v-if="it.invalid" class="btn" style="margin-left:6px" @click="store.revive(it.itemId)">复活</button>
                    </td>
                    <td style="white-space:nowrap">
                      <a class="lnk" style="cursor:pointer" @click="toggleEdit(it.itemId)">{{ editingItemId === it.itemId ? '收起 ▴' : '⚙ 编辑' }}</a>
                      <span class="del" style="margin-left:10px" title="移出监控池" @click="store.del(it.itemId)">✕</span>
                    </td>
                  </tr>
                  <!-- 展开编辑面板（v0.16：门槛/特殊/通知控件收进面板，主行只留摘要，横向密度立降） -->
                  <tr v-if="editingItemId === it.itemId" class="d-editrow">
                    <td colspan="7">
                      <div class="d-editline">
                        <span class="mini">门槛覆盖</span>
                        <select :value="it.ovOn ? 'custom' : 'follow'" @change="store.setOverride(it.itemId, ($event.target as HTMLSelectElement).value === 'custom')">
                          <option value="follow">跟随配置</option>
                          <option value="custom">自定义覆盖</option>
                        </select>
                        <template v-if="it.ovOn && it.ov">
                          <span class="mini">展示 +$</span>
                          <MoneyInput :value="it.ov.showAmt" placeholder="如 10000 / 1万"
                            title="全买总利润达到该金额即命中；支持 40k / 4万 简写"
                            @commit="(v) => store.patchOverride(it.itemId, 'showAmt', v)" />
                          <input style="width:46px" type="number" :value="it.ov.showPct" @change="store.patchOverride(it.itemId, 'showPct', num($event))">%
                          <span class="mini">通知 +$</span>
                          <MoneyInput :value="it.ov.notifyAmt" placeholder="如 20000 / 2万"
                            title="系统通知阈值金额；支持 40k / 4万 简写"
                            @commit="(v) => store.patchOverride(it.itemId, 'notifyAmt', v)" />
                          <input style="width:46px" type="number" :value="it.ov.notifyPct" @change="store.patchOverride(it.itemId, 'notifyPct', num($event))">%
                          <span class="mini">数量 ≥</span>
                          <input style="width:46px" type="number" :value="it.ov.qtyMin" @change="store.patchOverride(it.itemId, 'qtyMin', num($event))">
                        </template>
                        <a v-if="it.ovOn" class="lnk" style="cursor:pointer" @click="store.setOverride(it.itemId, false)">恢复跟随配置</a>
                      </div>
                      <div class="d-editline" style="margin-top:8px">
                        <span class="mini">特殊过滤</span>
                        <select :value="it.special?.mode ?? 'off'" @change="store.setSpecialMode(it.itemId, ($event.target as HTMLSelectElement).value as 'off' | 'priceBelow' | 'discountVsBase')">
                          <option value="off">关</option>
                          <option value="priceBelow">低于价</option>
                          <option value="discountVsBase">比基准低</option>
                        </select>
                        <template v-if="it.special">
                          <MoneyInput :value="it.special.value" placeholder="如 40000 / 40k"
                            :title="specialHint(it.special.mode)"
                            @commit="(v) => store.patchSpecial(it.itemId, { value: v })" />
                          <label class="mini d-note" title="命中时弹系统通知"><input type="checkbox" :checked="it.special.notify" @change="store.patchSpecial(it.itemId, { notify: ($event.target as HTMLInputElement).checked })"> 通知</label>
                          <span class="d-info" :title="specialHint(it.special.mode)">ⓘ</span>
                          <span v-if="specialPreview(it)" class="mini d-preview-inline">{{ specialPreview(it) }}</span>
                        </template>
                        <span class="mini" style="margin-left:14px">通知三态</span>
                        <select :value="it.notify" @change="store.setNotifyMode(it.itemId, ($event.target as HTMLSelectElement).value as 'inherit' | 'on' | 'off')">
                          <option value="inherit">跟随全局</option>
                          <option value="on">要通知</option>
                          <option value="off">只记录</option>
                        </select>
                      </div>
                      <div class="mini" style="margin-top:6px;color:var(--c-dim)">金额支持 40k / 4万 简写；「配置归属」在上一行直接改——切换会清空该物品的去重记录（基准变则利润全变）。</div>
                    </td>
                  </tr>
                </template>
                <tr v-if="!filteredItems.length">
                  <td colspan="7" style="padding:16px;text-align:center;color:var(--c-dim)">
                    {{ store.items.length ? '没有匹配的物品——清除搜索或切换过滤' : '物品池为空：用上方搜索 / 批量 ID / 分类导入添加' }}
                  </td>
                </tr>
              </tbody>
            </table>
          </template>

          <!-- 利润过滤 -->
          <template v-else-if="store.modalTab === 'filter'">
            <div class="mini" style="margin-bottom:10px">
              展示门槛与通知门槛是唯一阈值轴（$/ % 任一满足 + 最低收益额底线），按配置各存一份、互不相干；物品级覆盖在「物品池」页签逐件设置。
            </div>
            <CountryPicker />
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px">
              <ProfileCard profile-id="A" />
              <ProfileCard profile-id="B" />
            </div>
          </template>

          <!-- 通知与运行 -->
          <template v-else>
            <div class="d-cfgcard" style="max-width:640px">
              <h3>通知与运行</h3>
              <div class="d-cfgrow">监控开关：<input type="checkbox" :checked="store.settings.enabled" @change="onEnabled"></div>
              <div class="d-cfgrow">每件目标刷新间隔：
                <select :value="store.settings.targetInterval" @change="onInterval">
                  <option v-for="s in INTERVAL_OPTIONS" :key="s" :value="s">{{ s === 60 ? '60 秒（默认）' : `${s} 秒` }}</option>
                </select>
                <span class="u">（页面开着就按这个间隔扫，关了就停；filler 不返回新鲜度字段，15/30 秒是否带来新数据请自行看流水）</span>
              </div>
              <div class="d-cfgrow">系统通知：<input type="checkbox" :checked="store.settings.notify" @change="onNotify"></div>
              <div class="d-cfgrow">免打扰时段：
                <input type="checkbox" :checked="store.settings.quiet.on" @change="onQuietOn">
                <input class="in" style="width:70px" :value="store.settings.quiet.from" @change="onQuietFrom">
                <span class="u">—</span>
                <input class="in" style="width:70px" :value="store.settings.quiet.to" @change="onQuietTo">
                <span class="u">（事件照常入流水，次日页顶汇总「错过 N 个机会」；保留 24h 重提资格）</span>
              </div>
              <div class="d-cfgrow">通知聚合：单轮命中 &gt; {{ store.settings.aggregateThreshold }} 条合并为一条摘要通知</div>
              <div class="d-cfgrow">频率保险丝：系统通知 ≤ {{ store.settings.fusePerMin }} 条/分钟，超出部分只入流水</div>
              <div class="d-cfgrow">入池默认归属：
                <select :value="store.settings.defaultProfile" @change="onDefaultProfile">
                  <option value="A">配置 A · 回收（可回收物品的建议可覆盖此项）</option>
                  <option value="B">配置 B · 市场</option>
                </select>
              </div>
              <div class="d-cfgnote">展示/通知门槛在「利润过滤」页签按配置分别设置；此处只管通知通道与运行行为。</div>
            </div>
          </template>
        </div>
      </div>
    </div>

    <!-- ═══ 全部挂单抽屉（D19：详情展开发起屏蔽） ═══ -->
    <template v-if="drawerCard">
      <div class="d-drawer-scrim" @click="store.drawerItemId = null"></div>
      <div class="d-drawer">
        <div class="d-drawer-h">
          <b>{{ drawerCard.itemName }}</b>
          <span class="badge" :class="drawerCard.profileId === 'A' ? 'cfgA' : 'cfgB'">配置 {{ drawerCard.profileId }}</span>
          <span class="mini">基准 {{ drawerCard.baseLabel }} {{ drawerCard.base != null ? money(drawerCard.base) : '待补' }}<template v-if="drawerCard.baseCountry"> · {{ basePlace(drawerCard.baseCountry, drawerCard.baseShop) }}</template></span>
          <span class="mini" v-if="drawerCard.totalCount != null">全站 {{ drawerCard.totalCount }} 条挂单 · 当前窗口 {{ drawerCard.listings.length }} 条</span>
          <button class="btn" style="margin-left:auto" @click="openItemConfig(drawerCard.itemId)">⚙ 配置</button>
          <button class="btn" @click="store.drawerItemId = null">关闭</button>
        </div>
        <div class="d-drawer-b">
          <table class="d-pool">
            <thead><tr><th>卖家（全买合计）</th><th>合计数量</th><th>挂单条数</th><th>最低单价</th><th>合计成本</th><th>总利润</th><th>数据时点</th><th></th></tr></thead>
            <tbody>
              <tr v-for="(r, i) in drawerCard.rows" :key="`${r.sellerId ?? 'x'}-${r.price}-${i}`" :class="{ 'd-li-stale': r.stale, 'd-li-clicked': r.clicked }">
                <td><a class="seller-link" :href="bazaarUrl(r)" target="_blank" rel="noopener"
                  :title="`打开 ${r.sellerName} 的 bazaar，同时复制物品名「${drawerCard.itemName}」`"
                  @click="copyItemNameOnOpen(drawerCard.itemName, r.sellerId)">{{ r.sellerName }}</a>
                  <span v-if="r.clicked" class="badge b-gray" style="margin-left:4px" title="1 分钟内点过该卖家 bazaar；满 1 分钟且扫到他的新物品后解除置灰">已点过</span></td>
                <td>×{{ r.qty }}</td>
                <td>{{ r.rowCount }}</td>
                <td>{{ money(r.price) }}</td>
                <td>{{ money(r.cost) }}</td>
                <td class="c-green" :title="r.specialHit ? `特殊价值过滤：${r.specialText}` : ''"><template v-if="r.specialHit">特殊：{{ r.specialText }}</template><template v-else>+{{ r.pct.toFixed(1) }}% / +{{ money(r.profit) }}</template></td>
                <td class="mini" :title="`首次扫到 ${hhmm(r.firstSeenAt)} · 本轮核实于 ${hhmm(r.checkedAt)}（重复扫描不刷新时点）`">{{ agoText(r.firstSeenAt) }} · {{ hhmm(r.firstSeenAt) }}<span v-if="r.stale" class="badge b-yellow" style="margin-left:4px">过期</span></td>
                <td><button class="btn btn-danger" @click="blockSeller(r)">屏蔽此卖家</button></td>
              </tr>
              <tr v-if="!drawerCard.rows.length"><td colspan="8" style="padding:20px;text-align:center;color:var(--c-dim)">暂无符合展示门槛的卖家</td></tr>
            </tbody>
          </table>

          <div class="mini" style="margin:14px 0 6px">窗口内原始挂单（聚合前的明细，未过滤）</div>
          <table class="d-pool">
            <thead><tr><th>卖家</th><th>数量</th><th>挂单价</th><th>数据时点</th></tr></thead>
            <tbody>
              <tr v-for="(l, i) in drawerCard.listings" :key="`${l.sellerId ?? 'x'}-${l.price}-${i}`">
                <td>{{ l.sellerName ?? `#${l.sellerId ?? '?'}` }}</td>
                <td>×{{ l.qty }}</td>
                <td>{{ money(l.price) }}</td>
                <td class="mini">{{ agoText(l.checkedAt) }} · {{ hhmm(l.checkedAt) }}</td>
              </tr>
              <tr v-if="!drawerCard.listings.length"><td colspan="4" style="padding:16px;text-align:center;color:var(--c-dim)">暂无快照</td></tr>
            </tbody>
          </table>
          <div class="d-cfgnote" style="margin-top:10px">
            利润口径 = 全买该卖家该物品：总利润 = 基准价 × 合计数量 − Σ(挂单价 × 数量)；点位 = 总利润 ÷ (基准价 × 合计数量)。
            聚合范围 = 当前窗口内该卖家的全部挂单（窗口 = 最便宜 {{ drawerCard.listings.length }} 条）——卖家被窗口截断时合计偏小，可能凑不够门槛。
            基准为参考价、不保证成交。「屏蔽此卖家」= 持久屏蔽该物品 × 该卖家（D19）。
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
// 扫货页（需求 docs/weav3r/需求文档-扫货.md v0.4 §3.1）：卡片/列表双视图 + 页内过滤配置条 + 监控配置弹窗
// 视图只做展示与动作编排；I/O 一律走 lib/stores/deals（分层规则 §14.2）
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { toast } from '../components/toast';
import { kfmt } from '../lib/utils/format';
import { fmtTimeSecMs } from '../lib/utils/format';
import { catalogItemName, catalogItemSellByCountry, getCatalog, regionFlightMinutes, regionZh } from '../lib/catalog';
import { useDealsStore, type DealCard, type DealRow } from '../lib/stores/deals';
import { INTERVAL_OPTIONS, effectiveThresholds, fmtMoney, type DealsEvent, type DealsItem } from '../lib/deals';
import { tableShell, mobileTdClass, type TableCol } from '../lib/ui/tableShell';
import ProfileCard from './deals/ProfileCard.vue';
import CountryPicker from './deals/CountryPicker.vue';
import MoneyInput from './deals/MoneyInput.vue';

const store = useDealsStore();
const search = ref('');
const bulk = ref('');
const suggestions = ref<Array<{ id: number; name: string; type: string | null; sellPrice: number | null }>>([]);
const checkedCats = ref<string[]>([]);

const cols: TableCol[] = [
  { key: 'item', label: '物品', w: 150, group: 'basic', sticky: true },
  { key: 'profile', label: '配置', w: 84, group: 'basic' },
  { key: 'price', label: '最低单价', w: 110, group: 'basic', cls: 'num' },
  { key: 'cost', label: '成本', w: 120, group: 'basic', cls: 'num' },
  { key: 'base', label: '基准', w: 130, group: 'basic' },
  { key: 'profit', label: '总利润 $/%', w: 180, group: 'eff', cls: 'num' },
  { key: 'seller', label: '卖家（跳 bazaar · 复制物品名）', w: 150, group: 'act' },
  { key: 'qty', label: '合计数量', w: 60, group: 'basic', cls: 'num', m: 'hide' },
  { key: 'level', label: '级别', w: 88, group: 'basic' },
  { key: 'age', label: '时点', w: 120, group: 'act', m: 'popin' },
  { key: 'ops', label: '操作', w: 104, group: 'ext' },
];
const shell = computed(() => tableShell(cols, { sortable: false }));

const drawerCard = computed(() => store.cards.find((c) => c.itemId === store.drawerItemId) ?? null);

/** 被回收国家白名单踢出的配置 A 物品（不静默消失，给迁移提示 + 引导） */
const kickedOut = computed<Array<{ id: number; name: string }>>(() => {
  const raw = store.settings.recoveryCountries ?? ['Torn'];
  const wl = new Set(raw.length ? raw : ['Torn']);
  const out: Array<{ id: number; name: string }> = [];
  for (const it of store.items) {
    if (it.profileId !== 'A' || it.invalid) continue;
    const byC = catalogItemSellByCountry(it.itemId);
    if (!Object.keys(byC).some((c) => wl.has(c))) {
      out.push({ id: it.itemId, name: catalogItemName(it.itemId) ?? `物品 ${it.itemId}` });
    }
  }
  return out;
});

/* ── 物品池查找与筛选（v0.16 可用性改造：大池定位/修改单件物品，需求 F3 #3「排序/搜索」落地） ── */
const poolSearch = ref('');
const poolFilter = ref<'all' | 'A' | 'B' | 'custom' | 'special' | 'invalid' | 'kicked'>('all');
const poolSort = ref<'pool' | 'name' | 'id'>('pool');
/** 展开编辑面板的物品行（主行 + 展开编辑两态） */
const editingItemId = ref<number | null>(null);
/** 各过滤维度的计数（chip 徽标）；kicked = 被回收国家白名单踢出的配置 A 物品 */
const poolCounts = computed(() => {
  const kicked = new Set(kickedOut.value.map((k) => k.id));
  const c = { all: store.items.length, A: 0, B: 0, custom: 0, special: 0, invalid: 0, kicked: 0 };
  for (const it of store.items) {
    if (it.profileId === 'A') c.A++; else c.B++;
    if (it.ovOn) c.custom++;
    if (it.special) c.special++;
    if (it.invalid) c.invalid++;
    if (kicked.has(it.itemId)) c.kicked++;
  }
  return c;
});
/** 池表格实际渲染列表 = 搜索（名字/ID）+ chip 过滤 + 排序；纯 views 层，不动 store/DB */
const filteredItems = computed(() => {
  const q = poolSearch.value.trim().toLowerCase();
  const kicked = new Set(kickedOut.value.map((k) => k.id));
  const list = store.items.filter((it) => {
    if (q && !(itemNameOf(it.itemId).toLowerCase().includes(q) || String(it.itemId).includes(q))) return false;
    if (poolFilter.value === 'A') return it.profileId === 'A';
    if (poolFilter.value === 'B') return it.profileId === 'B';
    if (poolFilter.value === 'custom') return it.ovOn;
    if (poolFilter.value === 'special') return !!it.special;
    if (poolFilter.value === 'invalid') return !!it.invalid;
    if (poolFilter.value === 'kicked') return kicked.has(it.itemId);
    return true;
  });
  if (poolSort.value === 'name') return [...list].sort((a, b) => itemNameOf(a.itemId).localeCompare(itemNameOf(b.itemId), 'zh'));
  if (poolSort.value === 'id') return [...list].sort((a, b) => a.itemId - b.itemId);
  return list;
});

const visibleCards = computed(() =>
  store.cards.filter((c) => c.invalid || c.rows.length > 0),
);
const restCount = computed(() => store.cards.filter((c) => !c.invalid && !c.rows.length).length);

const subline = computed(() => {
  const s = store.stats;
  if (!s) return '加载中…';
  return `${s.pool} 件监控 · ${s.hits} 个卖家命中 · 目标 ${s.targetInterval}s/件${s.effectiveInterval > s.targetInterval ? ` → 实际 ${s.effectiveInterval}s（池子超出额度）` : ''} · ${lampText.value}`;
});
const lampClass = computed(() => store.stats?.lamp ?? 'ok');
const lampText = computed(() => {
  const lamp = store.stats?.lamp ?? 'ok';
  const tier = store.stats?.hasKey ? '已注册额度' : '匿名额度';
  return lamp === 'ok' ? `数据源正常（${tier}）` : lamp === 'degraded' ? '数据源降级（限速或数据过期）' : '数据源中断（连续失败）';
});
const lastRoundText = computed(() => (store.stats?.lastRoundAt ? fmtTimeSecMs(store.stats.lastRoundAt) : '—'));

onMounted(() => { void store.init(); });
onBeforeUnmount(() => store.dispose());

/* ── 展示辅助 ── */
const money = (n: number): string => fmtMoney(n);
const flightMin = (country: string): number | null => regionFlightMinutes(country);
/** 最高价卖点：中文国名 · 店名（配置 A 基准出处；无店名只显示国名） */
const basePlace = (country: string | null | undefined, shop: string | null | undefined): string => {
  if (!country) return '';
  return `${regionZh(country)}${shop ? ` · ${shop}` : ''}`;
};
const hhmm = (unixSec: number): string => fmtTimeSecMs(unixSec * 1000);   // 扫货时点带秒：15s 节拍下分钟级没有区分度
const hhmmMs = (ms: number): string => fmtTimeSecMs(ms);
function agoText(unixSec: number): string {
  // 秒级精度：数据时点含上游 ~60s 服务端缓存，分钟级四舍五入会把 30s 显示成「1分前」，夸大延迟
  const s = Math.max(0, Math.floor((store.now - unixSec * 1000) / 1000));
  if (s < 10) return '刚刚';
  if (s < 120) return `${s}秒前`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}分前`;
  return `${Math.round(m / 60)}时前`;
}
function thresholdsOf(c: DealCard) {
  return effectiveThresholds(c.item, store.settings);
}
function bazaarUrl(r: DealRow): string {
  return r.sellerId != null ? `https://www.torn.com/bazaar.php?userID=${r.sellerId}` : '#';
}
/** 点卖家名跳 bazaar 时顺手把该行命中的物品名放进剪贴板，并记下「点过该卖家」（1 分钟内该卖家行置灰，D26） */
function copyItemNameOnOpen(name: string, sellerId?: number | null): void {
  if (sellerId != null) store.markSellerClicked(sellerId);
  const text = (name ?? '').trim();
  if (!text) return;
  void writeClipboard(text);
}
async function writeClipboard(text: string): Promise<void> {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('clipboard API unavailable');
    await navigator.clipboard.writeText(text);
    toast(`已复制物品名「${text}」`, 'success');
  } catch {
    // 回退：非安全上下文 / 无剪贴板权限时用隐藏 textarea 同步复制（仍在点击手势内）
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:-1000px;left:-1000px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
    toast(ok ? `已复制物品名「${text}」` : '复制失败，请手动复制', ok ? 'success' : 'warning');
  }
}
function itemNameOf(id: number): string {
  return catalogItemName(id) ?? `物品 ${id}`;
}
/** 配置条摘要徽章：展示层两栏全 0 时按退化口径显示（与 threshold.ts 语义一致） */
function layerBadge(pid: 'A' | 'B'): string {
  const p = store.settings.profiles?.[pid];
  const showAmt = p?.showAmt ?? 0, showPct = p?.showPct ?? 0;
  const min = p?.minProfit ?? 0;
  const show = (showAmt > 0 || showPct > 0)
    ? `展示 +${showPct}%/${kfmt(showAmt)}`
    : min > 0 ? `展示 ≥最低赚${kfmt(min)}` : '展示 关';
  return `${pid === 'A' ? 'A 回收' : 'B 市场'}：${show} · 通知 +${p?.notifyPct ?? 0}%/${kfmt(p?.notifyAmt ?? 0)} · 最低赚 ≥${kfmt(min)}`;
}
function inPool(id: number): boolean {
  return store.items.some((i) => i.itemId === id);
}
function num(ev: Event): number {
  return Math.max(0, Number((ev.target as HTMLInputElement).value) || 0);
}

/* ── 特殊过滤金额输入 ── */
// 金额输入控件已抽成 deals/MoneyInput.vue（键入缓冲在组件内部，修「键入被每秒心跳重渲染重置」）；
// 宽松解析（40k / 4万 简写）随组件走，提交经 @commit → store.patchSpecial / patchOverride。
function specialHint(mode: 'priceBelow' | 'discountVsBase'): string {
  const common = '可直接键入金额，支持 40k / 4万 简写，自动千分位。';
  return mode === 'priceBelow'
    ? `绝对价位：卖家最低单价 < 此金额时提示（严格小于）。${common}`
    : `折价：卖家最低单价 ≤ 基准 − 此金额时提示（基准 = 全地点最高回收价，含黑市 vendor，随价格池刷新）。${common}`;
}
/** 金额旁的即时反馈：显示实际触发价，让用户填完就知道效果（基准跑过一轮后才有） */
function specialPreview(it: DealsItem): string {
  const sp = it.special;
  if (!sp || !(sp.value > 0)) return '';
  if (sp.mode === 'priceBelow') return `触发：单价 < ${money(sp.value)}`;
  const base = store.snapshots[it.itemId]?.specialBase;
  if (base == null) return '触发价：基准待补（跑一轮后显示）';
  return `基准 ${money(base)} → 触发：单价 ≤ ${money(Math.max(0, base - sp.value))}`;
}

/* ── 物品池主行摘要 / 行编辑 / 直达（v0.16） ── */
/** 生效门槛摘要：跟随与自定义都显示合并后的实际值，主行一眼可读（P2 修复） */
function thresholdSummary(it: DealsItem): string {
  const t = effectiveThresholds(it, store.settings);
  const parts = [`展示 +${t.showPct}% / ${kfmt(t.showAmt)}`, `通知 +${t.notifyPct}% / ${kfmt(t.notifyAmt)}`, `最低赚 ≥${kfmt(t.minProfit)}`];
  if (t.qtyMin > 0) parts.push(`数量≥${t.qtyMin}`);
  return `${it.ovOn ? '自定义' : '跟随'} · ${parts.join(' · ')}`;
}
function specialSummary(it: DealsItem): string {
  if (!it.special) return '—';
  return it.special.mode === 'priceBelow' ? `低于价 ${money(it.special.value)}` : `比基准低 ${money(it.special.value)}`;
}
function notifyLabel(it: DealsItem): string {
  return it.notify === 'on' ? '要通知' : it.notify === 'off' ? '只记录' : '跟随全局';
}
function toggleEdit(itemId: number): void {
  editingItemId.value = editingItemId.value === itemId ? null : itemId;
}
/** 主页面直达：开监控配置弹窗 → 物品池 → 搜索定位该物品并展开编辑面板（P3 修复） */
function openItemConfig(itemId: number): void {
  store.modalOpen = true;
  store.modalTab = 'pool';
  poolFilter.value = 'all';
  poolSearch.value = itemNameOf(itemId);
  editingItemId.value = itemId;
}

/* ── 搜索 / 分类 ── */
function onSearch(): void {
  const q = search.value.trim().toLowerCase();
  if (!q) { suggestions.value = []; return; }
  suggestions.value = getCatalog()?.allItems()
    .filter((i) => i.name.toLowerCase().includes(q) || String(i.id).includes(q))
    .slice(0, 8) ?? [];
}
const categories = computed(() => {
  const set = new Set<string>();
  for (const i of getCatalog()?.allItems() ?? []) if (i.type) set.add(i.type);
  return [...set].sort();
});
const typeCount = (cat: string): number => (getCatalog()?.allItems().filter((i) => i.type === cat).length ?? 0);
async function addCheckedCats(): Promise<void> {
  for (const cat of checkedCats.value) await store.addCategory(cat);
  checkedCats.value = [];
}

/* ── 动作 ── */
async function confirmDelete(c: DealCard): Promise<void> {
  if (!confirm(`移出「${c.itemName}」的监控？去重记录与快照一并删除。`)) return;
  await store.del(c.itemId);
}
async function confirmClearPool(): Promise<void> {
  const n = store.items.length;
  if (!n) return;
  if (!confirm(`清空物品池？将移出全部 ${n} 件物品，去重记录与快照一并删除（不可撤销）。`)) return;
  await store.clearPool();
}
async function blockSeller(r: DealRow & { card?: DealCard }): Promise<void> {
  const card = r.card ?? drawerCard.value;
  if (!card || r.sellerId == null) return;
  await store.ignoreSeller(card.itemId, r.sellerId, r.sellerName);
}
function isNewRow(r: DealRow): boolean {
  return store.events.some((e) => e.itemId === (r as DealRow & { card?: DealCard }).card?.itemId
    && e.sellerId === r.sellerId && e.type === 'alert.new' && store.now - e.at < 24 * 3_600_000);
}

/* ── 流水文案 ── */
function typeLabel(t: DealsEvent['type']): string {
  return { 'alert.new': '新机会', 'alert.drop': '降价', 'sold.out': '已售', 'hit.sold': '命中即售', invalid: '失效', ignored: '屏蔽' }[t];
}
function eventCls(e: DealsEvent): string {
  if (e.type === 'alert.new') return 'ty-new';
  if (e.type === 'alert.drop') return 'ty-drop';
  if (e.type === 'sold.out' || e.type === 'ignored') return 'ty-sold';
  if (e.type === 'hit.sold') return 'ty-muted';
  return 'ty-warn';
}
function eventText(e: DealsEvent): string {
  const cfg = e.profileId ? `（${e.profileId === 'A' ? 'A 回收' : 'B 市场'}）` : '';
  const profit = e.pct != null ? ` 全买总利润 +${e.pct.toFixed(1)}% / +${money(e.profit ?? 0)}` : '';
  const price = e.price != null ? ` 最低 $${e.price.toLocaleString('en-US')}` : '';
  const qty = e.qty != null ? ` ×${e.qty}` : '';
  const seller = e.sellerName ? ` ← ${e.sellerName}` : '';
  switch (e.type) {
    case 'alert.new': return `${e.itemName}${seller} 新机会${price}${qty}${profit}${cfg}`;
    case 'alert.drop': return `${e.itemName}${seller} 降价${price}${qty}${profit}${cfg}`;
    case 'sold.out': return `${e.itemName}${seller} 挂单消失，记已售（灰显 5 分钟后移除）`;
    case 'hit.sold': return `${e.itemName} filler 命中，完整查询时挂单已消失 → 命中即售，不通知`;
    case 'invalid': return `${e.itemName} 物品 404（Item not found）→ 标记失效，可在物品池复活`;
    case 'ignored': return `${e.itemName}${seller} 已持久屏蔽`;
  }
}

/* ── 设置行内改 ── */
async function onEnabled(ev: Event) { await store.updateSettings({ enabled: (ev.target as HTMLInputElement).checked }); }
async function onInterval(ev: Event) { await store.updateSettings({ targetInterval: Number((ev.target as HTMLSelectElement).value) }); }
async function onNotify(ev: Event) { await store.updateSettings({ notify: (ev.target as HTMLInputElement).checked }); }
async function onQuietOn(ev: Event) { await store.updateSettings({ quiet: { ...store.settings.quiet, on: (ev.target as HTMLInputElement).checked } }); }
async function onQuietFrom(ev: Event) { await store.updateSettings({ quiet: { ...store.settings.quiet, from: (ev.target as HTMLInputElement).value } }); }
async function onQuietTo(ev: Event) { await store.updateSettings({ quiet: { ...store.settings.quiet, to: (ev.target as HTMLInputElement).value } }); }
async function onDefaultProfile(ev: Event) { await store.updateSettings({ defaultProfile: (ev.target as HTMLSelectElement).value as 'A' | 'B' }); }
function openSuppressed(): void {
  store.listFilter = 'all';
  void store.setViewMode('list');
  void store.dismissSuppressed();
}

// mobileTdClass 在模板里没有直接用到（列 m 声明走 .tbl-stack 契约），这里显式引用避免未使用告警
void mobileTdClass;
</script>

<style scoped>
.d-li-stale { opacity: .5; }
.d-li-sold { opacity: .35; }
.d-li-clicked { opacity: .4; }
/* 金额输入控件（.d-money / .d-money-in）样式随 deals/MoneyInput.vue 子组件走 */
.d-note { display: inline-flex; align-items: center; gap: 4px; white-space: nowrap; }
.d-info { color: var(--c-dim); cursor: help; font-size: 12px; }
.d-preview-inline { color: var(--c-dim); }
/* 物品池查找与筛选条（v0.16） */
.d-poolbar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
.d-poolbar select { background: #2a2f36; border: 1px solid var(--c-border); color: var(--c-text); border-radius: 5px; padding: 4px 6px; font-size: 12.5px; }
/* 主行 + 展开编辑两态（v0.16） */
.d-editrow td { background: #262b34; padding: 10px 12px; }
.d-editline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.d-thsum { max-width: 300px; }
.thumb.placeholder { width: 44px; height: 44px; flex: none; background: #2a2f36; border-radius: 8px; }
</style>
