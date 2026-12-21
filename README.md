# LINUX DO 树形评论列表

面向 [LINUX DO](https://linux.do/)（Discourse 原生嵌套评论）的油猴增强脚本：

- 还原深层回复关系并去重，支持扁平分页下的乱序抵达与跨页合并
- 楼层定位按需展开祖先链路并保留相邻分支，支持屏内直达、逐层唤醒、折叠态恢复与工具栏进度提示
- 头像旁快捷切换开关、全宽阅读布局、通知定位、共享分页与手动失败重试
- 跨标签页阅读进度保存与恢复（按账号与话题独立存储）、长代码块折叠

## 项目结构

```text
linux-do-tree/
├── package.json          # 单一版本号来源 + build/test/check 脚本
├── scripts/
│   └── build.mjs         # esbuild 打包（minify: false, charset: utf8），自动注入 ==UserScript== 头
├── src/
│   ├── tree.js           # 树重建、路径查找、节点合并、去重与上下文链加载
│   ├── storage.js        # safeStorage 与按话题分键的阅读进度存储
│   ├── focus.js          # 组件弱引用跟踪与楼层定位状态机
│   ├── presentation.js   # 楼层链接装饰、长代码折叠与陈旧占位单楼恢复
│   ├── reading.js        # 滚动采样、视口对齐与继续阅读会话
│   ├── isolation.js      # 话题隔离、子列表重排与共享分页封装
│   ├── routing.js        # 话题路径、排序与预激活辅助函数
│   ├── reader.css        # 原生 CSS 样式表（打包时按 text 内联）
│   └── main.js           # 脚本入口与 Discourse 钩子协调
├── test/                 # 直接 import src/ 模块，使用 node --test 运行
└── dist/
    └── LINUX-DO-Tree.user.js
```

## 开发与构建

要求 Node.js 20+ 与 `pnpm`：

```powershell
pnpm install
pnpm run build   # 生成未压缩、保留 UTF-8 的 dist/LINUX-DO-Tree.user.js
pnpm test        # 运行 node --test 单元测试与回归测试
pnpm run check   # 依次执行打包、语法检查与全部测试
```

## 版本管理与发布

版本号统一在 `package.json` 的 `version` 字段维护。执行 `pnpm run build` 时，`scripts/build.mjs` 会同步写入产出脚本顶部的 `@version` 元数据以及运行时的 `runtime.version`（`__VERSION__`）。

### GitHub Actions 自动发布

仓库已配置 GitHub Actions（`.github/workflows/ci.yml` 与 `.github/workflows/release.yml`）：

- 推送到 `main` 或发起 PR 时，自动运行 `pnpm run check`。
- 推送与 `package.json` 版本号一致的标签（如 `git tag v2.0.9 && git push origin v2.0.9`），或在 GitHub Actions 页面手动触发 `Release` 工作流，会自动执行构建校验并在对应 GitHub Release 中附上打包产物 `LINUX-DO-Tree.user.js`。
