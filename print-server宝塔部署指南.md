# Print Server 宝塔部署指南

本文档介绍如何将 `print-server`（AstrBot 打印插件后端）部署到宝塔面板管理的 Linux 服务器上。

---

## 目录

1. [架构说明](#架构说明)
2. [环境要求](#环境要求)
3. [一、安装系统依赖（CUPS + LibreOffice）](#一安装系统依赖cups--libreoffice)
4. [二、配置打印机](#二配置打印机)
5. [三、宝塔安装 Node.js 环境](#三宝塔安装-nodejs-环境)
6. [四、上传项目代码](#四上传项目代码)
7. [五、安装依赖并编译](#五安装依赖并编译)
8. [六、PM2 启动服务](#六pm2-启动服务)
9. [七、放行端口与反向代理](#七放行端口与反向代理)
10. [八、验证部署](#八验证部署)
11. [环境变量说明](#环境变量说明)
12. [日常运维命令](#日常运维命令)
13. [常见问题排查](#常见问题排查)

---

## 架构说明

```
AstrBot (QQ/微信) ──HTTP──> print-server (Node.js, 端口 3000)
                                │
                                ├── lp / lpstat ──> CUPS 打印服务
                                └── soffice ──────> LibreOffice (Office 转 PDF)
```

- **print-server**：Express HTTP API，接收打印请求
- **CUPS**：Linux 系统打印服务，实际执行打印任务
- **LibreOffice**：将 Office 文档（doc/docx/xls/xlsx/ppt/pptx）转换为 PDF 后打印

## 环境要求

| 项目 | 要求 |
|------|------|
| 操作系统 | Ubuntu 20.04+ / Debian 11+ / CentOS 7.9+（推荐 Ubuntu/Debian） |
| 宝塔面板 | 7.x 及以上 |
| Node.js | 18.x 及以上（20 LTS 推荐） |
| 内存 | ≥ 1GB（LibreOffice 转换较吃内存，2GB 更稳） |
| 磁盘 | ≥ 2GB 可用空间 |
| 打印机 | 已接入网络或本机的打印机（CUPS 可识别） |

---

## 一、安装系统依赖（CUPS + LibreOffice）

SSH 连接服务器（或在宝塔「终端」中）执行：

**Ubuntu / Debian：**

```bash
apt update
apt install -y cups libreoffice
```

> LibreOffice 完整体积较大（约 500MB+）。如磁盘紧张，可只装核心组件：
> `apt install -y libreoffice-writer libreoffice-calc libreoffice-impress --no-install-recommends`

**CentOS：**

```bash
yum install -y cups libreoffice
```

**启动 CUPS 并设置开机自启：**

```bash
systemctl enable --now cups
systemctl status cups   # 确认 active (running)
```

**验证：**

```bash
lpstat -p -d    # 不报 command not found 即可
which soffice   # 应输出 /usr/bin/soffice
```

## 二、配置打印机

### 方式一：CUPS 网页管理界面（推荐新手）

CUPS 自带 Web 管理页，默认只允许本机访问。通过 SSH 隧道访问更安全：

```bash
# 在你本地电脑执行（Windows PowerShell 也适用）
ssh -L 8631:localhost:631 root@服务器IP
```

然后浏览器打开 `http://localhost:8631`，进入 **Administration → Add Printer**，按向导添加打印机。

### 方式二：命令行添加（网络打印机）

以惠普网络打印机 IP `192.168.1.100` 为例：

```bash
# 添加打印机（-E 表示立即启用）
lpadmin -p HP_LaserJet -E -v ipp://192.168.1.100:631/ipp/print -m everywhere

# 设为系统默认打印机
lpoptions -d HP_LaserJet
```

常见 `-v` 设备 URI：

| 打印机类型 | URI 格式 |
|-----------|---------|
| IPP（现代网络打印机） | `ipp://IP:631/ipp/print` |
| 老式 HP JetDirect | `socket://IP:9100` |
| LPD 协议 | `lpd://IP/queue` |
| USB 本机打印机 | `usb://...`（用 `lpinfo -v` 查询） |

> 查询可用设备 URI：`lpinfo -v | grep -E "ipp|socket|usb"`

### 验证打印机

```bash
# 应列出打印机且状态为 idle
lpstat -p -d

# 试打一张测试页
echo "Print Server Test Page $(date)" | lp
```

## 三、宝塔安装 Node.js 环境

1. 宝塔面板左侧 **软件商店**
2. 搜索并安装以下任一插件：
   - **Node.js 版本管理器** → 安装 Node 20.x（推荐，版本可切换）
   - 或 **PM2 管理器**（自带 Node，但版本可能偏旧）

3. 如果安装的是「Node.js 版本管理器」，在插件里：
   - 安装 **v20.x**（设为默认版本）
   - 在「模块」页安装 **pm2** 模块（或直接 `npm i -g pm2`）

**命令行验证：**

```bash
node -v    # v20.x.x
npm -v
pm2 -v
```

> 如果 SSH 中找不到命令，先执行 `bt` 重载环境变量，或重新登录 SSH。

## 四、上传项目代码

1. 在本地把 `print-server` 目录打包为 zip（**不要**包含 `node_modules` 和 `dist`）
2. 宝塔 **文件** → 进入 `/www/wwwroot/`
3. 新建目录 `print-server`，进入后点击 **上传**，上传 zip 并解压
4. 确认 `/www/wwwroot/print-server/` 下有 `package.json`、`src/`、`ecosystem.config.js`

最终目录结构：

```
/www/wwwroot/print-server/
├── src/                    # TypeScript 源码
│   ├── index.ts
│   ├── routes/
│   └── services/
├── ecosystem.config.js     # PM2 配置
├── start.sh                # 启动前环境检查脚本
├── package.json
├── tsconfig.json
└── logs/                   # 运行后自动生成
```

> 也可以用 Git 拉取：`cd /www/wwwroot && git clone <你的仓库地址> print-server`

## 五、安装依赖并编译

SSH 执行：

```bash
cd /www/wwwroot/print-server

# 安装依赖（含 TypeScript 编译器）
npm install

# 编译 TypeScript -> dist/
npm run build

# 确认产物存在
ls dist/index.js
```

## 六、PM2 启动服务

项目已自带 [ecosystem.config.js](print-server/ecosystem.config.js)，配置为：端口 `3000`、生产模式、内存超 256M 自动重启、日志写入 `logs/`。

```bash
cd /www/wwwroot/print-server
mkdir -p logs

# 启动
pm2 start ecosystem.config.js

# 保存进程列表 + 设置开机自启
pm2 save
pm2 startup    # 按提示执行输出的命令
```

**验证进程：**

```bash
pm2 ls                 # 状态应为 online
pm2 logs print-server  # 查看启动日志，能看到打印机列表
```

正常启动日志示例：

```
========================================
    AstrBot Print Server v1.0.0
========================================
[Server] 运行环境: production
[Server] 监听地址: 0.0.0.0:3000
[Server] 发现 1 台打印机:
  - HP_LaserJet: 空闲 (默认)
[Server] 打印服务已启动!
```

### 方式二：通过宝塔 PM2 管理器界面启动（可选）

1. 宝塔 **软件商店** → **PM2 管理器** → **添加项目**
2. 项目目录：`/www/wwwroot/print-server`
3. 启动文件：`dist/index.js`（需先完成编译）
4. 项目名称：`print-server`，端口 `3000`
5. 提交即可

> 二选一即可。命令行 + `pm2 save` 的方式自启更可靠。

## 七、放行端口与反向代理

### 放行端口 3000

1. 宝塔 **安全** → 添加端口规则 `3000`（TCP）
2. 云服务商控制台（阿里云/腾讯云等）**安全组** 同样放行 `3000`

此时可通过 `http://服务器IP:3000` 访问。

### 反向代理绑定域名（推荐）

用域名 + HTTPS 访问，避免暴露 IP 和端口：

1. 宝塔 **网站** → **添加站点**：
   - 域名：`print.example.com`（需先解析到服务器 IP）
   - PHP 版本：纯静态
2. 站点 **设置** → **反向代理**：
   - 代理名称：`print-server`
   - 目标 URL：`http://127.0.0.1:3000`
   - 发送域名：`$host`
3. （可选）**SSL** 标签页申请 Let's Encrypt 证书，开启强制 HTTPS

配置完成后即可通过 `https://print.example.com` 访问，AstrBot 插件里也填这个地址。

## 八、验证部署

```bash
# 1. 健康检查
curl http://localhost:3000/api/health

# 2. 打印机列表（应返回 printers 数组）
curl http://localhost:3000/api/printers

# 3. 服务信息
curl http://localhost:3000/
```

**从 AstrBot 侧验证：** 在 AstrBot 打印插件配置中填入：

```yaml
print_server_url: http://服务器IP:3000   # 或 https://print.example.com
```

然后在聊天中发送打印指令测试。

---

## 环境变量说明

| 变量 | 默认值 | 说明 |
|------|--------|------|
| `PORT` / `PRINT_SERVER_PORT` | `3000` | HTTP 监听端口 |
| `HOST` / `PRINT_SERVER_HOST` | `0.0.0.0` | 监听地址 |
| `PRINT_TEMP_DIR` | `/tmp/koishi-print` | 下载/转换临时目录 |
| `NODE_ENV` | `development` | 生产环境设为 `production` |

修改方式：编辑 [ecosystem.config.js](print-server/ecosystem.config.js) 的 `env` 字段，然后 `pm2 restart print-server`。

---

## 日常运维命令

```bash
pm2 restart print-server   # 重启服务
pm2 stop print-server      # 停止服务
pm2 logs print-server      # 实时日志（Ctrl+C 退出）
pm2 monit                  # CPU/内存监控面板

# 更新代码后重新部署
cd /www/wwwroot/print-server
git pull                   # 或重新上传文件
npm install
npm run build
pm2 restart print-server
```

---

## 常见问题排查

### 1. 启动后提示「发现 0 台打印机」

```bash
systemctl status cups          # CUPS 是否运行
lpstat -p -d                   # 系统层面是否有打印机
```

- CUPS 未运行：`systemctl start cups`
- 没添加打印机：回到[第二节](#二配置打印机)
- 打印机状态为 disabled：`cupsenable 打印机名`

### 2. 打印 Office 文档报「服务器未安装 LibreOffice」

```bash
which soffice || apt install -y libreoffice
```

装完后 `pm2 restart print-server`。

### 3. 外网无法访问（本地 curl 正常）

- 宝塔 **安全** 没放行 3000 端口
- 云服务商 **安全组** 没放行 3000 端口
- 服务器系统防火墙：`ufw allow 3000`（Ubuntu）或 `firewall-cmd --add-port=3000/tcp --permanent && firewall-cmd --reload`（CentOS）

### 4. LibreOffice 转换卡住或超时

多个 LibreOffice 实例并发会互相阻塞（配置锁冲突）。服务已做串行处理，若仍卡住：

```bash
pkill -f soffice
pm2 restart print-server
```

内存不足也会导致转换被 OOM 杀掉，检查 `free -h`，必要时加 swap：

```bash
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
```

### 5. pm2 重启后失效（服务器重启后服务没了）

忘记执行自启保存：

```bash
pm2 save
pm2 startup   # 并执行其输出的命令
```

### 6. 权限问题：www 用户无法打印

如果用宝塔 PM2 管理器以 `www` 用户运行，可能无权限访问 CUPS。解决办法：

```bash
# 把 www 用户加入打印相关组
usermod -aG lp,lpadmin www
pm2 restart print-server
```

或改用 root 用户的命令行 PM2 方式启动。

### 7. 端口被占用

```bash
netstat -tuln | grep 3000     # 查看占用进程
# 项目自带 start.sh 会自动检测并释放端口，也可手动：
fuser -k 3000/tcp
```

---

## 部署检查清单

- [ ] CUPS 已安装并运行（`systemctl status cups`）
- [ ] 打印机已添加且为默认（`lpstat -p -d`）
- [ ] LibreOffice 已安装（`which soffice`）
- [ ] Node.js 20.x + PM2 已安装
- [ ] 代码上传至 `/www/wwwroot/print-server`
- [ ] `npm install` + `npm run build` 完成
- [ ] `pm2 start ecosystem.config.js` 且状态 online
- [ ] `pm2 save` + `pm2 startup` 已设置自启
- [ ] 端口 3000 已放行（宝塔安全 + 云安全组）
- [ ] `curl http://localhost:3000/api/health` 返回正常
- [ ] AstrBot 插件已配置服务器地址并发送测试打印
