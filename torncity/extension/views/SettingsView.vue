<template>
  <div class="page">
    <!-- 读取失败 ≠ 没配置（2026-12-12）：IndexedDB 打不开时旧实现把后半段读取整段跳过，
         四个凭据框只剩 API Key 有值，用户会以为配置丢了。这里把真实原因摆出来。 -->
    <div v-if="st.loadErrors.length" class="page-section card" style="border-color:#7a2b2b;background:#2a1a1a">
      <div class="panel-title c-red">部分配置读取失败（空框 ≠ 没配置）</div>
      <div class="dim" style="font-size:12px;line-height:1.8;margin-bottom:8px">
        下面这些项没能从本地读出来。最常见原因是<b>本地数据库（IndexedDB）打不开</b>——此时所有数据都不会保存，
        采集与备份都在空转。处理顺序：<br>
        ① 彻底退出浏览器（任务管理器结束全部进程，不是只关窗口）后重开；<br>
        ② 仍失败：关闭浏览器，把 <code>Default\IndexedDB\chrome-extension_&lt;id&gt;_0.indexeddb.leveldb</code>
        与同名 <code>.blob</code> 两个目录<b>改名备份</b>（别删），重开浏览器 → 扩展自建空库 → 回到本页「从云端恢复」。<br>
        凭据（API key / FF key / 飞花 token / weav3r key）存在 chrome.storage.local，不受影响，<b>不用重填</b>。
      </div>
      <div v-for="e in st.loadErrors" :key="e.field + e.message" class="kv">
        <span class="k">{{ e.field }}</span><span class="c-red">{{ e.message }}</span>
      </div>
      <button class="btn" style="margin-top:8px" @click="reloadPage">重新加载页面</button>
    </div>

    <div class="page-section card">
      <div class="panel-title">API Key</div>
      <div class="form-row">
        <input v-model="st.keyInput" class="in" :type="showMainKey ? 'text' : 'password'" autocomplete="off" spellcheck="false" style="flex:1"
          placeholder="粘贴 key，仅保存在本机，只发送至 api.torn.com"
          @keydown.enter="st.validateKey(true)">
        <button class="btn" :title="showMainKey ? '隐藏密钥' : '显示完整密钥（核对用）'" @click="showMainKey = !showMainKey">
          {{ showMainKey ? '隐藏' : '显示' }}
        </button>
        <button class="btn btn-pri" :disabled="st.validating" @click="st.validateKey(true)">
          {{ st.validating ? '校验中…' : '保存并校验' }}
        </button>
      </div>
      <div class="dim" style="font-size:12px">
        必须是 <b>Full Access</b> key（Torn「偏好 → API」新建时选 Full Access），其他权限级别一律不接受。
        员工完整效能数据（工作属性/效能分量）另需该 key 属于矿业公司 Director 账号。
        key 只存于本机 chrome.storage.local，只发送至 api.torn.com。默认掩码显示——录屏 / 共享屏幕时不要点「显示」。
      </div>
      <div style="margin-top:8px">
        <div v-if="st.failed('API key')" class="dim c-red">读取失败：{{ st.failed('API key') }}（不代表没配过）</div>
        <div v-else-if="!st.keyInfo" class="dim">尚未校验</div>
        <template v-else>
          <div class="kv"><span class="k">归属玩家</span><span>{{ st.keyInfo.name || '—' }}（ID {{ st.keyInfo.user_id ?? '—' }}）</span></div>
          <div class="kv"><span class="k">权限级别</span><span>{{ LEVELS[st.keyInfo.access_level ?? 0] || '级别 ' + st.keyInfo.access_level }}</span></div>
          <div v-if="st.keyInfo.access_level === FULL_LEVEL" class="kv"><span class="k">校验结果</span><span class="c-green">✔ Full Access，满足要求</span></div>
          <div v-else class="kv"><span class="k">校验结果</span><span class="c-red">✘ 需要 Full Access（当前 {{ LEVELS[st.keyInfo.access_level ?? 0] || '级别 ' + st.keyInfo.access_level }}），该 key 不被接受</span></div>
        </template>
      </div>
    </div>


    <div class="page-section card" id="oracle">
      <div class="panel-title">飞花 · Torn Oracle token（可选）</div>
      <div class="form-row">
        <input v-model="st.oracleTokenInput" class="in" type="text" autocomplete="off" spellcheck="false" style="flex:1"
          placeholder="粘贴 orc_ 开头的 token；只存本机，只发送至 torn-oracle.duckdns.org"
          @keydown.enter="st.saveOracleToken()">
        <button class="btn btn-pri" :disabled="st.oracleValidating" @click="st.saveOracleToken()">
          {{ st.oracleValidating ? '校验中…' : (st.oracleHasToken ? '更新并校验' : '保存并校验') }}
        </button>
      </div>
      <div class="dim" style="font-size:12px;line-height:1.8">
        飞花页的<b>外国商店库存、补货窗口与落地概率</b>来自 Torn Oracle（作者自建服务，不是 Torn 官方）。
        在作者 Discord 跑 <b>/token new</b> 拿到 <code>orc_…</code> 后粘到这里；不填也不影响其它页面，只是飞花页只显示引导。
        token 只存在本机，且**会随备份一起走**（Torn API key / FF Scouter key 同样）——换设备恢复后开箱即用。
        备份文件是明文 JSON，请只放在你自己可控的网盘；首次保存会弹一次该域名的访问授权。
      </div>
      <div style="margin-top:8px">
        <div v-if="st.failed('飞花 token')" class="dim c-red">读取失败：{{ st.failed('飞花 token') }}（不代表没配过）</div>
        <div v-else-if="!st.oracleHasToken" class="dim">尚未连接（飞花页会提示去连接）</div>
        <template v-else>
          <div class="kv"><span class="k">连接状态</span>
            <span class="c-green">✔ {{ st.oracleInfo?.torn_name ? '已连接：' + st.oracleInfo.torn_name : '已保存 token（本次会话未校验）' }}</span>
          </div>
          <div v-if="st.oracleInfo" class="kv"><span class="k">账号档位</span>
            <span :class="st.oracleInfo.premium ? 'c-green' : 'c-yellow'">{{ st.oracleInfo.premium ? '含落地预测' : '仅库存与补货' }}</span>
          </div>
          <div v-if="st.oracleInfo" class="kv"><span class="k">Discord</span>
            <span :class="st.oracleInfo.discord_linked ? 'c-green' : 'dim'">{{ st.oracleInfo.discord_linked ? '已绑定（可用关页面提醒）' : '未绑定（不影响本页功能）' }}</span>
          </div>
          <div class="form-row" style="gap:8px;margin-top:8px">
            <button class="btn" @click="router.push('/travel')">打开飞花页</button>
            <button class="btn btn-danger" @click="st.clearOracleToken()">断开</button>
          </div>
        </template>
      </div>
    </div>
    <div class="page-section card">
      <div class="panel-title">经济收益 · 日志权限自检</div>
      <div class="dim" style="font-size:12px;line-height:1.8">
        经济收益靠官方事件日志记账，而 <b>user → log 是 Full Access 级选择</b>：Limited key 永远读不到，
        所以主 key 必须是 Full Access。本模块与主 key 共用同一把，不需要单独配置。点下面按钮会实测拉一条日志。
      </div>
      <div class="toolbar" style="margin-top:8px">
        <button class="btn" :disabled="st.logChecking" @click="st.checkEconomyLog()">
          {{ st.logChecking ? '校验中…' : '校验日志权限' }}
        </button>
        <span v-if="st.logAccess" :class="st.logAccess.ok ? 'c-green' : 'c-red'" style="font-size:12px">
          {{ st.logAccess.ok ? '✓ ' : '✗ ' }}{{ st.logAccess.text }}
        </span>
      </div>
    </div>

    <div class="page-section card">
      <div class="panel-title">FF Scouter Key（帮派战目标看板 · 阅兵数据源）</div>
      <div class="form-row">
        <input v-model="st.ffKeyInput" class="in" :type="showFfKey ? 'text' : 'password'" autocomplete="off" spellcheck="false" style="flex:1"
          placeholder="留空 = 复用上方主 key；若 ffscouter 注册的是另一把 key，请填那把"
          @keydown.enter="st.validateFFKey()">
        <button class="btn" :title="showFfKey ? '隐藏密钥' : '显示完整密钥（核对用）'" @click="showFfKey = !showFfKey">
          {{ showFfKey ? '隐藏' : '显示' }}
        </button>
        <button class="btn btn-pri" :disabled="st.ffValidating" @click="st.validateFFKey()">
          {{ st.ffValidating ? '校验中…' : (st.ffHasCustomKey ? '更新并校验' : '保存并校验') }}
        </button>
      </div>
      <div class="dim" style="font-size:12px;line-height:1.8">
        ffscouter 的 key 不是专门签发的 key，而是<b>已注册到 ffscouter.com 的那把 Torn API key</b>：
        到 <a href="https://ffscouter.com/" target="_blank" rel="noopener">ffscouter.com</a> 用你的 Torn key 注册即可。
        不确定用的是哪把时，Torn「偏好 → API」页的历史记录里找 <b>FFScouter3</b> 那条。
        该 key 仅存本机；首次阅兵/校验时会请求 ffscouter.com 的访问权限，授权后 key 以<b>查询参数</b>形式
        随请求发送给该服务（其官方客户端同款用法）。<b>查询参数会进入对方服务器与中间代理的访问日志</b>——
        2026-12-03 实测该接口只认 <code>?key=</code>，<code>Authorization</code> / <code>X-Api-Key</code> 头一律被忽略，
        因此无法改走请求头；不想接受这点就在下方清除该 key（阅兵随即不可用）。与主 key 互相独立，可随时清除回退主 key。
      </div>
      <div style="margin-top:8px">
        <div v-if="st.failed('FF key')" class="dim c-red">读取失败：{{ st.failed('FF key') }}（不代表没配过）</div>
        <div v-else-if="!st.ffInfo" class="dim">
          {{ st.ffHasCustomKey ? '已保存独立 FF key（尚未在本次会话校验）' : '未配置独立 FF key（阅兵自动使用主 key）' }}
        </div>
        <template v-else>
          <div class="kv"><span class="k">注册状态</span>
            <span :class="st.ffInfo.isRegistered ? 'c-green' : 'c-red'">
              {{ st.ffInfo.isRegistered ? '✔ 已注册，可直接阅兵' : '✘ 未注册（先用该 key 到 ffscouter.com 注册）' }}
            </span>
          </div>
          <div class="kv"><span class="k">Premium</span>
            <span>{{ st.ffInfo.isPremium ? '已开通' : '未开通（不影响基础 BS/FF 估算）' }}</span>
          </div>
        </template>
      </div>
    </div>

    <div class="page-section card">
      <div class="panel-title">weav3r API Key（扫货 · 可选提速项）</div>
      <div class="form-row">
        <input v-model="st.w3bKeyInput" class="in" :type="showW3bKey ? 'text' : 'password'" autocomplete="off" spellcheck="false" style="flex:1"
          placeholder="留空 = 使用匿名额度；注册 key 仅作提速"
          @keydown.enter="st.saveW3bKey()">
        <button class="btn" :title="showW3bKey ? '隐藏密钥' : '显示完整密钥（核对用）'" @click="showW3bKey = !showW3bKey">
          {{ showW3bKey ? '隐藏' : '显示' }}
        </button>
        <button class="btn btn-pri" :disabled="st.w3bValidating" @click="st.saveW3bKey()">
          {{ st.w3bValidating ? '校验中…' : (st.w3bHasCustomKey ? '更新并校验' : '保存并校验') }}
        </button>
      </div>
      <div class="dim" style="font-size:12px;line-height:1.8">
        扫货监控走 <a href="https://weav3r.dev/" target="_blank" rel="noopener">weav3r.dev</a> 的官方公开 API，
        <b>匿名即可用</b>（filler 600 次/分）；注册 key 把完整查询小页档从 60 次/分提到 120 次/分，仅作提速。
        到 weav3r.dev 登录后注册（找不到入口就去其 <a href="https://discord.gg/BrXXSG4Zpe" target="_blank" rel="noopener">Discord</a> 问）。
        key 仅存本机；随备份/配置同步走（凭据域，恢复后自动补齐）。校验失败也会保存——可能你还没在站点端注册，生效档位以扫货页状态灯为准。
      </div>
      <div v-if="st.failed('weav3r key')" class="dim c-red" style="font-size:12px;margin-top:6px">
        读取失败：{{ st.failed('weav3r key') }}（不代表没配过）
      </div>
      <div v-else-if="st.w3bHasCustomKey" class="dim" style="font-size:12px;margin-top:6px">
        已保存注册 key（生效档位以扫货页状态灯为准）
      </div>
    </div>

    <div class="page-section card">
      <div class="panel-title">聊天页签恢复（帮派战看板）</div>
      <div class="dim" style="font-size:12px;line-height:1.8">
        <b>关闭（默认）</b>：看板点「私聊」= 新标签打开对方资料页并复制用户名，你自己点 Start chat——扩展完全不碰 torn.com 页面。
        <br><b>开启后</b>：扩展会在你已有的 Torn 聊天里找该玩家的<b>聊天页签</b>，找到就点一下把它恢复出来（仅你逐个手点触发，
        不批量、不自动发消息、零网络请求）。没有页签时仍走资料页。
        <br><b class="c-red">v0.6.31 起已删掉早期「遍历 React fiber 直调聊天内部方法 + 自动搜索」的实现——
        那属于 Torn《SCRIPTING ABUSE》的「驱动站点交互」范畴。</b>
      </div>
      <label style="display:flex;align-items:center;gap:6px;margin-top:8px;cursor:pointer">
        <input type="checkbox" :checked="st.dmBridge" @change="onDmBridge">
        开启聊天页签恢复（只点击已存在的页签）
      </label>
    </div>

    <div class="page-section card">
      <div class="panel-title">时间显示（时区）</div>
      <div class="dim" style="font-size:12px;line-height:1.8">
        默认 <b>Asia/Shanghai（北京时间，UTC+8）</b>。这里只改<b>界面上时间几点</b>；
        日志归属哪一天仍按 <b>Torn 日</b>（UTC 00:00 归次日，北京时间 08:00）计算，改时区不会搬动任何一天的数据。
        可下拉选常用时区，也可直接填任意 IANA 名称（如 <code>Europe/London</code>、<code>America/New_York</code>）；带夏令时的时区按时刻自动换算。
      </div>
      <div class="form-row" style="margin-top:8px;gap:8px;align-items:center">
        <input v-model="tzInput" class="in" list="tz-presets" style="flex:1" spellcheck="false"
          placeholder="Asia/Shanghai" @keydown.enter="onSaveTz">
        <datalist id="tz-presets">
          <option v-for="z in TZ_PRESETS" :key="z" :value="z"></option>
        </datalist>
        <button class="btn btn-pri" :disabled="tzInput.trim() === st.displayTz" @click="onSaveTz">保存时区</button>
      </div>
      <div class="dim" style="font-size:12px;margin-top:6px">当前生效：{{ st.displayTz }}</div>
    </div>

    <div class="page-section card">
      <div class="panel-title">Xan/日 阈值（员工列表着色用）</div>
      <div class="form-row">
        <label>红色（高风险）&gt;</label>
        <input v-model.number="st.xanRed" class="in" type="number" step="0.1" min="0" style="width:90px">
      </div>
      <div class="form-row">
        <label>黄色（关注）&gt;</label>
        <input v-model.number="st.xanYellow" class="in" type="number" step="0.1" min="0" style="width:90px">
      </div>
      <button class="btn" @click="st.saveXan">保存阈值</button>
    </div>

    <div class="page-section card">
      <div class="panel-title">提醒闹钟</div>
      <div class="dim" style="font-size:12px;line-height:1.8">
        后台常驻（浏览器运行期间每 60 秒扫描一次，一次请求合并全部 selection，约占官方 API 额度 1%）：
        航班<b>落地前 N 秒</b>提醒；药品 / 医疗 / 增强剂 <b>CD 结束</b>提醒；能量 / 神经 <b>回满</b>提醒——都弹系统通知并循环响铃，<b>只提醒、不代替任何游戏操作</b>。
        CD 与资源满类到点即响（无提前量），点通知直达对应 Torn 页面。<b>浏览器关闭 / 电脑睡眠时不响</b>，系统静音或勿扰会吞掉声音 / 横幅。
        扫描结果同时写入<b>实时快照</b>：总仪表盘与飞花页打开即显示最新状态（起飞 / CD / 能量神经），不用等页面自己拉取。
        点<b>测试闹钟</b>立即真实触发一次完整效果，无需等真实航班；响铃后在本页点<b>停止响铃</b>即可停（不用去找通知）。
      </div>
      <label style="display:flex;align-items:center;gap:6px;margin-top:8px;cursor:pointer">
        <input type="checkbox" v-model="al.travelEnabled"> 航班落地提醒（提前量见下）
      </label>
      <div class="form-row" style="gap:16px;margin-top:8px;flex-wrap:wrap">
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" v-model="al.drugEnabled"> 药品 CD</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" v-model="al.medicalEnabled"> 医疗 CD</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" v-model="al.boosterEnabled"> 增强剂 CD</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" v-model="al.energyEnabled"> 能量满</label>
        <label style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" v-model="al.nerveEnabled"> 神经满</label>
      </div>
      <div class="form-row" style="gap:12px;align-items:center;margin-top:8px;flex-wrap:wrap">
        <label>提前量（秒）</label>
        <input v-model.number="al.leadSeconds" class="in" type="number" min="0" max="3600" style="width:90px">
        <label style="display:flex;align-items:center;gap:6px">
          <input type="checkbox" v-model="al.soundEnabled"> 响铃（循环）
        </label>
        <label>自动停止（秒，0=手动）</label>
        <input v-model.number="al.autoStopSec" class="in" type="number" min="0" max="3600" style="width:90px">
      </div>
      <div class="form-row" style="gap:12px;align-items:center;margin-top:8px;flex-wrap:wrap">
        <label>铃声</label>
        <select class="in" v-model="al.ringFile" style="width:190px">
          <option :value="al.builtinRingFile">内置鸟鸣（CC0 录音）</option>
          <option v-for="r in al.userRings" :key="r.name" :value="'user:' + r.name">{{ r.name }}</option>
        </select>
        <button class="btn" :disabled="al.uploading" @click="ringFileInput?.click()">{{ al.uploading ? '上传中…' : '上传铃声' }}</button>
        <button class="btn" v-if="al.ringFile.startsWith('user:')" @click="al.deleteCurrentRing()">删除所选</button>
        <label>音量</label>
        <input v-model.number="al.volume" class="in" type="number" min="0" max="1" step="0.1" style="width:70px">
        <span class="dim" style="font-size:12px">上传的铃声存在本机（≤3MB，不随备份走，换设备需重新上传）</span>
      </div>
      <div class="form-row" style="gap:12px;align-items:center;margin-top:8px;flex-wrap:wrap">
        <label>航班落地铃声</label>
        <select class="in" v-model="al.travelRingFile" style="width:190px">
          <option value="">跟随全局</option>
          <option :value="al.builtinRingFile">内置鸟鸣（CC0 录音）</option>
          <option v-for="r in al.userRings" :key="r.name" :value="'user:' + r.name">{{ r.name }}</option>
        </select>
        <span class="dim" style="font-size:12px">想区分「落地」与「CD / 资源满」的声音时单独设置</span>
      </div>
      <input type="file" accept="audio/*" ref="ringFileInput" style="display:none" @change="onRingFile">
      <div class="form-row" style="gap:8px;margin-top:8px">
        <button class="btn" @click="al.test()">试听铃声</button>
        <button class="btn" :disabled="al.testing" @click="al.testFull()">{{ al.testing ? '触发中…' : '测试闹钟（完整效果）' }}</button>
        <button class="btn" @click="al.stop()">停止响铃</button>
        <button class="btn btn-pri" :disabled="al.saving" @click="al.save()">{{ al.saving ? '保存中…' : '保存提醒设置' }}</button>
      </div>
    </div>

    <div class="page-section card">
      <div class="panel-title">备份与恢复</div>
      <div class="dim" style="font-size:12px;margin-bottom:8px;line-height:1.8">
        自动备份 = 云端备份（只在下方 WebDAV 启用时运行，只存网盘、不写下载目录）；<b>未配置 WebDAV → 自动备份不运行</b>，数据保留在本机扩展存储（无网盘即无异地备份）。
        「完整备份」是手动动作：已启用网盘 → 只存云端；未启用 → 落本地 manual/时间戳/ 归档轮次，自动保留最近 {{ bk.rounds }} 轮。
        凭据（API key / FF Scouter key / 飞花 token）随备份走：恢复后自动补齐，无需重填；WebDAV 密码除外（它是够到备份的钥匙，不进备份文件）。
      </div>
      <div class="kv"><span class="k">备份去向</span><span>{{ bk.wdEnabled ? 'WebDAV 网盘（自动备份 → 云端）' : '未配置（自动备份不运行；数据保留在本机）' }}</span></div>
      <div class="kv"><span class="k">上次自动备份</span><span>{{ fmtTs(bk.lastAutoAt) }} <span v-if="bk.overdue" class="badge b-yellow">待备份</span></span></div>
      <div class="kv"><span class="k">上次完整备份</span><span>{{ fmtTs(bk.lastManualAt) }}</span></div>
      <div v-if="bk.lastError" class="kv"><span class="k">最近备份异常</span><span class="c-red">{{ bk.lastError }}</span></div>
      <div class="form-row" style="margin-top:8px;gap:16px">
        <label style="display:flex;align-items:center;gap:6px">
          <input type="checkbox" :checked="bk.autoEnabled" @change="onToggleAuto"> 自动备份（采集后 + 每周兜底；仅 WebDAV 启用时运行）
        </label>
        <label style="display:flex;align-items:center;gap:6px">提醒阈值
          <select class="in" style="width:110px" :value="bk.remindDays" @change="onRemindDays">
            <option :value="1">1 天</option>
            <option :value="3">3 天</option>
            <option :value="7">7 天</option>
            <option :value="14">14 天</option>
            <option :value="0">关闭</option>
          </select>
        </label>
      </div>
      <div class="form-row" style="gap:8px;margin-top:8px">
        <button class="btn btn-pri" :disabled="bk.running" @click="bk.autoNow()">立即备份</button>
        <button class="btn" :disabled="bk.running" @click="bk.manualNow()">完整备份（manual 轮次）</button>
      </div>

      <div v-if="bk.conflictCount" class="form-row" style="margin-top:10px;align-items:center;flex-wrap:wrap">
        <span class="badge b-yellow">跨设备同步冲突 {{ bk.conflictCount }} 行待裁决</span>
        <button class="btn" @click="openConflicts">打开裁决</button>
        <span class="dim" style="font-size:12px">裁决前冲突分片不上传也不被覆盖，其余数据照常同步</span>
      </div>

      <div class="panel-title" style="margin-top:16px">恢复</div>
      <div class="dim" style="font-size:12px;margin-bottom:8px;line-height:1.8">
        <b>换设备（主力路径）</b>：① 在下方「WebDAV 云备份」填好网盘、勾选启用并「保存并测试」→ ② 点「从云端恢复」。
        本地文件恢复是无网盘时的兜底：选整个备份目录（auto 或某轮 manual），或选单个备份 json。
      </div>
      <div class="form-row" style="gap:8px;align-items:center">
        <button v-if="bk.wdEnabled" class="btn btn-pri" :disabled="bk.importing" @click="onCloudRestore">从云端恢复</button>
        <button v-else class="btn" disabled title="未启用云备份：在下方「WebDAV 云备份」配置并保存后可用">从云端恢复（未启用云备份）</button>
        <button class="btn" :disabled="bk.importing" @click="folderInput?.click()">本地：选备份文件夹</button>
        <button class="btn" :disabled="bk.importing" @click="filesInput?.click()">本地：选单个文件</button>
      </div>
      <div class="form-row" style="margin-top:6px;align-items:center">
        <label class="dim" style="display:flex;align-items:center;gap:6px">
          <input type="checkbox" v-model="overwriteMode"> 覆盖已有记录（默认先到先得保留本机）
        </label>
      </div>
      <input ref="folderInput" type="file" webkitdirectory multiple style="display:none" @change="onPick">
      <input ref="filesInput" type="file" multiple accept=".json,application/json" style="display:none" @change="onPick">
    </div>

    <ConfigSyncPanel />

    <div class="page-section card">
      <div class="panel-title">WebDAV 云备份（可选）</div>
      <div class="dim" style="font-size:12px;margin-bottom:8px;line-height:1.8">
        对接任意标准 WebDAV 服务（坚果云 / InfiniCloud / Nextcloud / 自建…），服务器地址从网盘服务商处获取。
        启用后自动备份只存网盘：云端含 company/（公司数据）、logs/（日志按月，云端保留最近 3 个月）与其余单文件，云端永远=最新全量。
        凭据仅存本机 chrome.storage.local，不上传、不入备份文件；首次保存会弹一次浏览器授权（按填写的网盘地址）。
      </div>
      <div class="form-row">
        <label style="width:88px">服务器 URL</label>
        <input v-model="bk.wdUrl" class="in" style="flex:1" placeholder="WebDAV 入口地址（含路径）" @keydown.enter="onWebdavSave">
      </div>
      <div class="form-row">
        <label style="width:88px">账号</label>
        <input v-model="bk.wdUser" class="in" style="flex:1" autocomplete="off">
      </div>
      <div class="form-row">
        <label style="width:88px">应用密码</label>
        <input v-model="bk.wdPass" class="in" :type="showWdPass ? 'text' : 'password'" style="flex:1" placeholder="建议使用网盘提供的应用密码，而非主密码" autocomplete="off" spellcheck="false">
        <button class="btn" :title="showWdPass ? '隐藏密码' : '显示密码'" @click="showWdPass = !showWdPass">{{ showWdPass ? '隐藏' : '显示' }}</button>
      </div>
      <div class="form-row">
        <label style="width:88px">远端目录</label>
        <input v-model="bk.wdDir" class="in" style="width:200px" placeholder="TornWorkbench">
      </div>
      <div class="form-row" style="gap:8px;align-items:center;margin-top:8px">
        <label style="display:flex;align-items:center;gap:6px">
          <input type="checkbox" v-model="bk.wdEnabled"> 启用云同步
        </label>
        <button class="btn btn-pri" :disabled="bk.wdBusy" @click="onWebdavSave">保存并测试</button>
      </div>
      <div v-if="bk.wdEnabled" class="dim" style="font-size:12px;margin-top:6px">
        ✓ 云备份已启用：换设备恢复请到上方「备份与恢复 → 恢复」点「从云端恢复」。
      </div>
      <div class="kv" style="margin-top:8px">
        <span class="k">上次云同步</span>
        <span>{{ fmtTs(bk.wdLastSyncAt) }} <span v-if="bk.wdLastError" class="c-yellow">⚠ {{ bk.wdLastError }}</span></span>
      </div>
      <div v-if="bk.wdRemoteMeta" class="kv" style="margin-top:4px">
        <span class="k">云端上次更新</span>
        <span class="dim" style="font-size:12px">设备 {{ bk.wdRemoteMeta.deviceId.split('-')[0] }}<template v-if="bk.wdRemoteMeta.appVersion"> · v{{ bk.wdRemoteMeta.appVersion }}</template><template v-if="bk.wdRemoteMeta.lastSyncAt"> · {{ fmtTs(bk.wdRemoteMeta.lastSyncAt) }}</template></span>
      </div>
    </div>

    <div class="page-section card">
      <div class="panel-title">数据管理</div>
      <div class="dim" style="font-size:12px;margin-bottom:8px">
        清除本地 IndexedDB（快照/缓存/备注/设置）与本机保存的 API key / FF Scouter key，不影响游戏内任何数据。
      </div>
      <button class="btn btn-danger" @click="showWipe = true">清除全部本地数据</button>
    </div>

    <div class="page-section card">
      <div class="panel-title">行业分析数据</div>
      <div class="dim" style="font-size:12px;margin-bottom:8px">
        清空行业名录快照与周聚合（4 张表）。清空后下次同步会重建名录；<b>周历史若已备份</b>可从本地备份或云端恢复。
      </div>
      <button class="btn" :disabled="ind.loading" @click="showIndWipe = true">清除行业数据</button>
    </div>

    <div class="page-section card">
      <div class="panel-title">合规声明</div>
      <div class="dim" style="font-size:12px;line-height:1.8">
        本工具仅通过 Torn 官方 API（api.torn.com）只读获取数据，串行限速 1000ms（= 60 次/分，官方 100 次/分是<b>该账号所有 key 合计</b>，留 40 次给同账号的其他工具）；多标签页共用同一个 60 秒窗口，不会因为多开而翻倍。<br>
        帮派战目标看板的 BS/FF 估算来自第三方公开 API ffscouter.com（用户明确决策采用，请求中会携带你配置的 FF Scouter key）。<br>
        不代替玩家执行任何游戏内操作：不自动攻击、不批量私信；私聊按钮仅在你手动逐个点击时调起原生聊天窗。岗位分配建议仅供参考，请在游戏内自行调整。
      </div>
    </div>

    <AppModal :open="showIndWipe" @close="showIndWipe = false">
      <div class="panel-title">确认清除行业数据？</div>
      <div class="dim" style="margin-bottom:10px">将删除：行业名录快照（当前/上一份）、周聚合历史、同步元信息。周历史不可再生，请确认已备份。</div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn" @click="showIndWipe = false">取消</button>
        <button class="btn btn-danger" @click="onWipeIndustry">确认清除</button>
      </div>
    </AppModal>

    <AppModal :open="showWipe" @close="showWipe = false">
      <div class="panel-title">确认清除全部本地数据？</div>
      <div class="dim" style="margin-bottom:10px">将删除：快照、员工历史、Xan 缓存、岗位缓存、备注、设置与 API key。</div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button class="btn" @click="showWipe = false">取消</button>
        <button class="btn btn-danger" @click="onWipe">确认清除</button>
      </div>
    </AppModal>

    <AppModal :open="report !== null" @close="report = null" width="560px">
      <div class="panel-title">恢复结果</div>
      <div v-if="report" style="max-height:var(--list-max-h-sm);overflow-y:auto">
        <div v-for="(r, i) in report" :key="i" class="kv">
          <span class="k">{{ r.file }}</span>
          <span v-if="r.ok && r.stats" class="c-green">{{ r.label }}：新增 {{ r.stats.applied }} · 跳过 {{ r.stats.skipped }} · 覆盖 {{ r.stats.overwritten }}</span>
          <span v-else class="c-yellow">{{ r.reason }}</span>
        </div>
      </div>
      <div class="dim" style="margin-top:8px;font-size:12px">坏文件 / 未知域不影响其他文件导入；「跳过」= 本机已有且未勾选覆盖。</div>
      <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:10px">
        <button class="btn btn-pri" @click="report = null">好的</button>
      </div>
    </AppModal>
    <AppModal :open="conflictOpen" @close="conflictOpen = false" width="640px">
      <div class="panel-title">跨设备同步冲突（{{ items.length }} 行）</div>
      <div class="dim" style="font-size:12px;margin-bottom:10px">两边在最近一次同步之后都改了这些行，请逐行裁决；<b style="color:var(--accent,#27d2bf)">青色 = 本机</b>，<b style="color:#4da3e8">蓝色 = 云端</b>，表格只列有差异的字段；带「建议」徽章的行已按行内修改时间标出哪边较新。落选一方的值会自动归档，选错可找回。采集数据（经营/快照/周报/日志）已按行内时间自动合并，不在此列。</div>
      <div style="max-height:var(--list-max-h);overflow-y:auto;display:grid;gap:10px">
        <div v-for="it in items" :key="it.id" style="border:1px solid var(--border,#2e353d);border-radius:8px;padding:10px;display:grid;gap:8px">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <span class="dim" style="font-size:12px;font-family:var(--font-mono,monospace)">{{ fileLabel(it.domainId) }}</span>
            <b>{{ domainLabel(it.domainId) }} · {{ it.key }}</b>
            <span v-if="sugSide(it)" class="badge b-yellow" style="margin-left:auto">建议 · {{ sugSide(it) === 'local' ? '本机较新' : '云端较新' }}</span>
          </div>
          <!-- 2026-12-09 改版：色彩锚定（本机=品牌青 / 云端=蓝）+ 字段级 diff。
               旧版两卡同款 + 整值截 90 字符，嵌套值（如 deals.stats）的真正差异被截断埋掉，无法判断选谁。 -->
          <template v-if="diffOf(it).diffs.length">
            <div style="border:1px solid var(--border,#2e353d);border-radius:8px;overflow:hidden">
              <div style="display:grid;grid-template-columns:110px 1fr 1fr;background:rgba(255,255,255,.04)">
                <div class="dim" style="padding:5px 10px;font-size:12px">差异字段</div>
                <div style="padding:5px 10px;font-size:12px;color:var(--accent,#27d2bf)"><b style="color:inherit">■ 本机</b> · {{ tsLabel(it.local) }}</div>
                <div style="padding:5px 10px;font-size:12px;color:#4da3e8"><b style="color:inherit">■ 云端</b> · {{ tsLabel(it.remote) }}</div>
              </div>
              <div v-for="d in diffOf(it).diffs.slice(0, 8)" :key="d.path" style="display:grid;grid-template-columns:110px 1fr 1fr;border-top:1px solid var(--border,#2e353d)">
                <div class="dim" style="padding:5px 10px;font-size:12px;font-family:var(--font-mono,monospace);overflow-wrap:anywhere">{{ d.path }}</div>
                <div style="padding:5px 10px;font-size:13px;background:rgba(39,210,191,.06);overflow-wrap:anywhere">{{ d.lv }}</div>
                <div style="padding:5px 10px;font-size:13px;background:rgba(77,163,232,.06);overflow-wrap:anywhere">{{ d.rv }}</div>
              </div>
              <div v-if="diffOf(it).diffs.length > 8" class="dim" style="padding:5px 10px;font-size:12px;border-top:1px solid var(--border,#2e353d)">还有 {{ diffOf(it).diffs.length - 8 }} 项差异未列出</div>
            </div>
            <div v-if="diffOf(it).sameCount" class="dim" style="font-size:12px">其余 {{ diffOf(it).sameCount }} 项两边相同（{{ diffOf(it).sameSample.join(' · ') }}）</div>
          </template>
          <template v-else>
            <!-- 兜底：删 vs 改冲突 / 无叶子可列 → 保留旧的两卡整值展示 -->
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
              <div style="background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.1);border-radius:8px;padding:8px 10px;min-width:0" :style="pickStyle(it.id, 'local')">
                <div class="dim" style="font-size:12px"><b style="color:var(--accent,#27d2bf)">■ 本机</b> · {{ tsLabel(it.local) }}</div>
                <div style="font-size:13px;overflow-wrap:anywhere">{{ rowDisplay(it.local, it.domainId) }}</div>
              </div>
              <div style="background:rgba(255,255,255,.04);border:1px solid rgba(255,255,255,.1);border-radius:8px;padding:8px 10px;min-width:0" :style="pickStyle(it.id, 'cloud')">
                <div class="dim" style="font-size:12px"><b style="color:#4da3e8">■ 云端</b> · {{ tsLabel(it.remote) }}</div>
                <div style="font-size:13px;overflow-wrap:anywhere">{{ rowDisplay(it.remote, it.domainId) }}</div>
              </div>
            </div>
          </template>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <template v-if="!picks[it.id]">
              <button class="btn" style="color:var(--accent,#27d2bf);border-color:var(--accent,#27d2bf)" @click="setPick(it.id, 'local')">保留本机</button>
              <button class="btn" style="color:#4da3e8;border-color:#4da3e8" @click="setPick(it.id, 'cloud')">采用云端</button>
            </template>
            <template v-else>
              <span class="badge" :class="picks[it.id] === 'local' ? 'b-green' : 'b-yellow'">✓ {{ picks[it.id] === 'local' ? '保留本机' : '采用云端' }}</span>
              <button class="btn" style="padding:2px 8px;font-size:12px" @click="picks[it.id] = undefined">重选</button>
            </template>
          </div>
        </div>
        <div v-if="!items.length" class="dim">没有待裁决的冲突。</div>
      </div>
      <div class="dim" style="font-size:12px;margin-top:10px">已裁决 <b style="color:inherit">{{ resolvedCount }}</b> / {{ items.length }} · 全部裁决后点「继续同步」把结果推上云端</div>
      <div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap;align-items:center">
        <button class="btn" :disabled="resolvedCount === items.length" title="所有未裁决行以本机当前值为准，落选的云端值进归档可找回" @click="pickAll('local')">全部保留本机</button>
        <button class="btn" :disabled="resolvedCount === items.length" title="所有未裁决行以云端值为准写入本机，落选的本机值进归档可找回" @click="pickAll('cloud')">全部采用云端</button>
        <span style="flex:1"></span>
        <button class="btn" @click="conflictOpen = false">稍后处理</button>
        <button class="btn btn-pri" :disabled="resolvedCount < items.length || applying" @click="onResolve">继续同步</button>
      </div>
    </AppModal>
  </div>
</template>

<script setup lang="ts">
// 设置页（旧 js/pages/settings.js 的组件化，行为等价）：
// key 校验先行后存 / 仅保存时 userBasic 补玩家名 / 成功后跳员工页 / 阈值保存 / wipe 确认弹窗 / 备份与恢复
import { computed, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useSettingsStore } from '../lib/stores/settings';
import { useBackupStore, fmtTs } from '../lib/stores/backup';
import { useIndustryStore } from '../lib/stores/industry';
import { type FileImportResult } from '../lib/core/backup/io';
import { getDomain, rowTs, type ConflictDecision, type ConflictItem } from '../lib/core/backup/registry';
import { fmtDateTimeAuto } from '../lib/utils/format';
import { toast } from '../components/toast';
import AppModal from '../components/AppModal.vue';
import ConfigSyncPanel from './settings/ConfigSyncPanel.vue';
import { useAlarmStore } from '../lib/stores/alarm';

const st = useSettingsStore();
const router = useRouter();
const route = useRoute();
const bk = useBackupStore();
const ind = useIndustryStore();
const al = useAlarmStore();
const showIndWipe = ref(false);

/** 铃声上传：隐藏 file input 的引用与 change 处理 */
const ringFileInput = ref<HTMLInputElement | null>(null);
function onRingFile(e: Event): void {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  if (f) void al.uploadRing(f);
  input.value = ''; // 允许连续上传同名文件
}

async function onWipeIndustry(): Promise<void> {
  await ind.clearAll();
  showIndWipe.value = false;
  toast('已清除行业数据');
}
const showWipe = ref(false);
// 密钥/密码默认掩码：录屏、共享屏幕、远程协助时不该整串露在界面上。
// 例外：飞花 token 恒为明文（用户 2026-12-06 定：填了就应该展示，不需要隐藏）
const showMainKey = ref(false);
const showFfKey = ref(false);
const showW3bKey = ref(false);
const showWdPass = ref(false);

const TZ_PRESETS = [
  'Asia/Shanghai', 'Asia/Tokyo', 'Asia/Seoul', 'Asia/Singapore', 'Asia/Dubai',
  'Europe/London', 'Europe/Paris', 'America/New_York', 'America/Los_Angeles', 'UTC',
];
const tzInput = ref('Asia/Shanghai');
async function onSaveTz(): Promise<void> {
  if (await st.saveDisplayTz(tzInput.value)) tzInput.value = st.displayTz;
}

/** 读取失败时的「重新加载页面」：store 与各模块缓存不会自己刷新，整页重载是最可靠的路径 */
function reloadPage(): void { location.reload(); }

const folderInput = ref<HTMLInputElement | null>(null);
const filesInput = ref<HTMLInputElement | null>(null);
const overwriteMode = ref(false);
const report = ref<FileImportResult[] | null>(null);

// —— 跨设备同步冲突裁决（P3，docs/common/备份模块-需求文档.md §8.1；交互形态见 UI demo 定稿） ——
const conflictOpen = ref(false);
const picks = ref<Record<string, 'local' | 'cloud' | undefined>>({});
const applying = ref(false);
const items = computed<ConflictItem[]>(() =>
  // 有「较新」建议的行排前面（减少翻找），组内保持原顺序
  [...bk.conflicts].sort((a, b) => Number(!!sugSide(b)) - Number(!!sugSide(a))),
);
const resolvedCount = computed(() => items.value.filter((it) => picks.value[it.id]).length);

function openConflicts(): void { picks.value = {}; conflictOpen.value = true; }
function setPick(id: string, p: 'local' | 'cloud'): void { picks.value[id] = p; }
function pickAll(p: 'local' | 'cloud'): void { for (const it of items.value) if (!picks.value[it.id]) picks.value[it.id] = p; }

/** 裁决回填：resolveAll 内部已把全部清空的队列补传上云；有剩余行时保持弹窗可继续处理 */
async function onResolve(): Promise<void> {
  applying.value = true;
  try {
    const decisions: ConflictDecision[] = items.value.map((it) => ({ id: it.id, pick: picks.value[it.id] as 'local' | 'cloud' }));
    const remaining = await bk.resolveAll(decisions);
    picks.value = {};
    conflictOpen.value = false;
    toast(remaining === 0 ? '冲突已裁决并同步到云端' : `已裁决，剩余 ${remaining} 行待处理`, 'success');
  } catch (e) {
    toast('裁决失败：' + (e as Error).message, 'error', 5000);
  } finally {
    applying.value = false;
  }
}

function fileLabel(domainId: string): string {
  const d = getDomain(domainId);
  if (!d) return domainId;
  return d.group ? `${d.group}/${d.fileBase ?? d.id}.json` : `${d.fileBase ?? d.id}.json`;
}
function domainLabel(domainId: string): string { return getDomain(domainId)?.label ?? domainId; }

/** 行内容展示：剥掉 keyPath，优先取可读字段（备注文本 / 设置值），其余 JSON 截断；undefined = 该行已删除（删 vs 改冲突） */
function rowDisplay(row: Record<string, unknown> | undefined, domainId: string): string {
  if (!row) return '（该行已删除）';
  const d = getDomain(domainId);
  const rest: Record<string, unknown> = { ...row };
  if (d) delete rest[d.keyPath];
  for (const k of ['text', 'note', 'value']) {
    const v = rest[k];
    if (typeof v === 'string' && v) return v.length > 90 ? v.slice(0, 90) + '…' : v;
  }
  const s = JSON.stringify(rest) ?? '{}';
  return s.length > 90 ? s.slice(0, 90) + '…' : s;
}
function tsLabel(row: Record<string, unknown> | undefined): string {
  if (!row) return '该行已删除';
  const t = rowTs(row);
  // 「旧数据」：settings 行自 2026-12-09 起写入时才带 updated，老行没有行内时间，出不了较新建议
  return t ? '修改于 ' + fmtDateTimeAuto(t) : '无时间记录（旧数据）';
}
/** 建议：两边都有行内修改时间且不同 → 较新的一方（设备墙钟不参与） */
function sugSide(it: ConflictItem): 'local' | 'cloud' | '' {
  const lt = rowTs(it.local);
  const rt = rowTs(it.remote);
  if (lt === undefined || rt === undefined || lt === rt) return '';
  return lt > rt ? 'local' : 'cloud';
}
/** 选中态盒样式：胜出 = 对应侧颜色描边（本机青 / 云端蓝），落选 = 变暗 */
function pickStyle(id: string, side: 'local' | 'cloud'): Record<string, string> {
  const p = picks.value[id];
  if (!p) return {};
  if (p === side) return { borderColor: side === 'local' ? 'var(--accent,#27d2bf)' : '#4da3e8' };
  return { opacity: '0.42' };
}

// —— 字段级 diff（2026-12-09 改版，方案 A）：两边行剥掉 keyPath 与行内时间戳（ts/updated 由列头
//    展示，进 diff 只是噪音）后扁平化到叶子路径，只列差异叶子；相同叶子折叠计数。
//    settings 行的可读主体在 value 下，展示时剥掉 'value.' 前缀。 ——

interface LeafDiff { path: string; lv: string; rv: string; }
interface RowDiff { diffs: LeafDiff[]; sameCount: number; sameSample: string[]; }
const EMPTY_DIFF: RowDiff = { diffs: [], sameCount: 0, sameSample: [] };
const DIFF_META_KEYS = ['ts', 'updated'];
const DIFF_MAX_LEAVES = 40;

const diffMap = computed(() => {
  const m = new Map<string, RowDiff>();
  for (const it of items.value) m.set(it.id, computeRowDiff(it));
  return m;
});
function diffOf(it: ConflictItem): RowDiff { return diffMap.value.get(it.id) ?? EMPTY_DIFF; }

function flattenLeaves(v: unknown, prefix: string, out: Map<string, unknown>): void {
  if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) flattenLeaves(val, prefix ? `${prefix}.${k}` : k, out);
  } else {
    out.set(prefix, v);
  }
}

// 时间戳叶子识别：路径以 At/Ts 结尾（lastPollAt / bountyTs / lastActionTs…）且值落在
// epoch 合理区间（秒或毫秒，2001-09 ~ 2096-05）→ 转可读日期，epoch 原值判断不了新旧。
// 区间 + 后缀双重门槛避免误伤普通数字字段（如 hits/counts，即便撞上后缀也几乎到不了 1e9）。
const TS_LEAF_RE = /(?:At|Ts)$/;
/** 时间戳叶子判定：路径以 At/Ts 结尾且值是落在 epoch 合理区间（2001-09 ~ 2096-05）的有限数字，兼容秒/毫秒 */
function isTsLeaf(v: unknown, path: string): boolean {
  return typeof v === 'number' && Number.isFinite(v) && v >= 1e9 && v < 4e12 && TS_LEAF_RE.test(path);
}
function fmtLeaf(v: unknown, path = ''): string {
  if (v === undefined) return '（无）';
  if (isTsLeaf(v, path)) return fmtDateTimeAuto(v);
  if (typeof v === 'string') return v.length > 60 ? v.slice(0, 60) + '…' : v;
  const s = JSON.stringify(v) ?? String(v);
  return s.length > 60 ? s.slice(0, 60) + '…' : s;
}
/** 两边都是同一时间戳字段且不等 → 较新一侧追加「（较新）」，裁决时不用自己心算日期先后 */
function withNewerMark(lv: unknown, rv: unknown, path: string, ltxt: string, rtxt: string): [string, string] {
  if (isTsLeaf(lv, path) && isTsLeaf(rv, path) && lv !== rv) {
    return Number(lv) > Number(rv) ? [ltxt + '（较新）', rtxt] : [ltxt, rtxt + '（较新）'];
  }
  return [ltxt, rtxt];
}

function leafPath(p: string): string { return p === 'value' ? '值' : p.replace(/^value\./, ''); }

function computeRowDiff(it: ConflictItem): RowDiff {
  if (!it.local || !it.remote) return EMPTY_DIFF;
  const strip = (row: Record<string, unknown>): Record<string, unknown> => {
    const rest = { ...row };
    const d = getDomain(it.domainId);
    if (d) delete rest[d.keyPath];
    for (const k of DIFF_META_KEYS) delete rest[k];
    return rest;
  };
  const lm = new Map<string, unknown>();
  const rm = new Map<string, unknown>();
  flattenLeaves(strip(it.local), '', lm);
  flattenLeaves(strip(it.remote), '', rm);
  const diffs: LeafDiff[] = [];
  let sameCount = 0;
  const sameSample: string[] = [];
  for (const [p, lv] of lm) {
    if (!rm.has(p)) { diffs.push({ path: leafPath(p), lv: fmtLeaf(lv, p), rv: '（云端无此字段）' }); continue; }
    const rv = rm.get(p);
    if (JSON.stringify(lv) !== JSON.stringify(rv)) {
      const [ltxt, rtxt] = withNewerMark(lv, rv, p, fmtLeaf(lv, p), fmtLeaf(rv, p));
      diffs.push({ path: leafPath(p), lv: ltxt, rv: rtxt });
    }
    else { sameCount++; if (sameSample.length < 3) sameSample.push(leafPath(p)); }
  }
  for (const [p, rv] of rm) {
    if (!lm.has(p)) diffs.push({ path: leafPath(p), lv: '（本机无此字段）', rv: fmtLeaf(rv, p) });
  }
  diffs.sort((a, b) => a.path.localeCompare(b.path));
  return { diffs: diffs.slice(0, DIFF_MAX_LEAVES), sameCount, sameSample };
}

const LEVELS: Record<number, string> = { 1: 'Public Only', 2: 'Minimal Access', 3: 'Limited Access', 4: 'Full Access' };
const FULL_LEVEL = 4;

onMounted(async () => {
  if (route.hash === '#oracle') {
    setTimeout(() => document.getElementById('oracle')?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 50);
  }
  await st.init();
  await al.init();
  tzInput.value = st.displayTz;
  await bk.refresh();
  await bk.loadWebdavForm();
});

// 手动「立即备份」在 SW 里检出冲突 → 自动弹裁决弹窗（conflictPromptId 由 store 自增）
watch(() => bk.conflictPromptId, (v) => { if (v) openConflicts(); });

async function onWipe() {
  await st.wipe();
  showWipe.value = false;
  // 旧版 wipe 后停留设置页并重绘——响应式下状态已清空，无需额外动作
}

function onToggleAuto(e: Event) { void bk.toggleAuto((e.target as HTMLInputElement).checked); }
function onRemindDays(e: Event) { void bk.saveRemindDays(Number((e.target as HTMLSelectElement).value)); }

async function onPick(e: Event) {
  const input = e.target as HTMLInputElement;
  const files = Array.from(input.files ?? []);
  input.value = '';                                   // 允许重选同一文件
  if (!files.length) return;
  report.value = await bk.restore(files, overwriteMode.value ? 'overwrite' : 'merge');
}

function onDmBridge(e: Event) { void st.setDmBridge((e.target as HTMLInputElement).checked); }

async function onWebdavSave() {
  await bk.saveWebdav();
}

async function onCloudRestore() {
  try {
    report.value = await bk.restoreCloud(overwriteMode.value ? 'overwrite' : 'merge');
  } catch (e) {
    toast('云端恢复失败：' + (e as Error).message, 'warning', 5000);
  }
}
</script>
