# 外贸客户开发插件

DSH（DeepSeek Harness）插件，把外贸客户开发从「按 HS 编码批量采集、群发」改为「按评分卡筛出少量账户、挖到拍板的人、多触点开发」。

插件为 DSH bundle，含 Host 半与 Client 半。界面在 DSH 左侧栏「外贸客户开发」入口，独立全宽面板。

## 仓库结构

```
.
├── README.md                  本文件
├── 01~25 各类文档              需求、设计、开发、交接、改造方案、实测报告（编号产物）
├── _调研/                      对原任务包、退信数据、面板 UX 的调研报告
├── _probe/                     慧思站点的探测脚本与实采结果
└── plugin/                     插件本体
    ├── package.json            dsh.bundle.patch 与 dsh.client 声明
    ├── cordis.patch.yml        插入点
    ├── lib/                    Host 与 Client 代码
    ├── scripts/                采集脚本、数据播种、迁移脚本
    └── test/                   测试套件
```

## 快速开始

从哪读起：

| 目的 | 读这个 |
|---|---|
| 接手开发 | `17-交接文档.md`，然后 `14-开发文档.md` 与 `03-素材使用约定.md` |
| 使用插件 | `使用说明.md` |
| 了解演进 | `开发日志.md` |
| 了解口径 | `04-业务理解回执.md`、`07-评分卡与关键人挖掘说明.md`、`18-四层分层与多标签角色改造方案.md` |
| 跑采集 | `12-规则手册.md` |
| 渠道与验证实测 | `21-渠道与验证三组测试结果.md`、`22-工商登记库实测报告.md`、`23-越南登记库命中率实测.md`、`24-越南登记库中小企业复测.md` |
| 联系人评分与渠道口径 | `25-联系人评分与渠道识别改造.md` |

## 安装

```
plugin_manager install_bundle target=<本仓库>/plugin
```

前置条件：DSH 版本满足 `plugin/package.json` 的 `engines.dsh`。

## 数据位置

```
%DSH_HOME%\trade-lead\state.json
```

## 测试

必须用 DSH 的 Electron 可执行文件，不能用系统 node。

```powershell
$node = $env:DSH_NODE_EXECUTABLE
$env:ELECTRON_RUN_AS_NODE = '1'
& $node plugin/test/smoke.mjs
```

套件清单与项数见 `14-开发文档.md` §七。

## 素材使用约定

`_调研/` 与 `_probe/` 是对外部素材与站点实测的分析产物，只作参考。

实现从零设计，不复制原任务包的目录结构、代码、命名、数据结构。约束见 `03-素材使用约定.md`。

## 当前状态

S1 采集、S2 清洗、S3 打分已实现并实跑验证。S4 深挖、S5 验证、S6 入池未实现。

分层为 A/B/C/D 四层，联系人用职能标签 + 关系 + 决策人三态描述。口径见 `18-四层分层与多标签角色改造方案.md`。

详见 `14-开发文档.md` §1.3。
