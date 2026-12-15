# Meta Legal 地区监控（CF Server Monitor）

独立的集中式地区采集模块，使用 Meta Legal 公开页面的 `DollyLocalizationConfig.country` 字段，分别检测 IPv4 / IPv6。无需修改 cf-probe，也不在被监控 VPS 上安装新服务。

## 架构

采集机（systemd timer）→ 签名请求 Worker 获取 D1 当前节点清单 → 通过现有 SSH 授权执行 curl → 签名上报节点 ID 与地区结果 → D1 → 支持 `meta_legal` 字段的面板主题。

Worker 不维护任何 VPS 名单。只有持有采集机 Ed25519 私钥的请求才可查询清单或上报。上报按节点 ID 和名称匹配，拒绝过期结果覆盖新数据。地区连续两次有效观测一致后确认；失败不覆盖上次确认值。未配置或连接失败的节点记录为 SSH error，页面不应将其视为有效地区。

## 部署

1. 在监控 D1 数据库执行 `PRAGMA table_info(servers);`。若尚无 `meta_legal` 字段，执行 `migration.sql`（仅一次）。
2. 在采集机准备 Python 3、curl、OpenSSL（支持 Ed25519）和 SSH；使用已有可信主机密钥、SSH 授权和显式 Host 别名。
3. 创建目录与签名密钥。已有私钥请保留，不要覆盖。

```bash
umask 077
mkdir -p ~/.local/state/meta-legal ~/.config/meta-legal ~/.local/bin ~/.config/systemd/user
test -f ~/.local/state/meta-legal/signing.pem || openssl genpkey -algorithm ED25519 -out ~/.local/state/meta-legal/signing.pem
openssl pkey -in ~/.local/state/meta-legal/signing.pem -pubout -outform DER | base64 -w0
```

4. 复制 `wrangler.example.toml` 为本地 `wrangler.toml`，填写数据库绑定、Worker 名称及上述公钥，使用 Wrangler 部署（或通过 Cloudflare API 上传同一源码）。配置中不要包含签名私钥。
5. 复制 `config.example.json` 为 `~/.config/meta-legal/config.json`，填写 Worker URL；`local_name` 是采集机自己在面板中的节点名称（不需要检测采集机时留空）。`aliases` 仅用于面板名称和 SSH Host 别名不同的情况。
6. 安装并启用定时任务：

```bash
install -m 700 collector.py ~/.local/bin/meta-region-check.py
install -m 600 meta-region-check.service meta-region-check.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user start meta-region-check.service
systemctl --user enable --now meta-region-check.timer
journalctl --user -u meta-region-check.service -n 20
```

确保采集用户启用了 SSH 密钥、可用的 SSH agent 和 systemd user linger（若需要退出登录后继续运行）。默认每 6 小时检测；首次确认需要两次有效检测，可手动启动第二次。

## 新增或迁移 VPS

- 在 CF Server Monitor 中正常注册节点。
- 在采集机 SSH 配置中创建与面板名称一致的显式 Host 别名（不区分大小写），并配置正确的地址、端口、用户、跳板及可信主机密钥。确保采集用户能免交互 SSH 到该主机。不同名称可在本地 `aliases` 配置中映射。
- 下一轮自动从数据库读取新节点，不需要改代码、修改 Worker 或重新部署面板。需要立即检测时运行 `systemctl --user start meta-region-check.service`。
- 删除面板节点后，采集机下一轮不再检测它。旧节点被替换但保留同一节点 ID 时，先按正常流程更新 SSH 配置与可信主机密钥；如需清除历史确认地区，可经授权将该节点的 `meta_legal` 置为 NULL 后重新检测两次。

## 状态、备份与安全

采集机的 `~/.local/state/meta-legal/latest-v2.json` 保存最近结果，`changes.jsonl` 保存确认变化记录；D1 是确认状态的主要来源。备份 `~/.config/meta-legal/config.json`、签名私钥、SSH 授权与主机密钥，以及所需历史记录。私钥、实际机器清单、地址和生产配置均不得提交到公开仓库。脚本只使用显式配置的 SSH 别名，严格验证主机密钥，不自动接受未知主机。

这是非官方地区信号，并不代表 Meta 账号地区或产品可用性。
