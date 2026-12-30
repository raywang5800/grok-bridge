# Grok Bridge 0.1.2

[English](README.md) · [MIT 许可证](LICENSE)

**把终端里的 Grok 评审带到桌面，再让写代码的 AI 接着问。** 在 macOS 上，Codex、Claude Code 或脚本可以通过 Grok Bridge 发起评审，也可以把已有的本地 Grok CLI 对话放到 Grok Build 桌面端对应的仓库下，保留原会话 ID 和历史。

> 同一条会话一次只在一端发消息。Bridge 按需同步，不依赖 Agent Worker。模型请求仍会发给 Grok，请只提供允许分享的内容。

## 为什么需要它

你在桌面端补充了一个关键条件，随后又让终端里的助手继续评审。直接用 `grok --resume` 续聊，可能漏掉刚才的桌面对话。通过 Bridge 发送时，它会先取回桌面新增的消息，再把本轮结果同步回去。如果两边的历史已经分叉，它会停下来，避免覆盖记录。

| 使用场景 | 怎么配合 |
| --- | --- |
| 独立复核 | 让 Grok 单独看改动，先找反例，再由主助手对照另一位 AI 的评审意见。 |
| 接手已有评审 | 用 `import` 把同仓库下已空闲的本地 CLI 会话带到桌面，直接查看之前的讨论。 |
| 补充验证条件 | 你在桌面端说明真实故障，主助手通过 `send` 在原会话里追问怎么测试。 |

## 重试修复还漏了哪个测试？

```mermaid
sequenceDiagram
    participant C as Codex
    participant G as Grok
    actor U as 开发者
    C->>G: 通过 Bridge 发来重试逻辑，请找一个会重复下单的反例
    G-->>C: 如果每次重试都生成新键，服务端仍会创建两笔订单
    U->>G: 在桌面端补充，现有测试只模拟连接失败
    G-->>U: 还要模拟订单已创建但响应丢失
    C->>G: 通过 Bridge 续聊，请给出这个测试的断言
    G-->>C: 两次请求使用同一个键，最终只有一笔订单
```

主助手决定发哪些片段、如何比较意见。即使 Antigravity 也参与评审，两边仍各用自己的会话 ID。

独立社区插件，与 xAI 无隶属关系。插件提供一个技能，实际同步还需要安装配套命令行工具。

## 0.1.2（FIX2）修复了什么

如果在 Grok 自动压缩长对话时取消评审，命令行可能比桌面端多一轮。**先核对两边的历史，别急着重发。** 原回执和 Grok 的取消记录能对应上时，按[中断恢复步骤](#中断后怎么处理)用原请求号补回这一轮，不会再次调用模型。

- FIX2 核对同一轮的开始和取消时间。若有空占位，它必须出现在这段时间内。后续可以沿用原会话 ID 续聊。
- 桥接工具核对完整摘要，避免把“保留最近 10 条”和“保留最近 100 条”当成同一句。它能识别原生摘要外层格式，并核对分段链接是否指向本仓库的这条会话。证据不足或互相矛盾时，写入前就会停止。
- 自动压缩时，宿主新增的写入权限只覆盖本会话压缩目录里的三位编号分段文件 `segment_NNN.md` 和索引 `INDEX.md`。模型没有项目写权限。

取消的那一轮可以显示 `synced=true`、`complete=false`。这表示历史已经补齐，评审还没有完成。两端各自的归档都会保留。

## 安装

已在 macOS、Grok Build 3.36.4、Grok CLI 2.0.25 和 Node 22 上验证。桥接使用本机的会话服务，客户端升级后请先用临时对话复验兼容性。

准备好 macOS、Git、Node.js 22.16 或更新版本、npm、已登录的 Grok CLI 和桌面端。检查代码后，在一个不含同名目录的位置执行。示例假定本机已经能在终端找到 `~/.local/bin` 里的命令。已有同名工具时先核对路径，保留旧版本直至确认切换。

```sh
git clone --branch v0.1.2 --depth 1 https://github.com/RayMoonCue/grok-bridge.git
cd grok-bridge
npm ci --ignore-scripts --no-audit --no-fund
npm test
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/grok-bridge" "$HOME/.local/bin/grok-bridge"
grok plugin install RayMoonCue/grok-bridge@v0.1.2
grok plugin details grok-bridge
```

保留克隆的目录，命令行工具从这里运行。执行实际任务前，切换至目标仓库根目录。

## 第一次使用

先打开桌面端，在「这台 Mac」登记仓库根目录，侧栏选择按仓库分组。已经登记的目录可以直接用。桌面端须保持运行。桥接不依赖 Agent Worker，客户端是否自行启动 Worker 由它的设置决定。模型请求仍会发送给 Grok。

在仓库根目录运行以下命令。示例中的请求号每轮只用一次，正式操作时换成对应任务的唯一编号。只有获得发送授权时才执行 new 或 send。

```sh
repo="$(git rev-parse --show-toplevel)"
printf '%s\n' '请只回收到。' | grok-bridge new --repo "$repo" --title "临时验证" --request "trial-001" --no-tools
```

从回执取出本地会话 UUID，填入下方的 id。侧栏只显示部分对话时，展开仓库下的「更多」。

```sh
id="填入上一步返回的 UUID"
grok-bridge status --repo "$repo" --id "$id"
grok-bridge read --repo "$repo" --id "$id"
printf '%s\n' '接着上一轮回复。' | grok-bridge send --repo "$repo" --id "$id" --request "trial-002" --no-tools
```

收发时只用一端操作。桌面端回复结束后，下一次桥接发送会先拉取桌面端新增历史，再把本轮结果同步回窗口。直接在原生 CLI 单独续聊没有这步同步。出现历史分叉、正在生成或排队时，先检查两端记录，别在另一端继续发。

## 导入本地旧会话

确认原生 CLI 会话已空闲、文件未占用，且原目录与当前仓库相同。用原 UUID 导入，按需指定标题。云端会话需要单独交接，不能把云端 ID 当成本地 UUID 使用。

```sh
grok-bridge import --repo "$repo" --id "$id"
```

## 请求和费用

- 新会话默认 Grok 4.6 High。续聊优先用本次显式参数，其次看桌面端已保存的模型和档位，再看本地 CLI 的记录。只在界面里选中模型，未发出消息时，模型可能尚未保存。可以显式传入 `--model grok-4.6 --effort high`，核对回执中的实际值。
- 默认仅开放文件读取工具。加 `--no-tools` 后，插件通过原生 `--verbatim` 直接传入长文本，避免正文被转存成模型无法读取的文件。仍然禁止读取文件，最多一轮。全文计入模型上下文。查询、导入、同步和恢复本身没有额外的模型初始化。新建、发送或让另一个模型代为操作会消耗相应额度。
- 同一请求使用同一个请求号。重复调用会返回之前的处理状态。结果不明时别换号重发，先用 `grok export "$id"` 和桥接的 read 分别核对两边历史。
- `synced` 表示两端已同步。`replyValid` 表示 CLI 正常退出、回复非空并且正常结束。`configurationVerified` 表示本地记录的实际模型和思考档位与请求一致。只有三项全部通过才返回 `complete: true`。退出码 2 表示未能确认全部条件，重复调用不会重新发送。旧版已同步回执保留原状态，无法追溯确认的部分不会补报成功。

### 中断后怎么处理

1. 先看回执中的 `failure`。`max_turns` 表示轮次用完，`cli_exit` 表示进程异常退出，`cli_unconfirmed` 表示无法确认答复。对于这类异常，只有原会话 ID 一致、恰好新增一轮且该轮的原生请求 ID 与 CLI 返回值一致，才会保存恢复凭据。
2. 如果 `syncFailure` 是 `sync_pending`，先回读两端。确认历史吻合、已有恢复凭据且两端都空闲，才用原请求号执行下方命令。恢复只补同步，不调用模型。中断记录同步成功后，答复仍标为未完成。
3. 缺少凭据、轮次数量异常、历史被替换或出现 `history_diverged` 时停止，不强行合并。升级无法补出旧请求缺失的凭据。

```sh
grok-bridge recover --repo "$repo" --id "$id" --request "trial-002"
```

历史、请求记录和导出内容可能含项目资料，只留在获准的本机目录。插件提供操作说明，实际同步由 CLI 完成，没有常驻同步进程。

## 本地权限

工具通过本机 Unix 套接字读写会话，按需启动临时本地服务。会话由本机 Grok 管理，回执在 `~/.local/state/grok-bridge`，包含仓库路径、会话 ID、标题、轮次摘要和用量等信息。读取命令会打印对话内容。临时目录里可能有提示词或会话快照，正常退出会清理。请勿公开这些内容。

工具没有自建网络服务或遥测。登录和模型通信由原生 Grok 处理。请只在可信仓库里使用，发消息前确认同意将对话上下文及可能的工具结果交给 Grok。
