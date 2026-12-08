# ReplyDesk

给跨境电商运营和商务人员的本地 Chrome 话术库。回复买家物流问题时，用中文找到英文正文，再复制到后台。跟进达人寄样时，填好姓名和产品，核对预览后插入或复制。

[下载安装包](https://github.com/zhourongxuan8-a11y/ReplyDesk/releases/latest) · [图解操作手册](docs/user-guide.md) · [下载社媒宣传图](docs/share.md)

![ReplyDesk Chrome 话术库。输入中文「物流进度」，即可找到事先保存的英文回复。](docs/images/readme-cover.png)

## 第一次用

1. 从 [v1.0.1 发布页](https://github.com/zhourongxuan8-a11y/ReplyDesk/releases/tag/v1.0.1) 下载 `ReplyDesk-v1.0.1-Chrome.zip` 并解压。
2. 在 Chrome 打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」。
3. 选择包含 `manifest.json` 的目录，点击工具栏中的 ReplyDesk 图标打开侧栏。
4. 首页点「新增话术」，保存一条带中文参考的英文回复。用中文搜到它，再点「复制」。[跟着第一条话术图解做](docs/user-guide.md#first-reply)

## 按你的工作找入口

| 我想做什么 | 从哪里开始 |
| --- | --- |
| 回复买家物流、售后或询盘 | [存一条话术，用中文搜英文正文](docs/user-guide.md#first-reply) |
| 管理多个品牌、分类和常用回复 | [按品牌整理、收藏与置顶](docs/user-guide.md#organize) |
| 跟进寄样、询问报价、替换姓名和产品 | [使用动态模板，试填后预览](docs/user-guide.md#templates) |
| 在聊天框用键盘快速调用 | [设置快捷键和文本指令](docs/user-guide.md#shortcuts) |
| 搬入 Excel，批量更新或换一台电脑 | [按表导入、批量管理与 JSON 备份](docs/user-guide.md#data) |

[功能总览图](docs/images/overview.png) · [重点功能展示图](docs/images/highlights.png) · [快捷指令操作图](docs/images/quick-guide.png)

Amazon 后台可用侧栏复制后粘贴。Instagram Web、WhatsApp Web、Gmail 和 TikTok Web 可在 Chrome 授权且编辑器被识别时插入。四站网页写入已在 Windows 的模拟页面验证，真实登录界面、macOS 和 Chrome 116 实机仍待验收。

## 分享给同行

<a href="docs/images/social-amazon.png"><img src="docs/images/social-amazon.png" alt="Amazon 运营宣传图，买家催物流时用中文找英文回复" width="300"></a>
<a href="docs/images/social-bd.png"><img src="docs/images/social-bd.png" alt="跨境 BD 宣传图，寄样后跟进时填姓名和产品生成正文" width="300"></a>

[查看原图与朋友圈、社媒配文](docs/share.md)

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
