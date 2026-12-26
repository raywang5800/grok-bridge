# Grok Bridge 0.1.1

[English](README.md) · [MIT 许可证](LICENSE)

这是独立开发的社区插件，与 xAI 无隶属关系。安装插件会提供一个技能，实际同步还需要安装配套命令行工具。

在已登录的 Grok Build 桌面端和本地 Grok CLI 之间接续同一条对话。已在 macOS、Grok Build 3.36.4、Grok CLI 2.0.25 和 Node 22 上验证。桥接使用本机的会话服务，客户端升级后要先用临时对话复验兼容性。

## 安装

准备好 macOS、Git、Node.js 22.16 或更新版本、npm、已登录的 Grok CLI 和桌面端。检查代码后，在一个不含同名目录的位置执行。示例假定本机已经能在终端找到 `~/.local/bin` 里的命令。已有同名工具时先核对路径，保留旧版本直至确认切换。

```sh
git clone --branch v0.1.1 --depth 1 https://github.com/raywang5800/grok-bridge.git
cd grok-bridge
npm ci --ignore-scripts --no-audit --no-fund
npm test
mkdir -p "$HOME/.local/bin"
ln -s "$PWD/grok-bridge" "$HOME/.local/bin/grok-bridge"
grok plugin install raywang5800/grok-bridge@v0.1.1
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
- 默认仅开放文件读取工具。加 `--no-tools` 关闭读取并限制为一轮。查询、导入、同步和恢复本身没有额外的模型初始化。新建、发送或让另一个模型代为操作会消耗相应额度。
- 同一请求使用同一个请求号。重复调用会返回之前的处理状态。结果不明时别换号重发，先用 `grok export "$id"` 和桥接的 read 分别核对两边历史。仅当 CLI 已经结束且保存了本次请求和新增轮次的对应凭据时，才可以用原请求号执行下列恢复命令。恢复只补同步，绝不再次调用模型。新增轮次被替换、历史分叉或旧回执缺少凭据时会停止。
- `synced` 表示两端已同步。`replyValid` 表示回复非空并且正常结束。`configurationVerified` 表示本地记录的实际模型和思考档位与请求一致。只有三项全部通过才返回 `complete: true`。退出码 2 表示未能确认全部条件，重复调用不会重新发送。旧版已同步回执保留原状态，无法追溯确认的部分不会补报成功。

```sh
grok-bridge recover --repo "$repo" --id "$id" --request "trial-002"
```

历史、请求记录和导出内容可能含项目资料，只留在获准的本机目录。插件提供操作说明，实际同步由 CLI 完成，没有常驻同步进程。

## 本地权限

工具通过本机 Unix 套接字读写会话，按需启动临时本地服务。会话由本机 Grok 管理，回执在 `~/.local/state/grok-bridge`，包含仓库路径、会话 ID、标题、轮次摘要和用量等信息。读取命令会打印对话内容。临时目录里可能有提示词或会话快照，正常退出会清理。请勿公开这些内容。

工具没有自建网络服务或遥测。登录和模型通信由原生 Grok 处理。请只在可信仓库里使用，发消息前确认同意将对话上下文及可能的工具结果交给 Grok。
