# ReplyDesk v1.0.1

Chrome MV3 本地话术库。原生侧栏负责整理和搜索，网页命令面板和输入框指令负责调用。业务数据保存在各 Chrome 配置的 IndexedDB 中。

[下载安装包](https://github.com/zhourongxuan8-a11y/ReplyDesk/releases/latest) · [中文操作说明书](docs/user-guide.md) · [快捷指令操作图](docs/images/quick-guide.png)

![ReplyDesk 功能展示，品牌工作区、双语搜索和 Excel 导入](docs/images/overview.png)

## 安装

1. 从 [v1.0.1 发布页](https://github.com/zhourongxuan8-a11y/ReplyDesk/releases/tag/v1.0.1) 下载 `ReplyDesk-v1.0.1-Chrome.zip` 并解压。
2. 在 Chrome 打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」。
3. 选择包含 `manifest.json` 的目录，点击工具栏中的 ReplyDesk 图标打开侧栏。

## 重点功能

- **品牌话术库**　按品牌和文件夹整理，通过中文参考、英文正文、标签或快捷指令查找。支持收藏、置顶、最近使用和拼写容错。
- **动态模板**　支持英、西、中三个语言版本、变量、条件分支和可复用模块。首页提供首次联系达人、询问报价、寄样后跟进、外贸询盘四种可编辑模板。
- **网页调用**　侧栏和命令面板支持复制、插入和替换选区。在获得 Chrome 授权的 Instagram Web、WhatsApp Web、Gmail 和 TikTok Web 上可尝试直接写入。消息由你在原网页发送。
- **导入与备份**　支持 Excel、CSV 和文本导入。Excel 的每张工作表可单独匹配列。完整迁移用 JSON，日常交换可用 Excel 或 CSV。

![重点功能，中文搜索结果和动态模板实时预览](docs/images/highlights.png)

四站写入已在 Windows 浏览器的模拟页面验证。四站真实登录界面、macOS 和 Chrome 116 实机仍待验收。

## 构建

使用 Node.js 24 和 npm。在项目根目录运行以下命令。构建产物位于 `dist`，也可给 `scripts/build.mjs` 传入输出目录。

~~~bash
npm ci
npm run check
npm test
npm run build
node tests/bench.ts
~~~

Chrome 扩展包内带有运行所需的代码和第三方许可。构建时从已锁定的 npm 和 SheetJS 来源安装依赖，扩展运行时使用包内文件。

## 浏览器回归

测试需要 Playwright 和支持加载未解压扩展的 Chromium 或 Chrome for Testing。`REPLYDESK_PLAYWRIGHT` 可指向已安装的 Playwright `index.mjs`，`REPLYDESK_CHROMIUM` 可指向浏览器可执行文件。

~~~bash
node tests/stage0.mjs
node tests/browser.mjs dist
node tests/recovery.ts dist
node tests/upgrade.mjs <已解压的旧版目录> dist
~~~

浏览器测试为各次运行创建隔离配置。四个主机名由合成页面响应，测试使用匿名内容。站点实测按规格包《08 测试与验收标准》的 P01–P05 执行。

## 文件位置

| 路径 | 负责的功能 |
| --- | --- |
| `src/model.ts`、`src/db.ts`、`src/library.ts` | 数据结构、IndexedDB、修订、草稿、回执、统计、回收与撤销。 |
| `src/template.ts`、`src/search.ts` | 模板验证和渲染、版本推荐、搜索和指令解析。 |
| `src/background.ts`、`src/content` | MV3 服务线程、站点授权、浮层、编辑器动作。 |
| `src/plans.ts`、`src/backup.ts`、`src/sheet-worker.ts` | 导入、批量预览、整库备份和恢复。 |
| `src/ui` | 原生侧栏、网页浮层和管理工作台。 |

## 隐私

话术、模板、草稿、历史、设置与可选用量统计在当前 Chrome 配置本地保存。网页编辑器仅在站点启用并获得 Chrome 授权时使用。其它 HTTPS 网站由用户逐站授权。网页动作包括定位当前编辑器、按明确操作填入文字，以及收录用户主动选中的文字。发送由用户在原站完成。

JSON 备份由用户主动导出，可选包含使用记录。填表草稿、临时目标和 Chrome 授权独立于备份。同一 Chrome 配置中使用原加载目录更新。换目录或配置时可通过 JSON 恢复数据。
