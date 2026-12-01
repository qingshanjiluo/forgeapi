# click-search 点击式交互取数

「必须先点一下才有数据」的站点：填搜索框 → 点按钮 → 捕获跳转/弹窗/结果列表。

## 何时用

- 搜索框要手动点「搜索」才出结果
- 点「加载更多 / 展开 / 下一页」触发新内容
- 点弹窗里的链接跳详情

## 参数

| 参数 | 说明 |
| --- | --- |
| `url` | 起始页 |
| `input` | 填搜索框 `{selector?, placeholder?, text}`（按 placeholder 定位最省事） |
| `click` | 点击 `{selector?, text?, index?, submit?}`；`submit=true` 直接回车 |
| `actions` | 多步动作序列（比单一 click 灵活）：`{type:fill/click/wait/scroll,...}` |
| `waitFor` | 点击后等某选择器出现 |
| `capture` | 结果捕获 `{type:list/text/html/urls, rule, fields, root, limit}` |
| `capturePopups` | 捕获点击后弹出的新标签 URL |
| `delayMs` | 点击后额外等待（动态渲染） |

## capture.type

- `list`：按 `rule`（项选择器）提每条，`fields` 映射内层字段（如 `{"title":".t a","url":"a[href]"}`）
- `text`：整块 innerText
- `html`：原 HTML
- `urls`：页内所有链接（文本 + href）

## 例子

```bash
# 最简：搜 + 抓结果列表
forge run click-search -p "url=https://site.com, input={placeholder:搜索, text:rust}, capture={type:list, rule:li.result, fields={title:.t a}}"

# 多步：填 → 点加载更多 → 抓
forge run click-search -p "url=https://site.com, actions=[{type:fill, selector:input, text:cat},{type:click, text:搜索, wait:1500},{type:scroll, px:600}], capture={type:list, rule:.card}"
```

> 参数里带花括号时建议用 `--params-file`（Windows shell 引号会破坏嵌套 JSON）。
