---
status: accepted
---

# MPV 播放器集成事实

`src/modules/players/impl/mpv.ts` 通过 `node-mpv-2` 驱动 MPV 播放。IPC 地址命名与清理时机见 [ADR-0011](0011-platform-behavior-facts.md)。

## 开播顺序

- 播放器只有一个开播入口 `playList(list)`，`list` 是 `Promise<PlayList | null>`（`PlayList` 即 `{ items, pos }`，null 表示没有可播的）。先启动 MPV（`start()`），就绪后再等 `list` 兑现，拿到播放列表后写播放列表文件并装载。MPV 启动和准备播放列表因此可以同时进行。
- 返回 true：这次播放由 MPV 退出后的 EXIT 收尾。返回 false：由一次播放的状态 module（`runPlayback`）收尾，不发 EXIT，不写进度。
- MPV 已就绪、`list` 还没兑现时，有四种收尾，都返回 false、不发 EXIT、不留下 MPV 进程：
  - `list` reject，且之前没有请求停止：和装载失败走同一条路径，记一行 error `加载播放列表失败: …`，报一次 ERROR，停下 MPV。播放模块收到 ERROR 不再另记日志，一次失败只有一行。
  - `list` 兑现为 null：停下 MPV，不发 ERROR。为什么没有可播的由开播编排自己记日志，例如播放列表为空记一行 warn。
  - 请求停止：按启动期间停止处理，不发 ERROR，停下 MPV。`list` 之后再兑现也不装载。
  - MPV 自己退出：这次播放结束。`list` 之后再兑现也不装载。
- 开播编排（`src/modules/playback/play.ts`）收到播放请求后只先确认找得到 MPV（找不到就提示，不读当前登录，不发飞牛影视服务请求），随即创建播放器并调用 `playList`。传入的 `list` 依次读当前登录、请求播放信息和列表、开播放会话（含预取）、拼出播放地址；其中任何一步失败都让 `list` reject，这次播放按上面的规则收尾。`playList` 返回或请求停止之后，这次播放就结束了：准备播放列表停在下一步之前，`list` 兑现为 null，不再发飞牛影视服务请求，不开播放会话，不清零。
- 播放器事件处理在拿到播放信息之后才有飞牛影视服务客户端。`list` 兑现之前只会有 STARTUP、ERROR，不需要它。
- 从头播放的清零在播放会话开好之后、`list` 兑现之前排进写入队列，所以排在第一次进度回传之前；准备播放列表中途失败或这次播放已经结束时不清零。

## 播放列表与 `path` 事件

- MPV 的 `path` 属性会原样报回 M3U8 播放列表里的地址，因此按 `item.playLink === mpvPath` 反查当前播放项。
- 加载播放列表时，MPV 最先报出的 `path` 是 `.m3u8` 播放列表文件本身，在播放列表项里找不到，直接忽略。
- 从播放列表第 N 项开播时，加载前把 `playlist-start` 设为 N，`loadlist` 完成后（成功或失败）复原为 `auto`，MPV 直接打开第 N 项。不在加载后再设 `playlist-pos`：`loadlist` 会先打开第 1 项再切走，第 1 项白白被打开、续播跳转，还可能被当作离开而把它的播放进度写成 0。不调用 `node-mpv-2` 的 `jump(pos)` 也是同样的原因，它还会另开一条 `observeSocket`，先 `await setProperty('playlist-pos', pos)` 之后才注册 `data` 监听等待 `start-file` 与 `playback-restart`，容易错过事件；且它没有时间超时和连接关闭处理，也没有捕获连接回调里的异常，会导致 Promise 永久挂起或产生未处理拒绝。
- `node-mpv-2` 的 `loadPlaylist` 在打开的项加载失败时，报错里的文件名取自 `playlist/0/filename`，总是第 1 项。从第 N 项开播时，`mpvProcess.ts` 改用 `playlist/N/filename`。
- 一次播放开头那一项的续播位置随 `loadPlaylist` 交给适配器，适配器在 `loadlist` 前把 MPV 的 `start` 设为这个秒数，MPV 直接从续播位置开流，不先从起点打开再跳转；这一项不发跳转。续播位置为 0（接近片尾、从头播放、没有播放进度）时不设 `start`。`loadlist` 完成后（MPV 报出 `file-loaded` 或 `end-file`，成功或失败）适配器先复原 `playlist-start`，再把 `start` 复原为 `none`（`--start` 的默认值），之后切到的项不继承。MPV 在发出 `file-loaded` 之后、进入播放循环之前读 `start`，这段时间不处理客户端命令，所以收到 `file-loaded` 再复原不会抢在这一项读 `start` 之前；在 `start-file` 时复原就太早了，打开播放源期间 MPV 会处理命令。MPV 0.28 起 `start` 才接受 `none`，更老的版本拒绝时改设 `0`，之后切到的项开头多一次跳到 0 秒。
- 之后自动或手动切到的项（包括切走再切回开头那一项）仍靠跳转续播：播放项开始后每 250ms 调一次 `seekTo`，直到 MPV 接受：播放源还没加载好时 MPV 拒绝跳转。最多重试 30 秒，留给 MPV 加载播放源；超过就当续播失败，只记日志，MPV 从头播放，不发 ERROR。MPV 切到别的播放项（`path` 又变了，包括切走再切回）后旧的那轮重试立即停止，否则上一项的续播位置会跳到新播放项上。

## 字幕名称

- 下载到本地的字幕文件名带有 `<原始字幕名>@...` 后缀，交给 MPV `addSubtitles` 前按 `@` 截断取前半段作为显示名称。

## 播放事件与进度回传

- `ITEM_END` 只表示一个播放项结束了播放（播放器切到下一项），不含“看完了”的判断；够不够格标记已观看由播放模块判定。
- 只有开始播放过的播放项才报 `ITEM_END` 和 `PROGRESS`：MPV 为它报出过播放时间位置（`timeposition`）才算开始播放，续播跳转报出的 `seek` 不算。没开始播放就被切走的项不报 `ITEM_END`；它的续播跳转也不报 `PROGRESS`。
- 正常退出时当前项还没开始播放，`EXIT` 照常报出，但退出状态不带播放项（`itemGuid` 为空），播放模块不写入任何播放进度。
- MPV 异常退出时不写最终播放进度，不能取代排队的进度回传。
- `STARTUP` 报开播阶段，只报一次播放开头的那一项，按顺序各最多一次：`MPV_READY`（`start()` 成功，IPC 可用，可能早于播放列表到达）、`ITEM_LOADING`（MPV 报出这一项的 `path`）、`FIRST_FRAME`（之后 `video-out-params` 有值）、`PLAYING`（之后 `core-idle` 变为 false，音频输出已初始化、播放开始推进）。不用 `vo-configured` 判断首帧：客户端带 `--force-window=immediate` 启动，窗口一出现它就是 true；`video-out-params` 在开始加载之前的值（空窗口）也不算。这一项还没报 `PLAYING` 时 MPV 切到别的项，之后不再报。适配器在 `start()` 里 observe 这两个属性。
- 播放模块（`src/modules/playback/startupTiming.ts`）从收到播放请求起计时，收到 `PLAYING` 时写一行 info `开播耗时（播放项 <id>）：MPV 就绪 …ms，开始加载 …ms，首帧 …ms，开始出声 …ms`；一次播放在此之前就结束（`playList` 返回 false 或收到 `EXIT`）时写同样一行，标“没开始播放”，只列已到达的阶段。一次播放只写一行，只含播放项 id 和毫秒数。
- 接近片尾是播放进度达到总时长的 98%（`src/modules/playback/nearEnd.ts`）。总时长不大于 0 时一律不算接近片尾：直链类播放源拿不到可靠时长，宁可漏判也不误判；这时打开播放项也不续播。
- 一次播放的写入（`src/modules/playback/writeQueue.ts`）按到达顺序逐条写，前一条完成或失败才开始下一条，播放进度不会被较早发出、较晚完成的请求倒退回去。只有排队还没开始的进度回传会被取代：新的进度回传取代旧的；`final`（离开播放项时写最终进度和已观看）取代同一播放项排队的进度回传；`other`（不写进度的操作，例如 MPV 异常退出时只记日志，不写最终播放进度）只排在前面的写入之后，不取代任何写入，一次播放要等它和前面的写入都完成才结束。返回的 Promise 在这条写完或被取代时兑现，不 reject。

## MPV 进程

`src/modules/players/impl/mpvProcess.ts` 是 MPV 进程的适配器，`node-mpv-2`、它的 patch 和库的私有字段只在这里用到；`MpvPlayer` 只通过它的接口拿属性变化、时间位置、跳转和退出，测试用 `tests/helpers/fakeMpvProcess.cjs` 代替它。适配器保证：

- `start()` 要么成功，要么 reject 且不留下 MPV 进程；reject 时不报退出。启动期间被 `stop()` 也按 reject 处理，`playList` 返回 false，不发 ERROR 也不发 EXIT，一次播放由 `runPlayback` 收尾；`start()` 成功后、播放列表到达之前被 `stop()` 的收尾见上文“开播顺序”；播放列表到达后、加载完之前被 `stop()` 时 `playList` 返回 true，一次播放等 MPV 退出后的 EXIT 收尾，最终播放进度照常写回。
- `start()` 成功后退出恰好报一次，报出时 MPV 已经退出、Unix socket 文件已经删掉，之后不再有任何事件；`stop()` 之后只会再报退出，命令一律 reject。
- 退出只看库私有的子进程字段 `mpvPlayer` 的 `exit`，不看库的 `quit`/`crashed`。客户端自己 `stop()` 的退出码记 0（正常退出，写最终播放进度），被信号终止或退出码未知记 1，其余用 MPV 的真实退出码，例如崩溃是 4。`stop()` 不当场报退出，MPV 一直不退出时由一次播放的停止超时兜底。`tests/mpvProcess.test.cjs` 用真实的库加替换的 `child_process` 钉住这个私有字段，升级库后字段改名会失败。

`node-mpv-2` 本身的行为，适配器据此补齐：

- 没有指定 `ipc_command` 时库在每次 `start()` 前执行 `mpv --version`，只为判断 IPC 参数叫 `--input-ipc-server`（MPV 0.17 起）还是 `--input-unix-socket`，每次播放多起一个进程。构造时传 `ipc_command: '--input-ipc-server'`，最低支持 MPV 0.17；附带 MPV 是 v0.42。`patches/` 给库的类型补上这个选项。
- `auto_restart` 默认开启：MPV 崩溃（退出码 4）后库先在后台重启一个 MPV，再发 `crashed`，重启出来的 MPV 不属于任何一次播放。构造时传 `auto_restart: false`。
- 退出码不是 0 或 4（包括被信号终止）时库什么事件都不发。
- `quit()` 和库自己的 `close` 处理都会摘掉子进程的全部 `close`、`error` 监听，所以适配器监听的是 `exit`，kill 前重新挂上 `error` 监听，`kill()` 发不出信号时不成为未捕获异常。
- 库的 `start()` 原本只等 stdout 的 `Listening to IPC socket` 和 observe socket 的 idle，子进程在这之前退出时永远不兑现；子进程的 `error` 和两条连接的 `error` 也没人监听，会成为未捕获异常。`patches/` 里给 `start()` 补上：从 spawn 到启动完成期间，子进程 `exit`、子进程 `error`、连接 `error` 都让 `start()` reject，并断开连接、摘掉 stdout 监听。
- 库在 `start()` 完成后给子进程挂的 `error` 监听调用 `this.errorHandler(error)`，但构造函数里的 `this.errorHandler = new ErrorHandler()` 遮住了同名的方法，监听会抛出 `TypeError`，播放中子进程的 `error` 因此成为未捕获异常。`patches/` 把这个监听改成只在 `debug` 时打印。子进程的 `error` 不结束播放。
- `start()` 没有完成时库的主连接没连上，`quit()` 发不出 `quit` 命令（向没连上的 socket 写入还会抛出未捕获的 `ERR_SOCKET_CLOSED`），所以这时停止直接 kill 子进程；还没 spawn 时等 `start()` 结束再 kill。`start()` 完成后 `quit()` 失败也退而 kill。`kill()` 失败时当场删 Unix socket 文件。
- `start()` 连上已有的 MPV 时没有子进程，适配器报不出退出；每次播放的 IPC 地址都是新的（ADR-0011），正常使用不会接管。

## `node-mpv-2` 的连接（`tests/mpvIpc.test.cjs`）

- `start()` 连上已有的 MPV 时直接接管，不启动子进程，测试借这条路径用假的 JSON IPC 服务端驱动库的公开接口。`start()` 的探测连接一直不关，最后一个连接才是库的主连接。收到 `seek` 事件后库另开一个连接等 `playback-restart`。
