# buddy-kit

Buddy CLI 与 playbook 的包管理器。解决一个具体问题：**skill 是一份单体说明书，用户想补充场景就只能改它，一改就没法跟随上游更新**。

buddy-kit 的做法不是合并文本，而是**按目录划清所有权**：`SKILL.md` 等产品文件由包管理，`scenarios/` 完全归用户。安装和更新只替换产品文件，场景目录原样保留。

## 核心模型

```
运行时 skill 目录（~/.agents/skills/<skill>/）
├── SKILL.md          ← 产品文件，安装/更新时替换，用户不改
├── references/       ← 产品文件
└── scenarios/        ← 用户文件，安装/更新/发布都不动
    ├── INDEX.md      ← 场景索引：触发条件 -> 场景文件
    └── *.md          ← 用户自己的场景
```

`SKILL.md` 里只写一条固定约定：

> 处理请求前先看 `scenarios/INDEX.md`，按触发条件匹配场景文件；目录不存在或无匹配就跳过，按通用流程走。

所以：

- 用户加场景 = 在 `scenarios/` 加文件 + 登记索引，**不改 SKILL.md**
- 上游更新 = 替换 `SKILL.md` 和 `references/`，**不碰 scenarios/**
- 发布 = 打包产品文件，**排除 scenarios/**

这是 `/etc/conf.d/`、`~/.git/hooks/` 那套模式——靠目录边界隔离，不需要锚点、不需要合并算法，也就没有覆盖冲突。

## 安装

Node.js >= 20.12。

**从 GitHub 安装（推荐）**——`prepare` 脚本会在安装时自动编译，无需手动 build：

```bash
npm install -g github:nico-buddy/buddy-kit
buddy-kit --version
```

**本地开发**——clone 后安装会同样触发 `prepare`：

```bash
git clone git@github.com:nico-buddy/buddy-kit.git
cd buddy-kit
npm install
npm link          # 之后可直接用 buddy-kit

# 改代码后重新编译
npm run build
```

## 快速上手

### 1. 初始化项目

```bash
buddy-kit init D:/workspace/tools/myBuddy --name my-query
```

生成：

```
myBuddy/
├── buddy-kit.config.json
└── skills/base/
    ├── SKILL.md              # 通用说明书，含场景发现约定
    └── scenarios/INDEX.md    # 场景索引模板
```

### 2. 写产品文件

`SKILL.md` 是通用说明书。把团队/个人相关的东西留在 `scenarios/`，别写进这里——这里会被更新覆盖。

### 3. 用户加场景

运行时场景目录在 `~/.agents/skills/<skill>/scenarios/`：

```bash
buddy-kit scenario path my-query    # 找到目录
buddy-kit scenario list my-query    # 列出场景
```

新建 `scenarios/xxx.md`，在 `INDEX.md` 登记一行：

```markdown
| 触发条件 | 场景文件 | 说明 |
|---|---|---|
| 用户提供内网 Jira key | `internal-jira.md` | 本机地址与常用项目 |
```

不需要改 SKILL.md，也不需要重新 build，下次触发 skill 时就能被发现。

### 4. 更新与校验

```bash
buddy-kit build D:/workspace/tools/myBuddy    # 替换产品文件，保留 scenarios/
buddy-kit check D:/workspace/tools/myBuddy    # 泄露扫描（只扫产品文件，不扫用户场景）
```

`check` 校验：产品文件里出现 project ID、单号、实测计数、内部域名等 → 报错拦截。用户场景里允许有这些私有数据，所以不扫。

## 市场

市场就是一个 git 仓库，里面放 `catalog.json`（也兼容各家的 `marketplace.json`）。

```bash
buddy-kit catalog add my-buddies https://github.com/your-org/buddy-market.git
buddy-kit catalog list
buddy-kit list                       # 列出所有可用包
buddy-kit search sls                 # 搜索
buddy-kit install sls-query          # 装 CLI + playbook
buddy-kit update sls-query           # 替换产品文件，scenarios/ 不动
buddy-kit uninstall sls-query        # 场景先备份再卸载
buddy-kit status
```

### 扫描组织自动生成市场（GitHub / GitLab）

不想手写 `catalog.json` 时，直接给组织 URL 扫描。支持 GitHub 和 GitLab（含公司内网自托管实例）：

```bash
# 一步到位：扫描 + 注册为本地源
buddy-kit catalog add corp https://gitlab.mycorp.com/dev-tools --scan
buddy-kit catalog add gh https://github.com/nico-buddy --scan
buddy-kit list

# 或两步：先生成文件，检查后再导入
buddy-kit catalog scan https://github.com/nico-buddy --out ./catalog.json
buddy-kit catalog import nico ./catalog.json
```

**内网 GitLab**：URL 写完整 host 即可（`https://gitlab.mycorp.com/group` 或带子组 `.../group/subgroup`），API 地址自动推导为 `<host>/api/v4`。裸组织名可用 `--provider gitlab` 配合 `GITLAB_HOST` 指定实例。

扫描逻辑：

1. 调平台 API 列出组织/组下所有仓库（GitLab 含子组）
2. 每个仓库优先读根目录的 `buddy-kit.config.json`
3. 没有则读 `package.json` 的 `name` / `version` / `bin` 兜底；两者都没有则跳过
4. 生成的条目含 git 地址、默认分支、CLI bin、playbook 路径

选项：`--branch`、`--include <正则>`、`--exclude <正则>`、`--provider <github|gitlab>`。

**认证**：私有仓库或内网实例需设 token：

| 平台 | 环境变量 | token 要求 |
|---|---|---|
| GitHub | `GITHUB_TOKEN` | classic PAT 或 fine-grained token，需 repo 读权限 |
| GitLab | `GITLAB_TOKEN` | PAT，需 `read_api` 权限 |

GitHub 匿名限流 60 次/小时，GitLab 匿名约 500 次/小时；内网私有组必须带 token。`catalog add --scan` 会把结果存到 `~/.buddy-kit/catalog-files/<name>.json` 并注册为 local 源，之后 `list` / `search` / `install` 与 git 源完全一致。要分享给团队时，把生成的 `catalog.json` 放进一个 git 仓库，用不带 `--scan` 的 `catalog add` 指向它。

`installed.json` 记精确 commit，升级出问题可据此回滚。卸载时 `scenarios/` 会备份到 `~/.buddy-kit/scenarios-backup/<name>/`。

### 安装本地未推送的项目

```bash
buddy-kit catalog add-local local D:/workspace/tools --include '^jiraBuddy$'
buddy-kit install jira-query@local
```

`add-local` 扫描目录下每个含 `buddy-kit.config.json` 的项目，生成 `source.type=dir` 的包。install 时**免 clone**，直接以该目录为工作区：`npm install && npm run build && npm link` 让 CLI 命令生效，skill 合成到 `~/.agents/skills/<skill>`。update 也不 fetch，直接重建产品文件、保留 `scenarios/`。适合项目还没推送、或本地调试的场景。

## 发布 plugin 包

```bash
buddy-kit publish D:/workspace/tools/myBuddy --target workbuddy,claude-code,cursor
```

| 目标 | Manifest 路径 |
|---|---|
| WorkBuddy / CodeBuddy | `.codebuddy-plugin/plugin.json` |
| Claude Code | `.claude-plugin/plugin.json` |
| Cursor | `.cursor-plugin/plugin.json` |
| Agent Plugins 开放标准 | 根目录 `plugin.json` |

发布包只含脱敏产品文件。`scenarios/` 只带空模板（`INDEX.md` / `README.md`），用户在运行时目录写的场景不会被打包出去；模板本身也过泄露扫描。命中 error 级规则直接拒绝发布。

## 旧模式：overlay 锚点合并

早期版本用 `<!-- @overlay:id -->` 把差异合进 `SKILL.md`。代码和命令仍保留，用于兼容已建好的项目，但**新项目不要再用**——它本质还是"改说明书"，锚点一变就断。

```bash
buddy-kit overlay init <project-dir>
buddy-kit overlay path <name>
```

## 命令一览

```
buddy-kit init <dir> [--name <name>]
buddy-kit catalog add <name> <url> [--scan] [--ref <branch>] | list | remove <name> | fetch <name>
buddy-kit catalog scan <org-url> [--out <file>] [--include <re>] [--exclude <re>] [--provider <github|gitlab>]
buddy-kit catalog import <name> <file>
buddy-kit catalog add-local <name> <dir> [--include <re>] [--exclude <re>]
buddy-kit list [catalog] | search <keyword>
buddy-kit install <name[@catalog]> | update <name> | uninstall <name> | status
buddy-kit build <project-dir> | check <project-dir>
buddy-kit scenario init <项目目录|skill目录> | path <name> | list <name>
buddy-kit overlay init <project-dir> | path <name>            # 旧模式
buddy-kit publish <project-dir> [--out <dir>] [--target <t1,t2>]
buddy-kit doctor | --help | --version
```

## 本地状态

```
~/.buddy-kit/
├── catalogs.json              # 市场源（git 源或 local 源）
├── catalog-files/<name>.json  # catalog scan/import 生成的本地源
├── installed.json             # 已安装包、版本、commit
├── packages/<name>/<ver>/     # 包缓存（离线可用）
├── overlays/<name>/           # 旧模式 overlay（新项目不用）
├── scenarios-backup/<name>/   # 卸载时备份的用户场景
└── cache/
```

用 `BUDDY_KIT_HOME` 环境变量可覆盖根目录。

## 输出与退出码

- 所有命令输出 JSON 信封：`{ ok, command, message?, data?, warnings?, durationMs }`
- 退出码：`0` 成功 / `1` 错误 / `2` 用法配置 / `3` 未找到 / `4` 网络-git-npm / `5` 锚点或泄露

## 设计边界

- buddy-kit 不负责"第一次把混合文档拆成产品文件 + 场景"——那是一次性人力活
- `scenarios/` 的发现依赖 skill 在 `SKILL.md` 里写了约定；老 skill 没有这段时不会自动生效
- 从官方 marketplace 装的插件不经过 buddy-kit，其场景目录仍会被官方更新覆盖；需要定制的用户应走 buddy-kit install

## 开发

```bash
npm run build       # tsc -> dist/
npm test            # jest
npm run typecheck   # tsc --noEmit
```
