---
status: accepted
---

# 网页端触控板双指滑动导航

在主窗口加载的网页端里支持触控板双指横向滑动返回与前进，覆盖 Windows、macOS、Linux 三个平台，默认始终开启，不新增用户偏好开关。本次不顺带扩展鼠标侧键或键盘快捷键。

## 为什么由客户端自己接管而非依赖 Chromium 原生实现

Electron 的 `BrowserWindow` 不包含 Chrome 浏览器壳层的 `OverscrollHistoryNavigation` UI，命令行开关 `--enable-features=TouchpadOverscrollHistoryNavigation` 在 Electron 窗口中不可靠；macOS 的 `BrowserWindow` `swipe` 事件只对应系统三指轻扫，不覆盖双指滑动。因此由客户端在 preload 监听横向 `wheel` 事件、驱动视觉指示器，并通过主进程调用 `webContents.navigationHistory` 完成导航。

## 作用范围与导航历史边界

- 滑动导航只在**网页端 (web UI)** 生效，**登录页**禁用。
- 登录进入网页端以及登出回到登录页时，主窗口在对应导航提交后清空 `webContents.navigationHistory`（保留当前条目，清除其余条目）。否则登录页与网页端会留在同一条历史栈里，在网页端首页右划会退回登录页，在登录页左划会跳回登出前的网页端。
- 能否返回/前进以主进程 `webContents.navigationHistory.canGoBack()` / `canGoForward()` 为准：渲染进程的 `window.history` 只暴露 `length`，无法获知当前指针位置，不能判断能否前进或返回。当前方向不可导航时不显示指示器，也不触发导航。

## 冲突屏蔽与禁用条件

- **可横向滚动容器内完全屏蔽**：向上检查事件目标及其祖先元素，只要存在 `overflow-x` 为 `auto`、`scroll` 或 `overlay` 且内容实际横向溢出（`scrollWidth > clientWidth + 1`）的容器，无论该容器当前是否已经滚到边界，均不触发滑动导航。要求实际溢出是为了避免网页端随手声明 `overflow-x: auto` 导致无横向溢出区域误被屏蔽。
- **网页端全屏禁用**：`document.fullscreenElement !== null` 时（例如关闭 MPV 接管开关、用网页播放器全屏播放时）禁用，防止误触退出播放页。
- **修饰键与纵向滚动屏蔽**：按下 `Ctrl`、`Meta`、`Alt`、`Shift` 任一修饰键时忽略（避免与 `Shift+滚轮` 横滚或缩放冲突）；手势判定以纵向滚动为主时锁定本次手势，期间不再切入横向导航。

## 方向语义与视觉反馈

- 直接采用标准 `wheel` 事件的 `deltaX` 语义：`deltaX < 0` 对应返回，`deltaX > 0` 对应前进（在 macOS / Windows 默认自然滚动下即“双指右划返回、双指左划前进”）。Web/Electron 无法跨平台可靠读取操作系统的“自然滚动”设置，因此跟随系统滚动方向，不做额外反转猜测。
- 滑动过程中在窗口左/右边缘垂直居中显示轻量级浮动箭头指示器（`pointer-events: none`，不与顶部自定义标题栏重叠）：随横向位移滑出，达到阈值时高亮表示可触发，未达标或滑回取消时缩回。

## 手势结算与抬手检测

Electron 45 已移除旧版的 `scroll-touch-begin` / `scroll-touch-end` 事件（核对 `node_modules/electron/electron.d.ts`）。实机测试表明以下单一方案均不理想：
- 等整个 `wheel` 事件流停顿或只等 `gestureScrollEnd`：慢速停止抬手时 `gestureScrollEnd` 立即到达，但快速甩手抬起后 Chromium 浏览器侧 `FlingController` 接管惯性滚动（不转发 `gestureFlingStart`），`gestureScrollEnd` 会延后 2–3 秒直到惯性归零才发出，导致明显停滞。
- 累计位移刚达阈值或靠 `tracking` 停顿超时触发：手指尚未离开触控板（按住悬停或慢拖）就会提前切页。

因此结合两条严格不误触的抬手路径：
1. **慢速/悬停抬手**：主进程监听 `webContents` 的 `input-event`，收到 `gestureFlingStart` 或 `gestureScrollEnd` 时向网页端推送 `swipe-gesture-end`；preload 在 `tracking` 期间不启停顿超时，手指按住悬停或慢拖绝不触发，抬手即结算。
2. **快速甩手抬起（Fling 惯性期）**：仅当累计位移已达阈值（120px）、出现高速峰值（单帧 `≥ 28px`）且随后连续 5 帧纯水平非递增衰减（至少 3 次严格递减并回落至峰值 75% 以下）时，判定已进入系统惯性滑行阶段，立即结算并进入 `locked-out` 吞掉剩余数秒惯性尾巴。窗口失焦（`blur`）时直接取消隐藏指示器。

## 备选方案

- **在横向滚动容器到达边界后允许重新起手触发导航（类浏览器习惯）**：放弃。网页端包含大量海报横排和选集列表，保守地在可横向滚动容器内一律屏蔽更不易误触。
- **仅等待 `wheel` 事件流停顿后再触发导航**：放弃。实机测试中触控板松手后的惯性滚动持续数秒，导致页面切换明显停滞。
- **位移达阈值、减速检测或停顿超时自动触发导航**：放弃。实机测试中会在手指尚未离开触控板时误触发切换。
- **macOS 借由 `scroll-touch-begin` / `scroll-touch-end` 精确判断抬手**：放弃。Electron 45 已移除这两个事件。
- **作为用户偏好提供开关**：放弃。当前无明确关闭需求，保持托盘菜单和登录页设置面板简洁。
