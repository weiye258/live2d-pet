# Live2D / VRM 桌宠 · SillyTavern 扩展

在 SillyTavern 页面里挂一层透明桌宠：**支持 Live2D 和 VRM 模型**，随回复和你自己发的消息播动作/表情（用户消息不朗读）、切换角色卡自动换模型、可拖动、可调大小、可接 TTS。

本扩展只是一个**薄接入层**，模型渲染、动作触发、TTS 转发都由 **termun-pet（桌宠服务）** 提供。所以需要两边都跑起来：

```
Termux / PC 里的酒馆 (127.0.0.1:8000)
        └── 本扩展（页面浮层）──► 桌宠服务 (127.0.0.1:8740) ──► 模型 / st-pet.js / TTS
```

## 安装（酒馆扩展管理器）

1. 确保这个仓库是 **public**（酒馆用 `git clone` 安装，私有仓库会失败）；设备上要有 `git`（Termux：`pkg install git`）。
2. 打开酒馆 → 顶部「扩展」（拼图图标）→ **安装扩展** → 粘贴本仓库地址  
   `https://github.com/weiye258/live2d-pet`
3. 安装完成后刷新酒馆页面。
4. 打开「扩展设置」，找到 **Live2D / VRM 桌宠**：
   - **桌宠服务地址**：默认 `http://127.0.0.1:8740`（桌宠服务和酒馆在同一台设备时用这个）；
   - 点 **保存并连接**，状态显示 `✓ 桌宠服务在线`；
   - 勾上 **启用桌宠**，页面刷新后桌宠出现。
5. 角色右上角的齿轮 ⚙（跟着模型走）可切换当前角色卡的模型（Live2D 和 VRM 都在下拉里，会写进该角色卡，切角色自动跟随）、调大小、**拖动角色时**（`移动位置` / `旋转角度` 两种模式可切换；旋转模式按住角色拖动：左右拖 = 左右转，上下拖 = 上下翻，以肚子为中心位置不动，手机触摸同样可用；VRM 模型是真 3D 旋转，能看到侧面/背面；Live2D 是 2D 贴图只能纸片式翻转，想要立体感请绑 VRM）、**不透明度**（挡字时调低）、**左右翻转**（可「复位外观/角度」）、**角色穿透**（勾选后桌宠不再拦截鼠标/触摸，点击直接落到后面的酒馆界面；齿轮和面板会隐藏，要恢复请到酒馆「扩展设置 → Live2D / VRM 桌宠」取消「角色穿透」）、开关 TTS。
6. 把酒馆自带的旧 `Live2d` 扩展关掉，避免两个模型叠在一起。

> 桌宠服务没启动时，扩展会提示「连不上桌宠服务」。先启动桌宠服务再点保存。

## 手机 Termux 步骤

### 1. 装运行环境

```sh
pkg update && pkg install nodejs-lts git
```

### 2. 把桌宠代码放到 Termux 家目录

桌宠服务是纯 Node、零 npm 依赖，不需要 `node_modules`；`models/live2d`（约 14MB）必须带。

- **用 Live2D**：`models/live2d/` 即可。
- **用 VRM**：还要带 `st-vrm-adapter.js`、整个 `lib/vrm/`（里面的 `.st.js` 副本已随代码生成好）、你要用的 `models/vrm/*.vrm`（单个 22MB~177MB，按需拷）、`models/vrm/idle_loop.vrma`、`models/vrm/actions/` 顶层 11 个 `.vrma` + `shapeweld/`（约 6MB）。`models/vrm/actions/kks`、`models/vrm/actions/pair` 和 `houjou_full.vrm` 这类双人/成人资源不用拷（酒馆版不加载）。

- 代码已经在 Termux 家目录：`~/termun-pet`（推荐；也就是 `/data/data/com.termux/files/home/termun-pet`）
- 或代码在手机共享存储（文件管理器里放到了内部存储根目录）：

```sh
termux-setup-storage          # 首次需要授权存储权限
cp -r /sdcard/termun-pet ~/termun-pet
```

### 3. 启动桌宠服务（手动）

```sh
cd ~/termun-pet
sh start-termux.sh
```

或等价的两行：

```sh
termux-wake-lock
node server.js
```

看到 `Live2D 桌宠` 服务监听的输出后，先在手机浏览器开一次  
`http://127.0.0.1:8740/api/models`，能返回 JSON 就说明服务正常。  
Termux 窗口切后台别被系统杀：设置 → 应用 → Termux → 电池 → 不限制；再执行过 `termux-wake-lock`。

### 4. 酒馆里配置

按上面「安装」步骤装扩展，地址填 `http://127.0.0.1:8740`（同一台手机），点「保存并连接」→「启用桌宠」。

### 5. TTS（可选，用电脑的 OmniVoice）

TTS 不走扩展，走桌宠服务的 `config.json`：把 `tts.enabled` 设 `true`，`tts.base` 指向电脑上的语音服务（如 `http://192.168.x.x:9881`，电脑侧需监听 `0.0.0.0` 并放行防火墙）。不能用就在桌宠齿轮面板里关掉 TTS。

## 更新

酒馆「管理扩展」里对本扩展点「更新」（就是 `git pull`），或 `cd <酒馆>/data/<用户名>/extensions/live2d-pet && git pull`。

## 常见问题

| 现象 | 处理 |
|---|---|
| 扩展设置里显示「连不上桌宠服务」 | 先确认 Termux 里 `node server.js` 还在跑；浏览器打开 `http://127.0.0.1:8740/api/models` 验证 |
| 装扩展时失败 / 超时 | 仓库不是 public，或设备连不上 GitHub（换网络/代理，或换任意可 `git clone` 的地址） |
| 页面有两个模型重叠 | 关掉酒馆旧的 `Live2d` 扩展 |
| 角色卡没模型 | 酒馆里选中角色 → 点角色右上角的齿轮 ⚙ → 选模型（Live2D / VRM 都有），绑定会存进该角色卡 |
| 选了 VRM 提示「VRM 模块加载失败」 | 确认桌宠目录里有 `st-vrm-adapter.js` 和 `lib/vrm/*.st.js`、`lib/vrm/loaders/*.st.js`、`lib/vrm/utils/BufferGeometryUtils.st.js` |
| VRM 只有待机没有动作 | 确认 `models/vrm/actions/` 下有 `.vrma`（至少顶层 11 个 + `shapeweld/`），`models/vrm/idle_loop.vrma` 可选 |
| 说了「结束」还在循环 | 只对 VRM 生效；「结束」要单独成词（如「好了，结束。」或标签 `[结束]`），且别的动作不能同时命中；双人动作首次播放要等 116MB 伙伴模型加载完 |
| 说「加快」没反应 | 只对 VRM 生效；「加快 / 快一点 / 动作快点」每次 +0.5x（最高 3x），「放慢 / 慢一点」-0.5x（最低 0.5x），「正常速度」回 1x；toast 会显示当前倍速 |
| 回复或我发的消息没有动作 | 角色卡/预设里约定 `[开心][害羞][惊讶][生气]` 这类标签，或直接说「挥手/点头/跳舞」等关键词；VRM 还会按动作库/双人动作名匹配（如「抱膝正常位」），双人动作用到 `actions/pair/` 片段和 `houjou_full.vrm`（首次播放要加载几秒） |
| 角色太大挡住酒馆按钮点不到 | 在桌宠面板勾「角色穿透」，或到酒馆「扩展设置 → Live2D / VRM 桌宠」勾「角色穿透」：之后再点角色会直接点到后面的酒馆界面（拖动/旋转同时停用）；要恢复拖动，回扩展设置取消勾选即可 |

## 文件

- `manifest.json` — 酒馆扩展清单（必须在仓库根目录，酒馆靠它识别扩展）
- `index.js` — 接入层：监听酒馆消息/切换角色事件，加载桌宠运行时，写角色卡模型绑定
- `style.css` — 扩展设置面板样式
- `live2d-pet-plugin/index.js` — 可选：酒馆**服务端插件**，让酒馆启动时自动拉起桌宠服务（需酒馆 `config.yaml` 开 `enableServerPlugins: true`，把本目录拷到酒馆 `plugins/live2d-pet/`；不装也能用，手动 `node server.js` 即可）
